import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open as openFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isPiSessionKey, isTerminalKey } from '../../shared/desktop-api';
import { sameBrowserTaskDirectory, type BrowserContext, type BrowserLaunchEnd, type BrowserPiEndpoint, type BrowserTaskDirectory } from '../../shared/browser';
import type { AgentActivity, AgentSession, PiTarget, SessionActivity, Subagent, TerminalColors, TerminalContext, TerminalProgram, TerminalSize, TerminalTarget } from '../../shared/desktop-api';
import type { WorkspaceInventory, WorkspaceReader } from '../workspace-cli';
import { workspaceSettingsPath } from '../workspace-settings';
import type { PiProcess } from '../../shared/runtime-status';
import type { AlertSource } from '../../shared/pi-alerts';
import { currentPiConversation, hasPiPeerEndpoint, preparePiSleep, requestPiRestart, requestPiSleep, resumeChild } from './pi-channel';
import { planPiRestart, sameRestartPlan, type FindRestartConversation, type RestartConfirmation } from './pi-restart';
import { createPiSleepStore, verifyPiSleepPoint, type SleepingPi } from './pi-sleep-store';
import type { InboxConversation } from './pi-inbox-state';
import { trackCompletedTurn } from './completed-turn';
import { prepareLaunch } from './agent';
import { createBrowserTaskAuthority } from './browser-task-authority';
import { hasPiFeature, piBrowserLabel, piChannelFromLabels, piNotifyLabel, type PiLaunchProfile } from './pi-launch';
import type { LiveTerminal, SessionStream, TerminalControl, TerminalProvider } from './provider';
import { isHerdrAddress, parseTerminalLink, terminalLink, type TerminalLinkRef } from '../../shared/workspace-links';

const sessionLabel = 'workspace-app-session';
const piTaskLabel = 'workspace-app-pi-task';
const generalTabLabel = 'workspace-app-general-tab';
const moduleLabel = 'workspace-app-terminal-key';
const conversationLabel = 'workspace-app-resumed-conversation';
const conversationMarker = (root: string, id: string) => createHash('sha256').update(JSON.stringify([root, id])).digest('hex');
const sessionName = (key: string) => `ws-${key.slice(0, 29)}`;
const headlessSize: TerminalSize = { cols: 100, rows: 30 };
const headlessColors: TerminalColors = { foreground: '#fafafa', background: '#0a0a0a', cursor: '#fafafa' };

type OpenSession = { address: string; childName?: string; parent?: string; tabTitle?: string; cwd?: string; notifyToken?: string; piChannel?: string; supportsBrowser?: boolean; session?: AgentSession; identityRank?: number; taskDirectory?: BrowserTaskDirectory };
const toBrowserContext = (root: string, context: TerminalContext): BrowserContext => context.kind === 'task' ? { root, taskId: context.id } : { root, workspaceTabId: context.id };
function browserEndpoint(coreId: string, { address, piChannel, supportsBrowser, taskDirectory }: OpenSession, session: AgentSession): BrowserPiEndpoint | undefined {
  if (supportsBrowser && piChannel) return { coreId, address, path: piChannel, taskDirectory, moduleId: session.kind === 'pi-session' ? session.terminalKey : session.id };
}

type AppSession = LiveTerminal & { name: string; labels: Record<string, unknown> & { [sessionLabel]: string } };

function isAppSession(value: LiveTerminal): value is AppSession {
  return typeof value.name === 'string' && typeof value.labels[sessionLabel] === 'string';
}

function insideTasks(tasksDir: string, cwd: string): boolean {
  const subpath = relative(tasksDir, cwd);
  return Boolean(subpath) && !isAbsolute(subpath) && subpath !== '..' && !subpath.startsWith(`..${sep}`);
}

async function verifiedBrowserTaskDirectory(root: string, directory: string): Promise<BrowserTaskDirectory | undefined> {
  const taskRoot = join(root, 'tasks');
  try {
    const [tasksDir, path] = await Promise.all([realpath(taskRoot), realpath(directory)]);
    if (!insideTasks(tasksDir, path)) return;
    // Pin the resolved object while checking that it is still the directory
    // named by the trusted catalog (and not a replacement or symlink).
    const pinned = await openFile(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try {
      const expected = await pinned.stat({ bigint: true });
      const [currentRoot, currentPath] = await Promise.all([realpath(taskRoot), realpath(directory)]);
      if (currentRoot !== tasksDir || currentPath !== path) return;
      const actual = await lstat(path, { bigint: true });
      if (expected.isDirectory() && actual.isDirectory() && actual.dev === expected.dev && actual.ino === expected.ino) {
        return { path, dev: String(actual.dev), ino: String(actual.ino) };
      }
    } finally { await pinned.close(); }
  } catch { /* Missing or unverifiable directories are not Browser scopes. */ }
}

type SleepOptions = { profile: string; idleMs?: number; sweepMs?: number };
const sleepable = ({ state, question }: AgentActivity) => !question && (state === 'idle' || state === 'done');

export function createTerminalSessions(provider: TerminalProvider, workspace: WorkspaceReader, profile: string, extensions: PiLaunchProfile | undefined, onActivity: (root: string) => void, onCompletedTurn: (root: string, context: TerminalContext, subagentName?: string) => void, onSubagentsChanged: (root: string) => void, savedProfileId?: string, notifyEndpoint?: string, inboxDirectory?: (root: string) => string, sleepOptions?: SleepOptions,
  onBrowserTaskScope?: (root: string, taskId: string, directory: BrowserTaskDirectory | undefined) => void) {
  const supportsDelegation = hasPiFeature(extensions, 'delegation');
  const idleMs = sleepOptions?.idleMs ?? 15 * 60_000;
  type ObservedSubagent = { name: string; mcpChannel?: string };
  type ObservedAgent = { coreId: string; session: AgentSession; identityRank?: number; subagent?: ObservedSubagent; browser?: BrowserPiEndpoint; browserCoreRetired?: true; pid?: number; activity: AgentActivity; available: boolean; detachedSince: number; idleSince?: number; stop: () => void };
  type ObservedScreen = { context: TerminalContext; sessions: Map<string, ObservedAgent> };
  type SleepState = { store: ReturnType<typeof createPiSleepStore>; records: Map<string, SleepingPi>; ready: Promise<boolean>; timer: NodeJS.Timeout };
  type Observation = { root: string; screens: Map<string, ObservedScreen>; refresh(): void; stopSubagents?: () => void; discovered?: boolean; sleep?: SleepState;
    browserScopes: Map<string, { check: number; directory: BrowserTaskDirectory | undefined }>;
    browserCatalog?: { check: number; eligible: Set<string> }; browserRediscovery?: symbol; activityScan?: Promise<boolean> };
  let observation: Observation | undefined;
  let browserTaskCheck = 0;
  const taskAuthority = createBrowserTaskAuthority(watchBrowserLaunchEnd, onBrowserTaskScope);
  const browserAuthority = (root: string, context: TerminalContext, endpoint: BrowserPiEndpoint) =>
    context.kind !== 'task' || taskAuthority.allows(root, context.id, endpoint);

  async function currentBrowserDirectory(root: string, task: WorkspaceInventory['tasks'][number] | undefined) {
    if (!task || task.archived || task.error || !task.directory) return;
    return verifiedBrowserTaskDirectory(root, task.directory);
  }

  function recordBrowserScope(scope: Observation, taskId: string, check: number, directory: BrowserTaskDirectory | undefined) {
    if (observation !== scope) return false;
    const previous = scope.browserScopes.get(taskId);
    if (previous && check < previous.check) return sameBrowserTaskDirectory(directory, previous.directory);
    scope.browserScopes.set(taskId, { check, directory });
    if (!previous || !sameBrowserTaskDirectory(previous.directory, directory)) {
      taskAuthority.noteDirectory(scope.root, taskId, directory);
      onBrowserTaskScope?.(scope.root, taskId, directory);
    }
    return true;
  }
  const observedBrowserDirectory = (scope: Observation | undefined, context: TerminalContext) =>
    context.kind === 'task' ? scope?.browserScopes.get(context.id) : undefined;

  function beginBrowserTaskRefresh(root: string, taskIds?: readonly string[], onlyIfKnown = false) {
    const scope = observation;
    if (scope?.root !== root) return;
    const knownTasks = () => [...taskAuthority.taskIds(root)].filter(id => !taskIds || taskIds.includes(id));
    if (onlyIfKnown && !knownTasks().length) return;
    const check = ++browserTaskCheck;
    return async (tasks: readonly WorkspaceInventory['tasks'][number][], inventory?: 'refresh' | 'discovery') => {
      if (observation !== scope) return;
      if (inventory && (!scope.browserCatalog || scope.browserCatalog.check <= check)) {
        const previous = scope.browserCatalog?.eligible;
        const eligible = new Set<string>();
        const seen = new Set<string>();
        for (const task of tasks) {
          if (seen.has(task.id)) eligible.delete(task.id);
          else if (!task.archived && !task.error && task.directory) eligible.add(task.id);
          seen.add(task.id);
        }
        if (inventory === 'refresh' && [...eligible].some(id => !previous?.has(id))) scope.browserRediscovery = Symbol();
        scope.browserCatalog = { check, eligible };
      }
      // Include retained pins even when the observation has no screens yet.
      // A Browser launch may also have registered while the catalog loaded.
      await Promise.all(knownTasks().map(async id => {
        const matching = tasks.filter(task => task.id === id);
        const directory = await currentBrowserDirectory(root, matching.length === 1 ? matching[0] : undefined);
        recordBrowserScope(scope, id, check, directory);
      }));
      if (inventory === 'refresh' && scope.browserRediscovery && scope.browserCatalog?.eligible.size && observation === scope) scope.refresh();
    };
  }

  function observe(scope: Observation, context: TerminalContext, coreId: string, address: string, session: AgentSession, identityRank?: number, subagent?: ObservedSubagent, browser?: BrowserPiEndpoint, browserCheck?: number) {
    if (observation !== scope) return;
    const { root, screens } = scope;
    const screenKey = `${context.kind}:${context.id}`;
    let screen = screens.get(screenKey);
    if (!screen) screens.set(screenKey, screen = { context, sessions: new Map() });
    const { sessions } = screen;
    const previous = sessions.get(address);
    const browserCoreRetired = previous?.coreId === coreId ? previous.browserCoreRetired : undefined;
    const browserScope = observedBrowserDirectory(scope, context);
    if (browserCoreRetired || (context.kind === 'task' && browser && (
      (browserCheck !== undefined && browserScope && browserScope.check > browserCheck
        && !sameBrowserTaskDirectory(browserScope.directory, browser.taskDirectory))
      || !taskAuthority.bind(root, context.id, browser)))) browser = undefined;
    if (previous?.coreId === coreId && previous.activity.state !== 'exited' && (!browser || !previous.browser || browser.path === previous.browser.path)) {
      // A catalog rediscovery or UI reattachment cannot rebind the same
      // observed launch to a replacement inode, even at the identical path.
      if (subagent) previous.subagent = subagent;
      const browserChanged = browser && (!previous.browser || !sameBrowserTaskDirectory(browser.taskDirectory, previous.browser.taskDirectory));
      if (browserChanged) previous.browser = browser;
      if (session.kind === 'pi-session' && session.terminalKey && previous.session.kind === 'pi-session' && !previous.session.terminalKey) {
        previous.session = session;
        previous.identityRank = identityRank;
        onActivity(root);
      } else if (browserChanged) onActivity(root);
      return;
    }
    // Do not keep a replaced address or exited reports across new sessions.
    if (previous) { previous.stop(); sessions.delete(address); }
    for (const [key, agent] of sessions) {
      if (agent.coreId !== coreId || agent.activity.state === 'exited') { agent.stop(); sessions.delete(key); }
    }
    const entry: ObservedAgent = { coreId, session, identityRank, subagent, browser, browserCoreRetired, activity: { state: 'unknown', question: false }, available: false, detachedSince: Date.now(), stop: () => {} };
    sessions.set(address, entry);
    const completedTurn = trackCompletedTurn();
    entry.stop = provider.watchAgent(coreId, address, (activity, live, available = true) => {
      if (observation !== scope) return;
      if (completedTurn(activity, live)) onCompletedTurn(root, context, entry.subagent?.name);
      if (entry.available === available && entry.activity.state === activity.state && entry.activity.question === activity.question
        && entry.activity.completionId === activity.completionId && entry.activity.questionId === activity.questionId) return;
      entry.available = available;
      entry.activity = activity;
      if (activity.state === 'exited') shuttingDown.delete(processKey(coreId, address));
      entry.idleSince = available && sleepable(activity) ? Date.now() : undefined;
      onActivity(root);
    }, (pid) => { entry.pid = pid; });
    onActivity(root);
  }
  const contextOperations = new Map<string, Promise<unknown>>();
  const requestedAttachments = new Map<string, number>();
  const contextKeyFor = (root: string, context: TerminalContext) => JSON.stringify([root, context.kind, context.id]);
  function withContext<T>(root: string, context: TerminalContext, operation: () => Promise<T>, attaching = false): Promise<T> {
    const key = contextKeyFor(root, context);
    if (attaching) requestedAttachments.set(key, (requestedAttachments.get(key) ?? 0) + 1);
    const previous = contextOperations.get(key);
    const pending = (previous ?? Promise.resolve()).catch(() => {}).then(operation).finally(() => {
      if (attaching) {
        const waiting = requestedAttachments.get(key) ?? 1;
        if (waiting > 1) requestedAttachments.set(key, waiting - 1);
        else requestedAttachments.delete(key);
      }
      if (contextOperations.get(key) === pending) contextOperations.delete(key);
    });
    contextOperations.set(key, pending);
    return pending;
  }
  const views = new Map<string, OpenSession & { stream: SessionStream; coreId: string; root: string; context: TerminalContext; visible?: boolean; readOnly?: true }>();
  // Prefer the original profile identity; also reconnect sessions started under the current path.
  const profiles = [...new Set([savedProfileId ?? profile, profile])].map(id => ({ id, key: createHash('sha256').update(id).digest('hex') }));
  const profileKey = profiles[0].key;
  const subagentProfile = (key: string) => ({ 'workspace-app-subagent-profile': key });
  function stopObserving() {
    const previous = observation;
    observation = undefined;
    clearInterval(previous?.sleep?.timer);
    previous?.stopSubagents?.();
    for (const { sessions } of previous?.screens.values() ?? []) for (const agent of sessions.values()) agent.stop();
  }

  function startObserving(root: string) {
    if (observation?.root === root) return;
    stopObserving();
    const scope: Observation = { root, screens: new Map(), browserScopes: new Map(), refresh: () => void refresh() };
    observation = scope;
    let refreshing = false;
    let dirty = false;
    async function refresh() {
      if (observation !== scope) return;
      if (refreshing) { dirty = true; return; }
      refreshing = true;
      const intent = scope.browserRediscovery;
      // Keep the intent on failure, but retry only on another refresh, not
      // from the failing scan itself. There is at most one queued follow-up.
      try {
        const complete = await restoreActivity(scope);
        if (observation === scope) {
          if (complete && scope.browserRediscovery === intent) scope.browserRediscovery = undefined;
          if (!scope.discovered) { scope.discovered = true; onActivity(root); }
        }
      } catch { /* Activity is optional; the next authoritative refresh can retry. */ }
      finally {
        refreshing = false;
        if (dirty) { dirty = false; void refresh(); }
      }
    }
    if (supportsDelegation) {
      const stops = profiles.map(({ key }) => provider.watchList(subagentProfile(key), () => {
        if (observation !== scope) return;
        onSubagentsChanged(root);
        void refresh();
      }));
      scope.stopSubagents = () => stops.forEach(stop => stop());
    }
    if (sleepOptions && hasPiFeature(extensions, 'preview')) {
      const store = createPiSleepStore(sleepOptions.profile, root);
      const records = new Map<string, SleepingPi>();
      const ready = store.list().then(persisted => {
        for (const record of persisted) records.set(record.key, record);
        if (observation === scope) onActivity(root);
        return true;
      }, () => false);
      let sweeping = false;
      const timer = setInterval(() => {
        if (sweeping) return;
        sweeping = true;
        void sweepDetached(scope).catch(() => {}).finally(() => { sweeping = false; });
      }, sleepOptions.sweepMs ?? 30_000).unref();
      scope.sleep = { store, records, ready, timer };
    }
    void refresh();
  }

  function hasView(coreId: string, address: string) {
    return [...views.values()].some(view => view.coreId === coreId && view.address === address);
  }

  const shuttingDown = new Set<string>();
  const processKey = (coreId: string, address: string) => JSON.stringify([coreId, address]);

  async function removeSleepRecord(sleep: SleepState, key: string, root: string) {
    await sleep.store.remove(key);
    sleep.records.delete(key);
    if (observation?.root === root) onActivity(root);
  }

  function matchesSavedContext(record: SleepingPi, context: TerminalContext) {
    return context.id === (context.kind === 'task' ? record.taskId : record.workspaceTabId);
  }

  function savedForModule(sleep: SleepState | undefined, context: TerminalContext, terminalKey: string) {
    return [...sleep?.records.values() ?? []].find(record => matchesSavedContext(record, context) && record.terminalKey === terminalKey);
  }

  async function sweepDetached(scope: Observation) {
    const { root, sleep } = scope;
    if (!sleep || !await sleep.ready) return;
    for (const { context, sessions } of scope.screens.values()) {
      if (observation !== scope) return;
      const contextKey = contextKeyFor(root, context);
      for (const [address, agent] of sessions) {
        const { session, coreId } = agent;
        const due = () => context.kind === 'task' && observation === scope && agent.available && agent.idleSince !== undefined
          && Date.now() - Math.max(agent.idleSince, agent.detachedSince) >= idleMs && !hasView(coreId, address) && !requestedAttachments.has(contextKey);
        if (session.kind === 'subagent') {
          if (due()) await withContext(root, context, async () => {
            if (!due() || context.kind !== 'task') return;
            const peer = await provider.connect();
            try {
              if (peer.coreId !== coreId) return;
              const cwd = await taskDirectory(root, context.id);
              const candidate = async () => {
                const terminals = await peer.list();
                const live = terminals.find(t => t.address === address);
                if (!live || !due() || !sleepable(live.activity) || terminals.some(t => t.parent === address)
                  || subagentFromTerminal(live, cwd)?.id !== session.id) return;
                return { channel: piChannelFromLabels(live.labels), cwd: live.cwd };
              };
              const child = await candidate();
              if (!child?.channel) return;
              const point = await preparePiSleep(child.channel);
              if (!point || point.cwd !== child.cwd) return;
              await verifyPiSleepPoint(point);
              if ((await candidate())?.channel !== child.channel) return;
              // The live parent owns recovery, not the task module sleep store.
              if (await requestPiSleep(child.channel, point)) shuttingDown.add(processKey(coreId, address));
            } finally { peer.close(); }
          }).catch(() => {});
          continue;
        }
        if (!session.terminalKey || !agent.available) continue;
        const terminalKey = session.terminalKey;
        const record = savedForModule(sleep, context, terminalKey);
        const waking = record && (record.address !== address || record.coreId !== coreId) && agent.activity.state !== 'exited';
        if (!waking && (!due() || (record && shuttingDown.has(processKey(coreId, address))))) continue;
        await withContext(root, context, async () => {
          if (observation !== scope || (!waking && !due())) return;
          const peer = await provider.connect();
          try {
            if (peer.coreId !== coreId) return;
            const terminals = await peer.list();
            const terminal = terminals.find(candidate => candidate.address === address && candidate.labels[sessionLabel] === session.key
              && candidate.labels[moduleLabel] === terminalKey);
            if (!terminal) return;
            const channel = piChannelFromLabels(terminal.labels);
            if (waking) {
              if (channel && sleep.records.get(record.key) === record
                && await currentPiConversation(channel).catch(() => undefined) === record.sessionId) {
                await removeSleepRecord(sleep, record.key, root);
              }
              return;
            }
            if (context.kind !== 'task' || !channel || !sleepable(terminal.activity) || terminals.some(child => child.parent === address) || !due()) return;
            const cwd = await taskDirectory(root, context.id);
            if (terminal.cwd !== cwd || !identities(root, context.id, cwd, 'pi', terminalKey).includes(session.key)) return;
            const point = await preparePiSleep(channel);
            if (!point || point.cwd !== cwd || !due()) return;
            const saved: SleepingPi = { ...point, key: session.key, terminalKey, taskId: context.id, coreId, address };
            await verifyPiSleepPoint(saved);
            await sleep.store.put(saved);
            sleep.records.set(saved.key, saved);
            try {
              await verifyPiSleepPoint(saved);
              const current = await peer.list();
              if (!due() || current.some(child => child.parent === address) || !current.some(live => live.address === address
                && live.labels[sessionLabel] === session.key && piChannelFromLabels(live.labels) === channel && sleepable(live.activity))) {
                await removeSleepRecord(sleep, saved.key, root);
                return;
              }
            } catch (error) {
              await removeSleepRecord(sleep, saved.key, root);
              throw error;
            }
            // If delivery is uncertain, retain the recovery record; an explicit veto is safe to discard.
            const signature = processKey(coreId, address);
            const accepted = await requestPiSleep(channel, point).catch(() => undefined);
            if (accepted === false) { await removeSleepRecord(sleep, saved.key, root); return; }
            if (accepted) shuttingDown.add(signature);
            try {
              // Do not reattach while Pi is draining its terminal and running shutdown hooks.
              for (let retry = 0; retry < 25 && observation === scope; retry++) {
                await delay(200, undefined, { ref: false });
                if (!(await peer.list({ [sessionLabel]: session.key })).some(live => live.address === address)) {
                  shuttingDown.delete(signature);
                  onActivity(root);
                  return;
                }
              }
            } finally {
              if (agent.activity.state === 'exited') shuttingDown.delete(signature);
            }
          } finally { peer.close(); }
        }).catch(() => { /* Missing capability, a changing session, or unavailable storage: leave Pi alone. */ });
      }
    }
  }

  function subagentFromTerminal({ labels, parent, address, activity, cwd }: LiveTerminal, taskCwd: string) {
    // The task label identifies the lead’s screen even when the worker starts elsewhere.
    const launchCwd = labels['workspace-app-subagent-cwd'] ?? taskCwd;
    if (cwd !== launchCwd || !parent || labels['workspace-app-subagent-parent'] !== parent) return;
    const id = labels['workspace-app-delegation'];
    const name = labels['workspace-app-subagent-name'];
    if (!isTerminalKey(id) || typeof name !== 'string' || name.length > 64) return;
    return { id, name, address, parent, activity };
  }

  async function findSubagents(peer: TerminalControl, root: string, taskId: string, knownCwd?: string): Promise<(Subagent & { terminal: LiveTerminal })[]> {
    const cwd = knownCwd ?? await taskDirectory(root, taskId);
    const keys = identities(root, taskId, cwd, 'pi');
    const terminals = (await Promise.all(profiles.map(({ key }, index) => peer.list({
      ...subagentProfile(key), 'workspace-app-subagent-task': keys[index],
    })))).flat();
    if (!terminals.length) return [];
    const parents = new Map((await Promise.all(keys.map(key => listAppSessions(peer, { [piTaskLabel]: key }))))
      .flat().filter(session => matchesPiTask(session, cwd, keys)).map(session => [session.address, session]));
    const childIds = new Map(terminals.map(terminal => [terminal.address, subagentFromTerminal(terminal, cwd)?.id]));
    return terminals.flatMap((terminal) => {
      const child = subagentFromTerminal(terminal, cwd);
      if (!child) return [];
      const parentLabels = parents.get(child.parent)?.labels;
      const parentKey = parentLabels?.[sessionLabel];
      const parentTerminalKey = parentLabels?.[moduleLabel];
      return [{ ...child, terminal, parentSubagentId: childIds.get(child.parent),
        supportsBrowser: terminal.labels[piBrowserLabel] === '1', supportsPreview: Boolean(piChannelFromLabels(terminal.labels)),
        parentKey: isPiSessionKey(parentKey) ? parentKey : undefined,
        parentTerminalKey: isTerminalKey(parentTerminalKey) && typeof parentKey === 'string' && identities(root, taskId, cwd, 'pi', parentTerminalKey).includes(parentKey) ? parentTerminalKey : undefined }];
    });
  }

  function identities(root: string, contextKey: string | { workspace: string }, cwd: string, program: TerminalProgram, terminalKey?: string) {
    return profiles.map(({ id }) => {
      const parts = [id, root, contextKey, cwd, program];
      if (terminalKey) parts.push(terminalKey);
      return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
    });
  }

  function matchesPiTask(session: AppSession, cwd: string, taskKeys: string[]) {
    const key = session.labels[sessionLabel];
    return session.cwd === cwd && session.name === sessionName(key) && taskKeys.some(taskKey => session.labels[piTaskLabel] === taskKey || key === taskKey);
  }

  async function listAppSessions(peer: TerminalControl, labels?: Record<string, string>): Promise<AppSession[]> {
    return (await peer.list(labels)).filter(isAppSession);
  }

  function restoreActivity(scope: Observation) {
    if (observation !== scope) return Promise.resolve(false);
    return scope.activityScan ??= scanActivity(scope).finally(() => { scope.activityScan = undefined; });
  }

  async function scanActivity(scope: Observation): Promise<boolean> {
    const { root } = scope;
    const launchRevision = taskAuthority.revision();
    const peer = await provider.connect();
    const { coreId } = peer;
    let terminals: LiveTerminal[];
    try {
      if (observation !== scope) return false;
      terminals = await peer.list();
    } finally { peer.close(); }
    if (observation !== scope) return false;
    if (!terminals.length) return true;
    const workspaceCwd = await realpath(root);
    if (observation !== scope) return false;
    const byTask = new Map<unknown, LiveTerminal[]>();
    for (const terminal of terminals) {
      const { labels } = terminal;
      const tabId = labels[generalTabLabel];
      if (isAppSession(terminal) && isTerminalKey(tabId)) {
        const terminalKey = labels[moduleLabel];
        const key = terminal.labels[sessionLabel];
        if (terminal.cwd === workspaceCwd && terminal.name === sessionName(key) && isTerminalKey(terminalKey)) {
          const rank = identities(root, { workspace: tabId }, workspaceCwd, 'pi', terminalKey).indexOf(key);
          if (rank >= 0) {
            const session = piSession(key, terminalKey);
            observe(scope, { kind: 'workspace', id: tabId }, coreId, terminal.address, session, rank, undefined,
              browserEndpoint(coreId, openPiSession(terminal, session), session));
          }
        }
        continue;
      }
      const key = isAppSession(terminal) ? labels[piTaskLabel] ?? labels[sessionLabel]
        : supportsDelegation && profiles.some(({ key }) => labels['workspace-app-subagent-profile'] === key) ? labels['workspace-app-subagent-task'] : undefined;
      if (key === undefined) continue;
      const entries = byTask.get(key);
      if (entries) entries.push(terminal);
      else byTask.set(key, [terminal]);
    }
    if (!byTask.size) return true;
    const reconcile = beginBrowserTaskRefresh(root);
    const check = browserTaskCheck;
    const catalog = await workspace.listTasks(root);
    if (observation !== scope || catalog.root !== root) return false;
    const { tasks } = catalog;
    await reconcile?.(tasks, 'discovery');
    if (observation !== scope) return false;
    const candidates = tasks.flatMap(({ id, archived, error, directory }) => !archived && !error && directory ? [{ id, directory }] : []);
    if (!candidates.length) return true;
    const tasksDir = await realpath(join(root, 'tasks'));
    const scanned = await Promise.all(candidates.map(async ({ id, directory }) => {
      const cwd = await realpath(directory).catch(() => undefined);
      if (!cwd) return false;
      if (!insideTasks(tasksDir, cwd)) return;
      const keys = identities(root, id, cwd, 'pi');
      const matching = keys.flatMap(key => byTask.get(key) ?? []);
      const needsPin = matching.some(terminal => terminal.labels[piBrowserLabel] === '1');
      const checked = needsPin ? await verifiedBrowserTaskDirectory(root, directory) : undefined;
      if (observation !== scope || (scope.browserCatalog && !scope.browserCatalog.eligible.has(id))) return;
      if ((scope.browserCatalog && scope.browserCatalog.check > check) || launchRevision !== taskAuthority.revision()) return false;
      const taskPin = checked?.path === cwd ? checked : undefined;
      for (const terminal of matching) {
        if (isAppSession(terminal)) {
          if (matchesPiTask(terminal, cwd, keys)) {
            const label = terminal.labels[moduleLabel];
            const moduleKey = isTerminalKey(label) ? label : undefined;
            const sessionKey = terminal.labels[sessionLabel];
            const rank = moduleKey ? identities(root, id, cwd, 'pi', moduleKey).indexOf(sessionKey) : -1;
            const session = piSession(sessionKey, rank >= 0 ? moduleKey : undefined);
            observe(scope, { kind: 'task', id }, coreId, terminal.address, session, rank >= 0 ? rank : undefined, undefined,
              rank >= 0 || keys.includes(sessionKey) ? browserEndpoint(coreId, openPiSession(terminal, session, taskPin), session) : undefined, check);
          }
        } else {
          const child = subagentFromTerminal(terminal, cwd);
          if (child) {
            const session = { kind: 'subagent', id: child.id } as const;
            observe(scope, { kind: 'task', id }, coreId, child.address, session, undefined,
              { name: child.name, mcpChannel: piChannelFromLabels(terminal.labels) }, browserEndpoint(coreId, openPiSession(terminal, session, taskPin), session), check);
          }
        }
      }
      if (needsPin && !taskPin) return false;
    }));
    return observation === scope && !scanned.includes(false);
  }

  async function taskDirectory(root: string, taskId: string): Promise<string> {
    const task = await workspace.readTask(root, taskId);
    if (task.error || task.archived) throw new Error('This task cannot use a live terminal.');
    const tasksDir = await realpath(join(root, 'tasks'));
    const cwd = await realpath(task.directory);
    if (!insideTasks(tasksDir, cwd)) throw new Error('Task directory is outside this workspace.');
    return cwd;
  }

  async function findLive(peer: TerminalControl, cwd: string, key: string): Promise<AppSession | undefined> {
    return (await listAppSessions(peer, { [sessionLabel]: key }))
      .find((candidate) => candidate.name === sessionName(key) && candidate.cwd === cwd && candidate.labels[sessionLabel] === key);
  }

  async function findFirstLive(peer: TerminalControl, cwd: string, keys: string[], taskKeys?: string[]) {
    for (const key of keys) {
      const session = await findLive(peer, cwd, key);
      if (session && (!taskKeys || matchesPiTask(session, cwd, taskKeys))) return session;
    }
  }

  const piSession = (key: string, terminalKey?: string): AgentSession => ({ kind: 'pi-session', key, terminalKey });

  function matchesBrowserTask(terminal: LiveTerminal, session: AgentSession, root: string, taskId: string, cwd: string) {
    const keys = identities(root, taskId, cwd, 'pi');
    if (session.kind === 'pi-session') return isAppSession(terminal) && matchesPiTask(terminal, cwd, keys);
    return profiles.some(({ key }, i) => terminal.labels['workspace-app-subagent-profile'] === key
      && terminal.labels['workspace-app-subagent-task'] === keys[i]) && subagentFromTerminal(terminal, cwd)?.id === session.id;
  }

  function openPiSession(terminal: LiveTerminal, session: AgentSession, taskDirectory?: BrowserTaskDirectory): OpenSession {
    const token = terminal.labels[piNotifyLabel];
    const name = terminal.labels['workspace-app-subagent-name'];
    return { childName: session.kind === 'subagent' && typeof name === 'string' ? name : undefined,
      parent: session.kind === 'subagent' ? terminal.parent : undefined,
      address: terminal.address, cwd: terminal.cwd, piChannel: piChannelFromLabels(terminal.labels), supportsBrowser: terminal.labels[piBrowserLabel] === '1',
      notifyToken: isTerminalKey(token) ? token : undefined, session, taskDirectory };
  }

  function openSession(terminal: AppSession, program: TerminalProgram, terminalKey?: string, taskDirectory?: BrowserTaskDirectory): OpenSession {
    return program === 'pi' ? openPiSession(terminal, piSession(terminal.labels[sessionLabel], terminalKey), taskDirectory) : { address: terminal.address };
  }

  async function open(peer: TerminalControl, root: string, context: TerminalContext, program: TerminalProgram, size: TerminalSize, colors: TerminalColors, terminalKey: string,
    launch?: { sessionFile: string; marker: string; checkScope(): void } | { prompt: string; sourceTaskId?: string; checkScope(): void }): Promise<OpenSession> {
    let sessionFile = launch && 'sessionFile' in launch ? launch.sessionFile : undefined;
    const cwd = context.kind === 'task' ? await taskDirectory(root, context.id) : await realpath(root);
    if (launch && 'prompt' in launch && launch.sourceTaskId) {
      const source = await taskDirectory(root, launch.sourceTaskId);
      if (!insideTasks(join(source, 'tasks'), cwd)) throw new Error('The target must be nested under the calling Pi’s task.');
      launch.checkScope();
    }
    // Keep task session keys stable; workspace sessions have their own namespace.
    const contextKey = context.kind === 'task' ? context.id : { workspace: context.id };
    const taskPin = program === 'pi' && context.kind === 'task' ? await verifiedBrowserTaskDirectory(root, cwd) : undefined;
    function rememberLaunch(opened: OpenSession) {
      if (context.kind === 'task' && opened.session) {
        const endpoint = browserEndpoint(peer.coreId, opened, opened.session);
        if (endpoint) taskAuthority.bind(root, context.id, endpoint);
      }
      return opened;
    }
    const keys = identities(root, contextKey, cwd, program, terminalKey);
    const [key] = keys;
    const labels: Record<string, string> = { [sessionLabel]: key };
    const taskKeys = program === 'pi' && context.kind === 'task' ? identities(root, context.id, cwd, program) : [];
    const [taskKey] = taskKeys;
    if (program === 'pi') {
      labels[moduleLabel] = terminalKey;
      if (launch && 'marker' in launch) labels[conversationLabel] = launch.marker;
      if (context.kind === 'workspace') labels[generalTabLabel] = context.id;
      else if (taskKey) labels[piTaskLabel] = taskKey;
    }
    const existing = await findFirstLive(peer, cwd, keys);
    if (existing) {
      if (shuttingDown.has(processKey(peer.coreId, existing.address))) throw new Error('Pi is still shutting down. Reconnect in a moment.');
      // Only backfill primary labels; alternate identities already have their own labels.
      if (program === 'pi' && existing.labels[sessionLabel] === key && (existing.labels[moduleLabel] !== terminalKey
        || (context.kind === 'workspace' && existing.labels[generalTabLabel] !== context.id))) {
        await peer.setLabels(existing.address, labels).then(() => { if (taskKey) onSubagentsChanged(root); }, () => {});
      }
      return rememberLaunch({ ...openSession(existing, program, terminalKey, taskPin), identityRank: keys.indexOf(existing.labels[sessionLabel]) });
    }
    const scope = observation?.root === root ? observation : undefined;
    const sleep = program === 'pi' ? scope?.sleep : undefined;
    if (sleep) {
      await sleep.ready;
      let saved = savedForModule(sleep, context, terminalKey);
      for (const candidate of keys) {
        const stored = await sleep.store.get(candidate);
        if (stored) { saved = stored; break; }
      }
      if (saved) {
        if (!keys.includes(saved.key) || saved.cwd !== cwd || saved.terminalKey !== terminalKey || !matchesSavedContext(saved, context)) {
          throw new Error('The saved Pi conversation belongs to a different directory or terminal.');
        }
        await verifyPiSleepPoint(saved);
        sessionFile = saved.sessionFile;
        labels[conversationLabel] = conversationMarker(root, saved.sessionId);
      }
      if (observation !== scope) throw new Error('The active workspace changed.');
    }
    const plan = await prepareLaunch(program, taskKey, profileKey, extensions, workspaceSettingsPath(root), notifyEndpoint, inboxDirectory && {
      directory: inboxDirectory(root), taskId: context.kind === 'task' ? context.id : undefined,
      tabId: context.kind === 'workspace' ? context.id : undefined,
    });
    try {
      const startup = launch && 'prompt' in launch ? launch : undefined;
      launch?.checkScope();
      // A leading slash in the assignment must not become a Pi command.
      const args = sessionFile ? ['--session', sessionFile] : startup ? ['--', `Task assignment:\n\n${startup.prompt}`] : [];
      const address = await peer.launch({ argv: [...plan.argv, ...args], cwd, size, colors, labels: { ...labels, ...plan.labels }, name: sessionName(key), env: plan.env });
      return rememberLaunch({ address, cwd, notifyToken: plan.labels[piNotifyLabel], piChannel: plan.piChannel, supportsBrowser: plan.labels[piBrowserLabel] === '1', taskDirectory: taskPin, session: program === 'pi' ? piSession(key, terminalKey) : undefined, identityRank: 0 });
    } catch (error) {
      const live = await findLive(peer, cwd, key).catch(() => undefined);
      const concurrent = live && openSession(live, program, terminalKey, taskPin);
      if (!concurrent || concurrent.piChannel !== plan.piChannel) await plan.discard();
      if (concurrent) return rememberLaunch({ ...concurrent, identityRank: 0 });
      throw error;
    }
  }

  async function findAlertTerminal(peer: TerminalControl, source: AlertSource) {
    if (peer.coreId !== source.coreId) return;
    const { session } = source;
    const labels: Record<string, string> = session.kind === 'pi-session' ? { [sessionLabel]: session.key } : { 'workspace-app-delegation': session.id };
    return (await peer.list(labels)).find(terminal => terminal.address === source.address
      && terminal.activity.state !== 'exited' && !shuttingDown.has(processKey(peer.coreId, terminal.address))
      && Object.entries(labels).every(([key, value]) => terminal.labels[key] === value));
  }

  const conversationOpens = new Map<string, Promise<AlertSource>>();
  async function confirmConversation(channel: string | undefined, sessionId: string, checkScope: () => void, requirePeer = false) {
    if (!channel) throw new Error('The Workspace Pi integration is unavailable.');
    const deadline = Date.now() + 10_000;
    do {
      checkScope();
      const activeId = await currentPiConversation(channel).catch(() => undefined);
      checkScope();
      if (activeId && activeId !== sessionId) throw new Error('The terminal is no longer displaying the requested Pi conversation.');
      if (activeId === sessionId && (!requirePeer || await hasPiPeerEndpoint(channel))) { checkScope(); return; }
      await delay(50);
    } while (Date.now() < deadline);
    throw new Error('The requested Pi conversation did not become ready. Check its terminal before retrying.');
  }

  async function openConversation(root: string, sessionId: string, record?: InboxConversation, signal?: AbortSignal): Promise<AlertSource> {
    const scope = observation;
    if (!scope || scope.root !== root) throw new Error('The active workspace changed.');
    const checkScope = () => {
      signal?.throwIfAborted();
      if (observation !== scope) throw new Error('The active workspace changed.');
    };
    checkScope();
    await restoreActivity(scope);
    const peer = await provider.connect();
    const marker = conversationMarker(root, sessionId);
    try {
      checkScope();
      const terminals = await peer.list();
      const byAddress = new Map(terminals.map(terminal => [terminal.address, terminal]));
      const candidates = [...scope.screens.values()].flatMap(({ context, sessions }) => [...sessions].flatMap(([address, agent]) => {
        const terminal = byAddress.get(address);
        const channel = terminal && terminal.activity.state !== 'exited' && !shuttingDown.has(processKey(peer.coreId, address))
          && piChannelFromLabels(terminal.labels);
        return agent.coreId === peer.coreId && agent.session.kind === 'pi-session' && channel
          ? [{ channel, resuming: terminal.labels[conversationLabel] === marker, source: { context, address, coreId: peer.coreId, session: agent.session } }] : [];
      }));
      const conversations = await Promise.all(candidates.map(async candidate => ({ ...candidate,
        id: await currentPiConversation(candidate.channel).catch(() => undefined),
      })));
      checkScope();
      const live = conversations.find(candidate => candidate.id === sessionId);
      if (live) return live.source;
      // A launch may outlive a timed-out request or an app restart. Do not start a second Pi while its channel is coming up.
      const starting = conversations.find(candidate => candidate.resuming && !candidate.id);
      if (starting) {
        await confirmConversation(starting.channel, sessionId, checkScope);
        return starting.source;
      }

      await scope.sleep?.ready;
      checkScope();
      const sleeping = [...scope.sleep?.records.values() ?? []].find(entry => entry.sessionId === sessionId
        && (!record || (entry.taskId ? entry.taskId === record.taskId : !record.taskId && entry.workspaceTabId === record.tabId)));
      const sessionFile = sleeping?.sessionFile ?? record?.sessionFile;
      if (!sessionFile) throw new Error('This saved Pi conversation is not recorded in the active workspace.');
      const file = await openFile(sessionFile, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => undefined);
      if (!file) throw new Error('The original Pi conversation file is no longer available.');
      try {
        const buffer = Buffer.alloc(16 * 1024);
        const { bytesRead } = (await file.stat()).isFile() ? await file.read(buffer, 0, buffer.length, 0) : { bytesRead: 0 };
        const newline = buffer.subarray(0, bytesRead).indexOf(10);
        const header = newline > 0 ? JSON.parse(buffer.toString('utf8', 0, newline)) : null;
        if (header?.type !== 'session' || header.id !== sessionId) throw new Error('Mismatched conversation.');
      } catch { throw new Error('The original Pi conversation file could not be verified.'); }
      finally { await file.close(); }
      checkScope();
      const taskId = sleeping?.taskId ?? record?.taskId;
      const context: TerminalContext = taskId ? { kind: 'task', id: taskId } : { kind: 'workspace', id: sleeping?.workspaceTabId ?? record?.tabId ?? randomUUID() };
      return await withContext(root, context, async () => {
        checkScope();
        const opened = await open(peer, root, context, 'pi', headlessSize, headlessColors, sleeping?.terminalKey ?? randomUUID(), { sessionFile, marker, checkScope });
        if (!opened.session) throw new Error('Could not resume the Pi conversation.');
        observe(scope, context, peer.coreId, opened.address, opened.session, opened.identityRank, undefined, browserEndpoint(peer.coreId, opened, opened.session));
        await confirmConversation(opened.piChannel, sessionId, checkScope);
        return { context, address: opened.address, coreId: peer.coreId, session: opened.session };
      }, true);
    } finally { peer.close(); }
  }

  function view(id: string) {
    const active = views.get(id);
    if (!active) throw new Error('Terminal view is no longer attached.');
    return active;
  }

  function observedPiSource(scope: Observation, { coreId, address }: TerminalLinkRef): AlertSource | undefined {
    if (observation !== scope) return;
    for (const { context, sessions } of scope.screens.values()) {
      const source = sessions.get(address);
      if (source?.coreId === coreId) return { context, session: source.session, coreId, address };
    }
  }

  function retireObservedBrowserCore(coreId: string) {
    // Activity subscriptions may still hold the old snapshots after a
    // separate Browser subscription confirms the provider has moved on.
    for (const { sessions } of observation?.screens.values() ?? []) {
      for (const entry of sessions.values()) if (entry.coreId === coreId) entry.browserCoreRetired = true;
    }
    taskAuthority.retireCore(coreId);
  }

  function watchBrowserLaunchEnd({ coreId, address }: BrowserPiEndpoint, ended: (reason?: BrowserLaunchEnd) => void) {
    // Independent of visible terminals and workspace observations. An
    // unreachable core alone is not proof of terminal exit.
    let processId: number | undefined;
    return provider.watchAgent(coreId, address, (activity, _live, available) => {
      if (available !== false && activity.state === 'exited') ended('terminal-exit');
    }, pid => {
      if (pid === undefined) return;
      if (processId !== undefined && processId !== pid) ended('terminal-exit');
      processId = pid;
    }, () => {
      retireObservedBrowserCore(coreId);
      ended('core-mismatch');
    });
  }

  function interactiveView(id: string) {
    const active = view(id);
    if (active.readOnly) throw new Error('This terminal preview is read-only.');
    return active;
  }

  function restartablePi(root: string, id: string) {
    const active = views.get(id);
    const scope = observation;
    const sleep = scope?.sleep;
    if (!active || active.readOnly || active.root !== root || scope?.root !== root || !sleep || !active.piChannel
      || active.session?.kind !== 'pi-session' || !active.session.terminalKey) return;
    return { active, scope, sleep, channel: active.piChannel, terminalKey: active.session.terminalKey, key: active.session.key };
  }

  async function restartPi(root: string, id: string, confirm: RestartConfirmation, findConversation?: FindRestartConversation) {
    const candidate = restartablePi(root, id);
    if (!candidate) throw new Error('This Pi terminal is no longer available for restart.');
    const { active, scope, sleep, channel, terminalKey, key } = candidate;
    const { context, coreId, address } = active;
    const signature = processKey(coreId, address);
    return withContext(root, context, async () => {
      function checkScope() {
        if (observation !== scope) throw new Error('The active workspace changed.');
      }
      function checkView() {
        checkScope();
        if (views.get(id) !== active || shuttingDown.has(signature)) throw new Error('The Pi terminal changed or is already shutting down.');
      }
      checkView();
      if (!await sleep.ready) throw new Error('The restart checkpoint store is unavailable.');
      const peer = await provider.connect();
      try {
        if (peer.coreId !== coreId) throw new Error('The terminal provider changed.');
        const cwd = context.kind === 'task' ? await taskDirectory(root, context.id) : await realpath(root);
        const identity = context.kind === 'task' ? context.id : { workspace: context.id };
        if (!identities(root, identity, cwd, 'pi', terminalKey).includes(key)) throw new Error('The Pi terminal directory changed.');
        async function checkIdleTerminal() {
          const terminals = await peer.list();
          checkView();
          const terminal = terminals.find(live => live.address === address && live.cwd === cwd && live.labels[sessionLabel] === key
            && live.labels[moduleLabel] === terminalKey && piChannelFromLabels(live.labels) === channel);
          if (!terminal) throw new Error('The Pi terminal changed or is no longer running.');
          if (terminals.some(child => child.parent === address)) throw new Error('Close Pi’s child terminals before restarting.');
          if (terminal.activity.question) throw new Error('Answer the open question in Pi before restarting.');
          if (terminal.activity.state === 'working') throw new Error('Wait for Pi to finish working before restarting.');
          if (!sleepable(terminal.activity)) throw new Error('Herdr cannot confirm that Pi is idle. Leave this process open and check its terminal.');
        }
        await checkIdleTerminal();
        const plan = await planPiRestart(channel, context, cwd, findConversation);
        checkView();
        if (!await confirm(plan.method === 'legacy-terminate')) return false;
        checkView();
        const { point, method } = plan;
        const saved: SleepingPi = { ...point, key, terminalKey, coreId, address,
          ...(context.kind === 'task' ? { taskId: context.id } : { workspaceTabId: context.id }) };
        await verifyPiSleepPoint(saved);
        await sleep.store.put(saved);
        sleep.records.set(key, saved);
        try {
          // Unlike the cooperative requests, Herdr termination cannot recheck the
          // selected branch inside Pi. Revalidate it after the explicit warning.
          if (method === 'legacy-terminate' && !sameRestartPlan(plan, await planPiRestart(channel, context, cwd, findConversation))) {
            throw new Error('The saved conversation or its restart capabilities changed. Pi was left running.');
          }
          await verifyPiSleepPoint(saved);
          await checkIdleTerminal();
        } catch (error) {
          await removeSleepRecord(sleep, key, root);
          throw error;
        }
        shuttingDown.add(signature);
        // If the reply is lost, the old process may still exit. Keep the checkpoint
        // and only let the module reconnect once Herdr confirms the terminal is gone.
        const response = await (method === 'restart' ? requestPiRestart(channel, point)
          : method === 'legacy-sleep' ? requestPiSleep(channel, point).then(accepted => accepted === undefined ? undefined
            : accepted ? { accepted: true } as const : { accepted: false, reason: 'The older integration no longer confirms it is safe to close Pi.' } as const)
          : peer.end(address).then(() => ({ accepted: true } as const))).catch(() => undefined);
        try {
          if (response?.accepted === false) {
            await removeSleepRecord(sleep, key, root);
            throw new Error(response.reason);
          }
          for (let retry = 0; retry < 25; retry++) {
            if (!(await peer.list({ [sessionLabel]: key })).some(live => live.address === address)) {
              shuttingDown.delete(signature);
              // Invalidate attachments to the old process before queued UI operations can run.
              for (const [viewId, attached] of views) if (attached.coreId === coreId && attached.address === address) detach(viewId);
              checkScope();
              onActivity(root);
              return true;
            }
            await delay(200, undefined, { ref: false });
          }
          throw new Error(response?.accepted
            ? 'Pi is still shutting down. Use Reconnect in this tab after it exits.'
            : 'Pi did not confirm shutdown. The saved conversation was kept; check this terminal before retrying.');
        } finally {
          // Do not permanently block access to a Pi that may never have received the request.
          if (!response?.accepted) shuttingDown.delete(signature);
        }
      } finally { peer.close(); }
    });
  }

  async function requireLiveChild(peer: TerminalControl, parent: string, ref: TerminalLinkRef) {
    if (peer.coreId !== ref.coreId) throw new Error('This terminal belongs to a different or previous Herdr Core.');
    const terminals = await peer.list();
    const child = terminals.find(({ address }) => address === ref.address);
    if (!child || child.activity.state === 'exited') throw new Error(`Herdr terminal ${ref.address} is no longer running.`);
    if (child.parent !== parent || !terminals.some(terminal => terminal.address === parent && terminal.activity.state !== 'exited')) {
      throw new Error('This terminal was not started by the source Pi session.');
    }
  }

  function detach(id: string) {
    const active = views.get(id);
    views.delete(id);
    if (!active) return;
    active.stream.close();
    const agent = observation?.screens.get(`${active.context.kind}:${active.context.id}`)?.sessions.get(active.address);
    if (agent?.coreId === active.coreId && !hasView(active.coreId, active.address)) agent.detachedSince = Date.now();
  }

  return {
    getAgentProcesses(root: string): PiProcess[] {
      if (observation?.root !== root) return [];
      const addressKey = (coreId: string, address: string) => JSON.stringify([coreId, address]);
      const attached = new Set([...views.values()].filter(view => view.root === root)
        .map(({ coreId, address }) => addressKey(coreId, address)));
      const processes = new Map<number, PiProcess>();
      for (const { context, sessions } of observation.screens.values()) for (const [address, agent] of sessions) {
        if (agent.pid === undefined || agent.activity.state === 'exited') continue;
        const hasView = attached.has(addressKey(agent.coreId, address));
        if (hasView || !processes.has(agent.pid)) {
          processes.set(agent.pid, { pid: agent.pid, address, context, state: agent.activity.state, attached: hasView });
        }
      }
      return [...processes.values()];
    },
    startObserving,
    stopObserving,
    setViewVisibility(id: string, visible: boolean, tabTitle?: string) {
      const attached = views.get(id);
      if (attached) {
        attached.visible = visible;
        attached.tabTitle = tabTitle;
      }
    },
    openAgents(root: string) {
      const result = new Map<string, import('../pi-agents').OpenAgent>();
      if (observation?.root !== root) return [];
      for (const view of views.values()) {
        const { session, context, coreId, address, parent } = view;
        if (view.root !== root || view.readOnly || !session || shuttingDown.has(processKey(coreId, address))) continue;
        const agent = observation.screens.get(`${context.kind}:${context.id}`)?.sessions.get(address);
        if (!agent?.available || agent.coreId !== coreId) continue;
        const title = view.tabTitle || view.childName || (context.kind === 'task' ? context.id : 'Pi');
        result.set(processKey(coreId, address), { session, context, coreId, address, parent, title, activity: agent.activity });
      }
      return [...result.values()];
    },
    isPiAttended(root: string, token: string) {
      return [...views.values()].some(view => view.root === root && view.visible
        && view.session?.kind === 'pi-session' && view.notifyToken === token);
    },
    openConversation(root: string, sessionId: string, record?: InboxConversation, signal?: AbortSignal) {
      const key = JSON.stringify([root, sessionId]);
      const existing = conversationOpens.get(key);
      if (existing) return existing;
      const pending = openConversation(root, sessionId, record, signal).finally(() => conversationOpens.delete(key));
      conversationOpens.set(key, pending);
      return pending;
    },
    async confirmConversationPeer(root: string, source: AlertSource, sessionId: string, signal: AbortSignal) {
      const scope = observation;
      const checkScope = () => {
        signal.throwIfAborted();
        if (!scope || scope.root !== root || observation !== scope) throw new Error('The active workspace changed.');
      };
      checkScope();
      const peer = await provider.connect();
      try {
        const terminal = await findAlertTerminal(peer, source);
        await confirmConversation(terminal && piChannelFromLabels(terminal.labels), sessionId, checkScope, true);
      } finally { peer.close(); }
    },
    async identifyAlertSource(root: string, token: string): Promise<AlertSource | undefined> {
      const scope = observation;
      if (!scope || scope.root !== root) return;
      const peer = await provider.connect();
      const { coreId } = peer;
      let address: string;
      try {
        const live = (await peer.list({ [piNotifyLabel]: token }))
          .filter(terminal => terminal.labels[piNotifyLabel] === token && terminal.activity.state !== 'exited');
        if (live.length !== 1) return;
        address = live[0].address;
      } finally { peer.close(); }
      const ref = { coreId, address };
      const known = observedPiSource(scope, ref);
      if (known) return known;
      await restoreActivity(scope);
      return observedPiSource(scope, ref);
    },
    startTaskPi(root: string, taskId: string, prompt: string, signal: AbortSignal, sourceTaskId?: string) {
      const context: TerminalContext = { kind: 'task', id: taskId };
      const scope = observation;
      function checkScope() {
        signal.throwIfAborted();
        if (!scope || scope.root !== root || observation !== scope) throw new Error('The active workspace changed.');
      }
      return withContext(root, context, async () => {
        checkScope();
        const peer = await provider.connect();
        try {
          const terminalKey = randomUUID();
          const opened = await open(peer, root, context, 'pi', headlessSize, headlessColors, terminalKey, { prompt, sourceTaskId, checkScope });
          if (scope && opened.session) observe(scope, context, peer.coreId, opened.address, opened.session, opened.identityRank, undefined,
            browserEndpoint(peer.coreId, opened, opened.session));
          return { terminalKey, address: opened.address, coreId: peer.coreId };
        } finally { peer.close(); }
      });
    },
    async resolveLivePi(root: string, ref: TerminalLinkRef): Promise<AlertSource> {
      const scope = observation;
      if (scope?.root !== root) throw new Error('The active workspace changed.');
      const peer = await provider.connect();
      try {
        if (peer.coreId !== ref.coreId) throw new Error('This Pi session belongs to a different or previous Herdr Core.');
        if (!observedPiSource(scope, ref)) await restoreActivity(scope);
        const source = observedPiSource(scope, ref);
        const live = source && await findAlertTerminal(peer, source);
        if (observation !== scope) throw new Error('The active workspace changed.');
        if (!live || !source) throw new Error('This Pi session is no longer live or does not belong to this workspace.');
        return source;
      } finally { peer.close(); }
    },
    async isAlertSourceLive(source: AlertSource) {
      const peer = await provider.connect();
      try { return !!await findAlertTerminal(peer, source); }
      finally { peer.close(); }
    },
    getActivity(root: string): SessionActivity[] {
      if (observation?.root !== root) return [];
      const { screens, sleep, discovered } = observation;
      const sleeping = discovered ? [...sleep?.records.values() ?? []].filter((record): record is SleepingPi & { taskId: string } => {
        if (!record.taskId) return false;
        const screen = screens.get(`task:${record.taskId}`);
        return ![...screen?.sessions.values() ?? []].some(agent => agent.session.kind === 'pi-session'
          && agent.session.terminalKey === record.terminalKey && agent.activity.state !== 'exited');
      }) : [];
      const sleepingKeys = new Set(sleeping.map(({ key }) => key));
      const activity = [...screens.values()].flatMap(({ context, sessions }) => {
        const preferred = new Map<string, ObservedAgent>();
        const module = ({ session }: ObservedAgent) => session.kind === 'pi-session' ? session.terminalKey : undefined;
        if (profiles.length > 1) for (const agent of sessions.values()) {
          const key = module(agent);
          if (!key) continue;
          const previous = preferred.get(key);
          if (!previous || previous.activity.state === 'exited'
            || (agent.activity.state !== 'exited' && (agent.identityRank ?? Infinity) <= (previous.identityRank ?? Infinity))) preferred.set(key, agent);
        }
        return [...sessions].flatMap(([address, agent]) => {
          const key = module(agent);
          if (agent.session.kind === 'pi-session' && sleepingKeys.has(agent.session.key)) return [];
          return !key || !preferred.has(key) || preferred.get(key) === agent ? [{ context, address, session: agent.session, activity: agent.activity }] : [];
        });
      });
      return [...activity, ...sleeping.map((record): SessionActivity => ({ context: { kind: 'task', id: record.taskId },
        address: record.address, session: piSession(record.key, record.terminalKey), activity: { state: 'sleeping', question: false }, sleepingTitle: record.title }))];
    },
    getInboxActivity(root: string) {
      if (observation?.root !== root) return [];
      return [...observation.screens.values()].flatMap(({ context, sessions }) => [...sessions].map(([address, agent]) => ({
        source: { context, address, coreId: agent.coreId, session: agent.session }, available: agent.available,
        question: agent.activity.question, questionId: agent.activity.questionId,
      })));
    },
    subagentMcpChannels(root: string, taskId: string) {
      if (observation?.root !== root) return [];
      const agents = observation.screens.get(`task:${taskId}`)?.sessions.values() ?? [];
      return Array.from(agents).flatMap(({ session, activity, subagent }) =>
        session.kind === 'subagent' && activity.state !== 'exited' && subagent?.mcpChannel ? [{ subagentId: session.id, channel: subagent.mcpChannel }] : []);
    },
    async childTerminalLink(source: AlertSource, address: unknown) {
      if (!isHerdrAddress(address)) throw new Error('Use a local Herdr terminal ID, for example t1xp.');
      const peer = await provider.connect();
      try {
        const ref = { coreId: source.coreId, address };
        await requireLiveChild(peer, source.address, ref);
        return terminalLink(ref);
      } finally { peer.close(); }
    },
    async listSubagents(root: string, taskId: string): Promise<Subagent[]> {
      const peer = await provider.connect();
      try { return (await findSubagents(peer, root, taskId)).map(({ terminal: _terminal, ...child }) => child); }
      finally { peer.close(); }
    },
    attach(root: string, context: TerminalContext, target: TerminalTarget, size: TerminalSize, colors: TerminalColors, source?: AlertSource): Promise<string> {
      return withContext(root, context, async () => {
        if (context.kind === 'workspace' && (target.kind === 'subagent' || target.kind === 'pi-session')) throw new Error('This terminal requires a task context.');
        const scope = observation?.root === root ? observation : undefined;
        const peer = await provider.connect();
        try {
          if (target.kind === 'observe-child') {
            const pi = views.get(target.source);
            const ref = parseTerminalLink(target.href);
            if (!scope || !ref || !pi?.session || pi.root !== root || pi.context.kind !== context.kind || pi.context.id !== context.id) {
              throw new Error('Open this link from its live Workspace Pi terminal.');
            }
            if (ref.coreId !== pi.coreId) throw new Error('This terminal belongs to a different or previous Herdr Core.');
            await requireLiveChild(peer, pi.address, ref);
            const stream = await peer.attach(ref.address, size, colors, true);
            const id = randomUUID();
            views.set(id, { stream, coreId: peer.coreId, address: ref.address, root, context, readOnly: true });
            return id;
          }
          let opened: OpenSession;
          if (target.kind === 'alert-source' || target.kind === 'inbox-source' || target.kind === 'navigation-source') {
            if (!source || source.context.kind !== context.kind || source.context.id !== context.id) throw new Error('This Pi source is unavailable.');
            const live = await findAlertTerminal(peer, source);
            if (!live) throw new Error('The Pi source is no longer running.');
            const cwd = context.kind === 'task' && live.labels[piBrowserLabel] === '1' ? await taskDirectory(root, context.id).catch(() => undefined) : undefined;
            const taskPin = cwd && matchesBrowserTask(live, source.session, root, context.id, cwd) ? await verifiedBrowserTaskDirectory(root, cwd) : undefined;
            opened = openPiSession(live, source.session, taskPin);
          } else if (target.kind === 'subagent') {
            const cwd = await taskDirectory(root, context.id);
            let child = (await findSubagents(peer, root, context.id, cwd)).find(({ id }) => id === target.id);
            if (!child && target.resumeFrom) {
              const parent = views.get(target.resumeFrom);
              if (!parent?.piChannel || parent.readOnly || parent.root !== root || parent.coreId !== peer.coreId
                || parent.context.kind !== 'task' || parent.context.id !== context.id) throw new Error('The original parent is unavailable.');
              const address = await resumeChild(parent.piChannel, target.id);
              child = (await findSubagents(peer, root, context.id, cwd)).find(candidate =>
                candidate.id === target.id && candidate.address === address && candidate.parent === parent.address);
              if (!child) throw new Error('Could not verify the restored subagent.');
              onSubagentsChanged(root);
            }
            if (!child) throw new Error('This subagent terminal is no longer running.');
            opened = openPiSession(child.terminal, { kind: 'subagent', id: child.id }, await verifiedBrowserTaskDirectory(root, cwd));
          } else if (target.kind === 'pi-session') {
            const cwd = await taskDirectory(root, context.id);
            const lead = await findFirstLive(peer, cwd, [target.key], identities(root, context.id, cwd, 'pi'));
            if (lead) opened = openSession(lead, 'pi', undefined, await verifiedBrowserTaskDirectory(root, cwd));
            else {
              const saved = await scope?.sleep?.store.get(target.key);
              if (!saved || saved.taskId !== context.id || saved.cwd !== cwd || !identities(root, context.id, cwd, 'pi', saved.terminalKey).includes(saved.key)) {
                throw new Error('The parent Pi terminal is no longer running.');
              }
              opened = await open(peer, root, context, 'pi', size, colors, saved.terminalKey);
            }
          } else {
            const { program, key: terminalKey } = target;
            opened = await open(peer, root, context, program, size, colors, terminalKey);
          }
          const { address, session } = opened;
          if (shuttingDown.has(processKey(peer.coreId, address))) throw new Error('Pi is still shutting down. Reconnect in a moment.');
          const stream = await peer.attach(address, size, colors);
          const id = randomUUID();
          views.set(id, { stream, coreId: peer.coreId, root, context, ...opened });
          if (scope && session) observe(scope, context, peer.coreId, address, session, opened.identityRank, undefined, browserEndpoint(peer.coreId, opened, session));
          return id;
        } catch (error) {
          peer.close();
          throw error;
        }
      }, true);
    },
    async findPiChannel(root: string, taskId: string, target?: PiTarget): Promise<string> {
      const peer = await provider.connect();
      try {
        if (target?.kind === 'subagent') {
          const child = (await findSubagents(peer, root, taskId)).find(({ id }) => id === target.id);
          if (!child) throw new Error('This subagent terminal is no longer running.');
          const piChannel = piChannelFromLabels(child.terminal.labels);
          if (!piChannel) throw new Error('This subagent does not have the Workspace preview extension.');
          return piChannel;
        }
        const cwd = await taskDirectory(root, taskId);
        const taskKeys = identities(root, taskId, cwd, 'pi');
        const keys = target?.kind === 'terminal' ? identities(root, taskId, cwd, 'pi', target.key) : target && [target.key];
        const matching = keys
          ? [await findFirstLive(peer, cwd, keys, taskKeys)]
          : (await listAppSessions(peer)).filter(session => matchesPiTask(session, cwd, taskKeys));
        if (matching.length > 1) throw new Error('Select the Pi terminal you want to add this text to.');
        if (!matching[0]) throw new Error('Open a Pi terminal for this task first.');
        const piChannel = piChannelFromLabels(matching[0].labels);
        if (!piChannel) throw new Error('Start a new Pi session to load the Workspace extension.');
        return piChannel;
      } finally { peer.close(); }
    },
    canRestartPi: (root: string, id: string) => !!restartablePi(root, id),
    restartPi,
    livePiReference(root: string, id: string) {
      const active = views.get(id);
      if (active?.root === root && active.session) return { address: active.address, coreId: active.coreId };
    },
    browserChannelForAttachment(scope: BrowserContext, id: string) {
      const active = views.get(id);
      if (active?.session && !active.readOnly && active.root === scope.root
        && active.context.id === (active.context.kind === 'task' ? scope.taskId : scope.workspaceTabId)) {
        const observed = observation?.root === scope.root ? observation : undefined;
        const screen = observed?.screens.get(`${active.context.kind}:${active.context.id}`);
        const launch = screen?.sessions.get(active.address);
        const browserScope = observedBrowserDirectory(observed, active.context);
        if (launch?.browserCoreRetired || (active.context.kind === 'task' && (!active.taskDirectory
          || !sameBrowserTaskDirectory(launch?.browser?.taskDirectory, active.taskDirectory)
          || (browserScope && !sameBrowserTaskDirectory(browserScope.directory, active.taskDirectory))))) return;
        const endpoint = browserEndpoint(active.coreId, active, active.session);
        if (endpoint && browserAuthority(scope.root, active.context, endpoint)) return endpoint;
      }
    },
    beginBrowserTaskRefresh,
    browserLaunches(root: string) {
      const scope = observation;
      if (scope?.root !== root) return [];
      return [...scope.screens.values()].flatMap(({ context, sessions }) => {
        const browserScope = observedBrowserDirectory(scope, context);
        return [...sessions.values()].flatMap(agent => agent.browser && !agent.browserCoreRetired && agent.activity.state !== 'exited'
          && browserAuthority(root, context, agent.browser) && (!browserScope || sameBrowserTaskDirectory(browserScope.directory, agent.browser.taskDirectory))
          ? [{ context: toBrowserContext(root, context), endpoint: agent.browser }] : []);
      });
    },
    async isBrowserLaunchLive(identity: BrowserContext & BrowserPiEndpoint, coreMismatch?: () => void) {
      const scope = observation;
      if (scope?.root !== identity.root) return false;
      const screen = scope.screens.get(identity.taskId === undefined ? `workspace:${identity.workspaceTabId}` : `task:${identity.taskId}`);
      const entry = screen?.sessions.get(identity.address);
      const current = () => {
        const browserScope = screen && observedBrowserDirectory(scope, screen.context);
        return observation === scope && !!screen && screen.sessions.get(identity.address) === entry
          && browserAuthority(identity.root, screen.context, identity) && !entry?.browserCoreRetired && entry?.activity.state !== 'exited'
          && (!browserScope || sameBrowserTaskDirectory(browserScope.directory, identity.taskDirectory));
      };
      if (!entry || !screen || !current() || entry.coreId !== identity.coreId || entry.browser?.path !== identity.path
        || !sameBrowserTaskDirectory(entry.browser.taskDirectory, identity.taskDirectory)) return false;
      const peer = await provider.connect();
      let live: LiveTerminal | undefined;
      try {
        if (peer.coreId !== identity.coreId) {
          retireObservedBrowserCore(identity.coreId);
          coreMismatch?.();
          return false;
        }
        live = await findAlertTerminal(peer, { context: screen.context, session: entry.session, coreId: identity.coreId, address: identity.address });
      } finally { peer.close(); }
      if (!current() || !live || live.labels[piBrowserLabel] !== '1' || piChannelFromLabels(live.labels) !== identity.path) return false;
      const { taskId, root } = identity;
      if (taskId !== undefined) {
        // A live Herdr address and correct labels do not prove the task still
        // exists in the same canonical directory. Check after the provider read.
        const check = ++browserTaskCheck;
        const task = await workspace.readTask(root, taskId).catch(() => undefined);
        if (!task || task.id !== taskId) {
          // A failed briefing read may mean deletion or a transient error.
          // Only a successful trusted inventory can distinguish those cases.
          const reconcile = beginBrowserTaskRefresh(root, [taskId], true);
          const catalog = reconcile && await workspace.listTasks(root).catch(() => undefined);
          if (catalog?.root === root) await reconcile?.(catalog.tasks);
          return false;
        }
        const directory = await currentBrowserDirectory(root, task);
        if (!recordBrowserScope(scope, taskId, check, directory) || !directory || !sameBrowserTaskDirectory(directory, identity.taskDirectory)
          || !matchesBrowserTask(live, entry.session, root, taskId, directory.path)) return false;
      }
      return current();
    },
    watchBrowserTerminalEnd(endpoint: BrowserPiEndpoint, ended: (reason?: BrowserLaunchEnd) => void) {
      return taskAuthority.watch(endpoint, ended) ?? watchBrowserLaunchEnd(endpoint, ended);
    },
    piDraftChannel(root: string, context: TerminalContext, id: string): string {
      const attached = interactiveView(id);
      if (attached.root !== root || attached.context.kind !== context.kind || attached.context.id !== context.id
        || !attached.session || !attached.piChannel || shuttingDown.has(processKey(attached.coreId, attached.address))) {
        throw new Error('That Pi conversation is not available in this tab.');
      }
      return attached.piChannel;
    },
    piDirectoryForAttachment(id: string, root: string): string {
      const attached = interactiveView(id);
      if (attached.root !== root || !attached.session || !attached.cwd) throw new Error('This Pi terminal is not available in the active workspace.');
      return attached.cwd;
    },
    piChannelForAttachment(id: string, root?: string): string {
      const attached = view(id);
      if (root !== undefined && attached.root !== root) throw new Error('Invalid workspace selection.');
      const { piChannel } = attached;
      if (!piChannel) throw new Error('The Pi preview extension is unavailable in this terminal.');
      return piChannel;
    },
    read: (id: string) => view(id).stream.next(),
    write: (id: string, text: string) => interactiveView(id).stream.write(text),
    resize: (id: string, size: TerminalSize) => interactiveView(id).stream.resize(size),
    updateColors: (id: string, colors: TerminalColors) => interactiveView(id).stream.updateColors(colors),
    detach,
    detachAll: () => { for (const id of views.keys()) detach(id); },
    async end(id: string) {
      const active = interactiveView(id);
      const { coreId, address, root, context, session } = active;
      await withContext(root, context, async () => {
        if (views.get(id) !== active || shuttingDown.has(processKey(coreId, address))) throw new Error('The terminal changed or is already shutting down.');
        const control = await provider.connect();
        try {
          if (coreId !== control.coreId) throw new Error('The terminal provider changed.');
          await control.end(address);
          const sleep = observation?.root === root ? observation.sleep : undefined;
          if (sleep && session?.kind === 'pi-session') {
            await sleep.ready;
            for (const record of sleep.records.values()) {
              if (record.key === session.key || (matchesSavedContext(record, context) && record.terminalKey === session.terminalKey)) {
                await removeSleepRecord(sleep, record.key, root).catch(() => {});
              }
            }
          }
        } finally { control.close(); }
      });
    },
  };
}
