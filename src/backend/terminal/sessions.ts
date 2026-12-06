import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open as openFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isPiSessionKey, isTerminalKey } from '../../shared/desktop-api';
import type { BrowserContext } from '../../shared/browser';
import type { AgentActivity, AgentSession, PiTarget, SessionActivity, Subagent, TerminalColors, TerminalContext, TerminalProgram, TerminalSize, TerminalTarget } from '../../shared/desktop-api';
import type { WorkspaceReader } from '../workspace-cli';
import { workspaceSettingsPath } from '../workspace-settings';
import type { PiProcess } from '../../shared/runtime-status';
import type { AlertSource } from '../../shared/pi-alerts';
import { currentPiConversation, preparePiSleep, requestPiSleep } from './pi-channel';
import { createPiSleepStore, verifyPiSleepPoint, type SleepingPi } from './pi-sleep-store';
import type { InboxConversation } from './pi-inbox-state';
import { trackCompletedTurn } from './completed-turn';
import { prepareLaunch } from './agent';
import { hasPiFeature, piBrowserLabel, piChannelFromLabels, piNotifyLabel, type PiLaunchProfile } from './pi-launch';
import type { LiveTerminal, SessionStream, TerminalControl, TerminalProvider } from './provider';
import { isHerdrAddress, parseTerminalLink, terminalLink, type TerminalLinkRef } from '../../shared/workspace-links';

const sessionLabel = 'workspace-app-session';
const piTaskLabel = 'workspace-app-pi-task';
const generalTabLabel = 'workspace-app-general-tab';
const moduleLabel = 'workspace-app-terminal-key';
const sessionName = (key: string) => `ws-${key.slice(0, 29)}`;
const headlessSize: TerminalSize = { cols: 100, rows: 30 };
const headlessColors: TerminalColors = { foreground: '#fafafa', background: '#0a0a0a', cursor: '#fafafa' };

type OpenSession = { address: string; notifyToken?: string; piChannel?: string; supportsBrowser?: boolean; session?: AgentSession; identityRank?: number };

type AppSession = LiveTerminal & { name: string; labels: Record<string, unknown> & { [sessionLabel]: string } };

function isAppSession(value: LiveTerminal): value is AppSession {
  return typeof value.name === 'string' && typeof value.labels[sessionLabel] === 'string';
}

function insideTasks(tasksDir: string, cwd: string): boolean {
  const subpath = relative(tasksDir, cwd);
  return Boolean(subpath) && !isAbsolute(subpath) && subpath !== '..' && !subpath.startsWith(`..${sep}`);
}

type SleepOptions = { profile: string; idleMs?: number; sweepMs?: number };
const sleepable = ({ state, question }: AgentActivity) => !question && (state === 'idle' || state === 'done');

export function createTerminalSessions(provider: TerminalProvider, workspace: WorkspaceReader, profile: string, extensions: PiLaunchProfile | undefined, onActivity: (root: string) => void, onCompletedTurn: (root: string, taskId: string, subagentName?: string) => void, onSubagentsChanged: (root: string) => void, savedProfileId?: string, notifyEndpoint?: string, inboxDirectory?: (root: string) => string, sleepOptions?: SleepOptions) {
  const supportsDelegation = hasPiFeature(extensions, 'delegation');
  const idleMs = sleepOptions?.idleMs ?? 15 * 60_000;
  type ObservedSubagent = { name: string; mcpChannel?: string };
  type ObservedAgent = { coreId: string; session: AgentSession; identityRank?: number; subagent?: ObservedSubagent; pid?: number; activity: AgentActivity; available: boolean; detachedSince: number; idleSince?: number; stop: () => void };
  type ObservedScreen = { context: TerminalContext; sessions: Map<string, ObservedAgent> };
  type SleepState = { store: ReturnType<typeof createPiSleepStore>; records: Map<string, SleepingPi>; ready: Promise<boolean>; timer: NodeJS.Timeout };
  type Observation = { root: string; screens: Map<string, ObservedScreen>; stopSubagents?: () => void; discovered?: boolean; sleep?: SleepState };
  let observation: Observation | undefined;

  function observe(scope: Observation, context: TerminalContext, coreId: string, address: string, session: AgentSession, identityRank?: number, subagent?: ObservedSubagent) {
    if (observation !== scope) return;
    const { root, screens } = scope;
    const screenKey = `${context.kind}:${context.id}`;
    let screen = screens.get(screenKey);
    if (!screen) screens.set(screenKey, screen = { context, sessions: new Map() });
    const { sessions } = screen;
    const previous = sessions.get(address);
    if (previous?.coreId === coreId) {
      if (subagent) previous.subagent = subagent;
      if (session.kind === 'pi-session' && session.terminalKey && previous.session.kind === 'pi-session' && !previous.session.terminalKey) {
        previous.session = session;
        previous.identityRank = identityRank;
        onActivity(root);
      }
      return;
    }
    // Do not keep exited reports across new sessions.
    for (const [key, agent] of sessions) {
      if (agent.coreId !== coreId || agent.activity.state === 'exited') { agent.stop(); sessions.delete(key); }
    }
    const entry: ObservedAgent = { coreId, session, identityRank, subagent, activity: { state: 'unknown', question: false }, available: false, detachedSince: Date.now(), stop: () => {} };
    sessions.set(address, entry);
    const completedTurn = trackCompletedTurn();
    entry.stop = provider.watchAgent(coreId, address, (activity, live, available = true) => {
      if (observation !== scope) return;
      if (context.kind === 'task' && completedTurn(activity, live)) onCompletedTurn(root, context.id, entry.subagent?.name);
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
    const scope: Observation = { root, screens: new Map() };
    observation = scope;
    let refreshing = false;
    let dirty = false;
    async function refresh() {
      if (observation !== scope) return;
      if (refreshing) { dirty = true; return; }
      refreshing = true;
      // An unavailable terminal provider must not prevent opening a workspace.
      try {
        await restoreActivity(scope);
        if (observation === scope && !scope.discovered) { scope.discovered = true; onActivity(root); }
      } catch { /* Activity is optional. */ }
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

  function savedForModule(sleep: SleepState | undefined, taskId: string, terminalKey: string) {
    return [...sleep?.records.values() ?? []].find(record => record.taskId === taskId && record.terminalKey === terminalKey);
  }

  async function sweepDetached(scope: Observation) {
    const { root, sleep } = scope;
    if (!sleep || !await sleep.ready) return;
    for (const { context, sessions } of scope.screens.values()) {
      if (observation !== scope) return;
      if (context.kind !== 'task') continue;
      const contextKey = contextKeyFor(root, context);
      for (const [address, agent] of sessions) {
        const { session, coreId } = agent;
        if (session.kind !== 'pi-session' || !session.terminalKey || !agent.available) continue;
        const terminalKey = session.terminalKey;
        const record = savedForModule(sleep, context.id, terminalKey);
        const due = () => observation === scope && agent.available && agent.idleSince !== undefined
          && Date.now() - Math.max(agent.idleSince, agent.detachedSince) >= idleMs && !hasView(coreId, address) && !requestedAttachments.has(contextKey);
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
            if (!channel || !sleepable(terminal.activity) || terminals.some(child => child.parent === address) || !due()) return;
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

  async function findSubagents(peer: TerminalControl, root: string, taskId: string): Promise<(Subagent & { terminal: LiveTerminal })[]> {
    const cwd = await taskDirectory(root, taskId);
    const keys = identities(root, taskId, cwd, 'pi');
    const terminals = (await Promise.all(profiles.map(({ key }, index) => peer.list({
      ...subagentProfile(key), 'workspace-app-subagent-task': keys[index],
    })))).flat();
    if (!terminals.length) return [];
    const parents = new Map((await Promise.all(keys.map(key => listAppSessions(peer, { [piTaskLabel]: key }))))
      .flat().filter(session => matchesPiTask(session, cwd, keys)).map(session => [session.address, session]));
    return terminals.flatMap((terminal) => {
      const child = subagentFromTerminal(terminal, cwd);
      if (!child) return [];
      const parentLabels = parents.get(child.parent)?.labels;
      const parentKey = parentLabels?.[sessionLabel];
      const parentTerminalKey = parentLabels?.[moduleLabel];
      return [{ ...child, terminal,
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

  async function restoreActivity(scope: Observation): Promise<void> {
    const { root } = scope;
    const peer = await provider.connect();
    const { coreId } = peer;
    let terminals: LiveTerminal[];
    try {
      if (observation !== scope) return;
      terminals = await peer.list();
    } finally { peer.close(); }
    if (observation !== scope || !terminals.length) return;
    const workspaceCwd = await realpath(root);
    if (observation !== scope) return;
    const byTask = new Map<unknown, LiveTerminal[]>();
    for (const terminal of terminals) {
      const { labels } = terminal;
      const tabId = labels[generalTabLabel];
      if (isAppSession(terminal) && isTerminalKey(tabId)) {
        const terminalKey = labels[moduleLabel];
        const key = terminal.labels[sessionLabel];
        if (terminal.cwd === workspaceCwd && terminal.name === sessionName(key) && isTerminalKey(terminalKey)) {
          const rank = identities(root, { workspace: tabId }, workspaceCwd, 'pi', terminalKey).indexOf(key);
          if (rank >= 0) observe(scope, { kind: 'workspace', id: tabId }, coreId, terminal.address, piSession(key, terminalKey), rank);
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
    if (!byTask.size) return;
    const { tasks } = await workspace.listTasks(root);
    if (observation !== scope) return;
    const candidates = tasks.flatMap(({ id, archived, error, directory }) => !archived && !error && directory ? [{ id, directory }] : []);
    if (!candidates.length) return;
    const tasksDir = await realpath(join(root, 'tasks'));
    await Promise.all(candidates.map(async ({ id, directory }) => {
      const cwd = await realpath(directory).catch(() => undefined);
      if (!cwd || !insideTasks(tasksDir, cwd)) return;
      const keys = identities(root, id, cwd, 'pi');
      for (const terminal of keys.flatMap(key => byTask.get(key) ?? [])) {
        if (isAppSession(terminal)) {
          if (matchesPiTask(terminal, cwd, keys)) {
            const label = terminal.labels[moduleLabel];
            const moduleKey = isTerminalKey(label) ? label : undefined;
            const sessionKey = terminal.labels[sessionLabel];
            const rank = moduleKey ? identities(root, id, cwd, 'pi', moduleKey).indexOf(sessionKey) : -1;
            observe(scope, { kind: 'task', id }, coreId, terminal.address, piSession(sessionKey, rank >= 0 ? moduleKey : undefined), rank >= 0 ? rank : undefined);
          }
        } else {
          const child = subagentFromTerminal(terminal, cwd);
          if (child) observe(scope, { kind: 'task', id }, coreId, child.address, { kind: 'subagent', id: child.id }, undefined,
            { name: child.name, mcpChannel: piChannelFromLabels(terminal.labels) });
        }
      }
    }));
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

  function openPiSession(terminal: LiveTerminal, session: AgentSession): OpenSession {
    const token = terminal.labels[piNotifyLabel];
    return { address: terminal.address, piChannel: piChannelFromLabels(terminal.labels), supportsBrowser: terminal.labels[piBrowserLabel] === '1',
      notifyToken: isTerminalKey(token) ? token : undefined, session };
  }

  function openSession(terminal: AppSession, program: TerminalProgram, terminalKey?: string): OpenSession {
    return program === 'pi' ? openPiSession(terminal, piSession(terminal.labels[sessionLabel], terminalKey)) : { address: terminal.address };
  }

  async function open(peer: TerminalControl, root: string, context: TerminalContext, program: TerminalProgram, size: TerminalSize, colors: TerminalColors, terminalKey: string,
    launch?: { sessionFile: string } | { prompt: string; checkScope(): void }): Promise<OpenSession> {
    let sessionFile = launch && 'sessionFile' in launch ? launch.sessionFile : undefined;
    const cwd = context.kind === 'task' ? await taskDirectory(root, context.id) : await realpath(root);
    // Keep task session keys stable; workspace sessions have their own namespace.
    const contextKey = context.kind === 'task' ? context.id : { workspace: context.id };
    const keys = identities(root, contextKey, cwd, program, terminalKey);
    const [key] = keys;
    const labels: Record<string, string> = { [sessionLabel]: key };
    const taskKeys = program === 'pi' && context.kind === 'task' ? identities(root, context.id, cwd, program) : [];
    const [taskKey] = taskKeys;
    if (program === 'pi') {
      labels[moduleLabel] = terminalKey;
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
      return { ...openSession(existing, program, terminalKey), identityRank: keys.indexOf(existing.labels[sessionLabel]) };
    }
    const scope = observation?.root === root ? observation : undefined;
    const sleep = program === 'pi' && context.kind === 'task' ? scope?.sleep : undefined;
    if (sleep) {
      await sleep.ready;
      let saved = savedForModule(sleep, context.id, terminalKey);
      for (const candidate of keys) {
        const stored = await sleep.store.get(candidate);
        if (stored) { saved = stored; break; }
      }
      if (saved) {
        if (!keys.includes(saved.key) || saved.cwd !== cwd || saved.terminalKey !== terminalKey || saved.taskId !== context.id) {
          throw new Error('The sleeping Pi conversation belongs to a different task directory or terminal.');
        }
        await verifyPiSleepPoint(saved);
        sessionFile = saved.sessionFile;
      }
      if (observation !== scope) throw new Error('The active workspace changed.');
    }
    const plan = await prepareLaunch(program, taskKey, profileKey, extensions, workspaceSettingsPath(root), notifyEndpoint, inboxDirectory && {
      directory: inboxDirectory(root), taskId: context.kind === 'task' ? context.id : undefined,
      tabId: context.kind === 'workspace' ? context.id : undefined,
    });
    try {
      const startup = launch && 'prompt' in launch ? launch : undefined;
      startup?.checkScope();
      // A leading slash in the assignment must not become a Pi command.
      const args = sessionFile ? ['--session', sessionFile] : startup ? ['--', `Task assignment:\n\n${startup.prompt}`] : [];
      const address = await peer.launch({ argv: [...plan.argv, ...args], cwd, size, colors, labels: { ...labels, ...plan.labels }, name: sessionName(key), env: plan.env });
      return { address, notifyToken: plan.labels[piNotifyLabel], piChannel: plan.piChannel, supportsBrowser: plan.labels[piBrowserLabel] === '1', session: program === 'pi' ? piSession(key, terminalKey) : undefined, identityRank: 0 };
    } catch (error) {
      const live = await findLive(peer, cwd, key).catch(() => undefined);
      const concurrent = live && openSession(live, program, terminalKey);
      if (!concurrent || concurrent.piChannel !== plan.piChannel) await plan.discard();
      if (concurrent) return { ...concurrent, identityRank: 0 };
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
  async function openConversation(root: string, record: InboxConversation): Promise<AlertSource> {
    const scope = observation;
    if (!scope || scope.root !== root) throw new Error('The active workspace changed.');
    await restoreActivity(scope);
    const peer = await provider.connect();
    try {
      if (observation !== scope) throw new Error('The active workspace changed.');
      const terminals = await peer.list();
      const byAddress = new Map(terminals.map(terminal => [terminal.address, terminal]));
      const candidates = [...scope.screens.values()].flatMap(({ context, sessions }) => [...sessions].flatMap(([address, agent]) => {
        const terminal = byAddress.get(address);
        const channel = terminal && terminal.activity.state !== 'exited' && piChannelFromLabels(terminal.labels);
        return agent.coreId === peer.coreId && agent.session.kind === 'pi-session' && channel
          ? [{ channel, source: { context, address, coreId: peer.coreId, session: agent.session } }] : [];
      }));
      const live = (await Promise.all(candidates.map(async ({ channel, source }) =>
        await currentPiConversation(channel).catch(() => undefined) === record.sessionId ? source : undefined))).find(Boolean);
      if (observation !== scope) throw new Error('The active workspace changed.');
      if (live) return live;

      await scope.sleep?.ready;
      if (observation !== scope) throw new Error('The active workspace changed.');
      const saved = [...scope.sleep?.records.values() ?? []].find(entry => entry.sessionId === record.sessionId && entry.taskId === record.taskId);
      if (saved) {
        const context: TerminalContext = { kind: 'task', id: saved.taskId };
        const opened = await open(peer, root, context, 'pi', headlessSize, headlessColors, saved.terminalKey, { sessionFile: record.sessionFile });
        if (!opened.session) throw new Error('Could not resume the Pi conversation.');
        observe(scope, context, peer.coreId, opened.address, opened.session, opened.identityRank);
        return { context, address: opened.address, coreId: peer.coreId, session: opened.session };
      }
      const file = await openFile(record.sessionFile, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => undefined);
      if (!file) throw new Error('The original Pi conversation file is no longer available.');
      try {
        const buffer = Buffer.alloc(16 * 1024);
        const { bytesRead } = (await file.stat()).isFile() ? await file.read(buffer, 0, buffer.length, 0) : { bytesRead: 0 };
        const newline = buffer.subarray(0, bytesRead).indexOf(10);
        const header = newline > 0 ? JSON.parse(buffer.toString('utf8', 0, newline)) : null;
        if (header?.type !== 'session' || header.id !== record.sessionId) throw new Error('Mismatched conversation.');
      } catch { throw new Error('The original Pi conversation file could not be verified.'); }
      finally { await file.close(); }
      if (observation !== scope) throw new Error('The active workspace changed.');
      const context: TerminalContext = record.taskId ? { kind: 'task', id: record.taskId } : { kind: 'workspace', id: record.tabId ?? randomUUID() };
      const opened = await open(peer, root, context, 'pi', headlessSize, headlessColors, randomUUID(), { sessionFile: record.sessionFile });
      if (!opened.session) throw new Error('Could not resume the Pi conversation.');
      observe(scope, context, peer.coreId, opened.address, opened.session, opened.identityRank);
      return { context, address: opened.address, coreId: peer.coreId, session: opened.session };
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

  function interactiveView(id: string) {
    const active = view(id);
    if (active.readOnly) throw new Error('This terminal preview is read-only.');
    return active;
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
    setViewVisibility(id: string, visible: boolean) {
      const attached = views.get(id);
      if (attached) attached.visible = visible;
    },
    isPiAttended(root: string, token: string) {
      return [...views.values()].some(view => view.root === root && view.visible
        && view.session?.kind === 'pi-session' && view.notifyToken === token);
    },
    openConversation(root: string, record: InboxConversation) {
      const key = JSON.stringify([root, record.sessionId]);
      const existing = conversationOpens.get(key);
      if (existing) return existing;
      const pending = (record.taskId ? withContext(root, { kind: 'task', id: record.taskId }, () => openConversation(root, record), true)
        : openConversation(root, record)).finally(() => conversationOpens.delete(key));
      conversationOpens.set(key, pending);
      return pending;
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
    startTaskPi(root: string, taskId: string, prompt: string, signal: AbortSignal) {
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
          const opened = await open(peer, root, context, 'pi', headlessSize, headlessColors, terminalKey, { prompt, checkScope });
          if (scope && opened.session) observe(scope, context, peer.coreId, opened.address, opened.session, opened.identityRank);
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
      const sleeping = discovered ? [...sleep?.records.values() ?? []].filter(record => {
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
            opened = openPiSession(live, source.session);
          } else if (target.kind === 'subagent') {
            const child = (await findSubagents(peer, root, context.id)).find(({ id }) => id === target.id);
            if (!child) throw new Error('This subagent terminal is no longer running.');
            opened = openPiSession(child.terminal, { kind: 'subagent', id: child.id });
          } else if (target.kind === 'pi-session') {
            const cwd = await taskDirectory(root, context.id);
            const lead = await findFirstLive(peer, cwd, [target.key], identities(root, context.id, cwd, 'pi'));
            if (lead) opened = openSession(lead, 'pi');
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
          if (scope && session) observe(scope, context, peer.coreId, address, session, opened.identityRank);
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
    livePiReference(root: string, id: string) {
      const active = views.get(id);
      if (active?.root === root && active.session) return { address: active.address, coreId: active.coreId };
    },
    browserChannelForAttachment(scope: BrowserContext, id: string) {
      const active = views.get(id);
      if (active?.supportsBrowser && active.piChannel && !active.readOnly && active.root === scope.root
        && active.context.id === (active.context.kind === 'task' ? scope.taskId : scope.workspaceTabId)) {
        return { path: active.piChannel, coreId: active.coreId, address: active.address };
      }
    },
    watchBrowserTerminalEnd({ coreId, address }: { coreId: string; address: string }, ended: () => void) {
      // Independent of workspace activity observation, which stops when the
      // workspace changes. A disconnected/unreachable core is not an exit.
      return provider.watchAgent(coreId, address, (activity, _live, available) => {
        if (available !== false && activity.state === 'exited') ended();
      }, () => {});
    },
    piChannelForAttachment(id: string): string {
      const { piChannel } = view(id);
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
      const { coreId, address, root, context, session } = interactiveView(id);
      await withContext(root, context, async () => {
        const control = await provider.connect();
        try {
          if (coreId !== control.coreId) throw new Error('The terminal provider changed.');
          await control.end(address);
          const sleep = observation?.root === root ? observation.sleep : undefined;
          if (sleep && session?.kind === 'pi-session') {
            await sleep.ready;
            for (const record of sleep.records.values()) {
              if (record.key === session.key || (record.taskId === context.id && record.terminalKey === session.terminalKey)) {
                await removeSleepRecord(sleep, record.key, root).catch(() => {});
              }
            }
          }
        } finally { control.close(); }
      });
    },
  };
}
