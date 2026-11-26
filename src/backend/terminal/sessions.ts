import { createHash, randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { isPiSessionKey, isTerminalKey } from '../../shared/desktop-api';
import type { AgentActivity, AgentSession, PiTarget, SessionActivity, Subagent, TerminalColors, TerminalContext, TerminalProgram, TerminalSize, TerminalTarget } from '../../shared/desktop-api';
import type { WorkspaceReader } from '../workspace-cli';
import type { PiProcess } from '../../shared/runtime-status';
import type { AlertSource } from '../../shared/pi-alerts';
import { trackCompletedTurn } from './completed-turn';
import { prepareLaunch } from './agent';
import { hasPiFeature, piBrowserLabel, piChannelFromLabels, piNotifyLabel, type PiLaunchProfile } from './pi-launch';
import type { LiveTerminal, SessionStream, TerminalControl, TerminalProvider } from './provider';

const sessionLabel = 'workspace-app-session';
const piTaskLabel = 'workspace-app-pi-task';
const generalTabLabel = 'workspace-app-general-tab';
const moduleLabel = 'workspace-app-terminal-key';
const sessionName = (key: string) => `ws-${key.slice(0, 29)}`;

type OpenSession = { address: string; piChannel?: string; supportsBrowser?: boolean; session?: AgentSession; identityRank?: number };

type AppSession = LiveTerminal & { name: string; labels: Record<string, unknown> & { [sessionLabel]: string } };

function isAppSession(value: LiveTerminal): value is AppSession {
  return typeof value.name === 'string' && typeof value.labels[sessionLabel] === 'string';
}

function insideTasks(tasksDir: string, cwd: string): boolean {
  const subpath = relative(tasksDir, cwd);
  return Boolean(subpath) && !isAbsolute(subpath) && subpath !== '..' && !subpath.startsWith(`..${sep}`);
}

export function createTerminalSessions(provider: TerminalProvider, workspace: WorkspaceReader, profile: string, extensions: PiLaunchProfile | undefined, onActivity: (root: string) => void, onCompletedTurn: (root: string, taskId: string, subagentName?: string) => void, onSubagentsChanged: (root: string) => void, savedProfileId?: string, notifyEndpoint?: string) {
  const supportsDelegation = hasPiFeature(extensions, 'delegation');
  type ObservedSubagent = { name: string; mcpChannel?: string };
  type ObservedAgent = { coreId: string; session: AgentSession; identityRank?: number; subagent?: ObservedSubagent; pid?: number; activity: AgentActivity; available: boolean; stop: () => void };
  type ObservedScreen = { context: TerminalContext; sessions: Map<string, ObservedAgent> };
  type Observation = { root: string; screens: Map<string, ObservedScreen>; stopSubagents?: () => void };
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
    const entry: ObservedAgent = { coreId, session, identityRank, subagent, activity: { state: 'unknown', question: false }, available: false, stop: () => {} };
    sessions.set(address, entry);
    const completedTurn = trackCompletedTurn();
    entry.stop = provider.watchAgent(coreId, address, (activity, live, available = true) => {
      if (observation !== scope) return;
      if (context.kind === 'task' && completedTurn(activity, live)) onCompletedTurn(root, context.id, entry.subagent?.name);
      if (entry.available === available && entry.activity.state === activity.state && entry.activity.question === activity.question
        && entry.activity.completionId === activity.completionId && entry.activity.questionId === activity.questionId) return;
      entry.available = available;
      entry.activity = activity;
      onActivity(root);
    }, (pid) => { entry.pid = pid; });
    onActivity(root);
  }
  const opening = new Map<string, Promise<OpenSession>>();
  const views = new Map<string, OpenSession & { stream: SessionStream; coreId: string; root: string; context: TerminalContext }>();
  // Prefer the original profile identity; also reconnect sessions started under the current path.
  const profiles = [...new Set([savedProfileId ?? profile, profile])].map(id => ({ id, key: createHash('sha256').update(id).digest('hex') }));
  const profileKey = profiles[0].key;
  const subagentProfile = (key: string) => ({ 'workspace-app-subagent-profile': key });
  function stopObserving() {
    const previous = observation;
    observation = undefined;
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
      try { await restoreActivity(scope); } catch { /* Activity is optional. */ }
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
    void refresh();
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
    return { address: terminal.address, piChannel: piChannelFromLabels(terminal.labels), supportsBrowser: terminal.labels[piBrowserLabel] === '1', session };
  }

  function openSession(terminal: AppSession, program: TerminalProgram, terminalKey?: string): OpenSession {
    return program === 'pi' ? openPiSession(terminal, piSession(terminal.labels[sessionLabel], terminalKey)) : { address: terminal.address };
  }

  async function open(peer: TerminalControl, root: string, context: TerminalContext, program: TerminalProgram, size: TerminalSize, colors: TerminalColors, terminalKey: string): Promise<OpenSession> {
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
      // Only backfill primary labels; alternate identities already have their own labels.
      if (program === 'pi' && existing.labels[sessionLabel] === key && (existing.labels[moduleLabel] !== terminalKey
        || (context.kind === 'workspace' && existing.labels[generalTabLabel] !== context.id))) {
        await peer.setLabels(existing.address, labels).then(() => { if (taskKey) onSubagentsChanged(root); }, () => {});
      }
      return { ...openSession(existing, program, terminalKey), identityRank: keys.indexOf(existing.labels[sessionLabel]) };
    }
    const plan = await prepareLaunch(program, taskKey, profileKey, extensions, notifyEndpoint);
    try {
      const address = await peer.launch({ argv: plan.argv, cwd, size, colors, labels: { ...labels, ...plan.labels }, name: sessionName(key), env: plan.env });
      return { address, piChannel: plan.piChannel, supportsBrowser: plan.labels[piBrowserLabel] === '1', session: program === 'pi' ? piSession(key, terminalKey) : undefined, identityRank: 0 };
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
      && terminal.activity.state !== 'exited' && Object.entries(labels).every(([key, value]) => terminal.labels[key] === value));
  }

  function view(id: string) {
    const active = views.get(id);
    if (!active) throw new Error('Terminal view is no longer attached.');
    return active;
  }

  function detach(id: string) {
    const active = views.get(id);
    views.delete(id);
    active?.stream.close();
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
      const identify = (): AlertSource | undefined => {
        if (observation !== scope) return;
        for (const { context, sessions } of scope.screens.values()) {
          const source = sessions.get(address);
          if (source?.coreId === coreId) return { context, session: source.session, coreId, address };
        }
      };
      const known = identify();
      if (known) return known;
      await restoreActivity(scope);
      return identify();
    },
    async isAlertSourceLive(source: AlertSource) {
      const peer = await provider.connect();
      try { return !!await findAlertTerminal(peer, source); }
      finally { peer.close(); }
    },
    getActivity(root: string): SessionActivity[] {
      if (observation?.root !== root) return [];
      return [...observation.screens.values()].flatMap(({ context, sessions }) => {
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
          return !key || !preferred.has(key) || preferred.get(key) === agent ? [{ context, address, session: agent.session, activity: agent.activity }] : [];
        });
      });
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
    async listSubagents(root: string, taskId: string): Promise<Subagent[]> {
      const peer = await provider.connect();
      try { return (await findSubagents(peer, root, taskId)).map(({ terminal: _terminal, ...child }) => child); }
      finally { peer.close(); }
    },
    async attach(root: string, context: TerminalContext, target: TerminalTarget, size: TerminalSize, colors: TerminalColors, source?: AlertSource): Promise<string> {
      if (context.kind === 'workspace' && target.kind !== 'terminal' && target.kind !== 'alert-source' && target.kind !== 'inbox-source') throw new Error('This terminal requires a task context.');
      const scope = observation?.root === root ? observation : undefined;
      const peer = await provider.connect();
      try {
        let opened: OpenSession;
        if (target.kind === 'alert-source' || target.kind === 'inbox-source') {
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
          if (!lead) throw new Error('The parent Pi terminal is no longer running.');
          opened = openSession(lead, 'pi');
        } else {
          const { program, key: terminalKey } = target;
          const key = JSON.stringify([peer.coreId, root, context.kind, context.id, program, terminalKey]);
          let session = opening.get(key);
          if (!session) {
            session = open(peer, root, context, program, size, colors, terminalKey).finally(() => opening.delete(key));
            opening.set(key, session);
          }
          opened = await session;
        }
        const { address, session } = opened;
        const stream = await peer.attach(address, size, colors);
        if (scope && session) observe(scope, context, peer.coreId, address, session, opened.identityRank);
        const id = randomUUID();
        views.set(id, { stream, coreId: peer.coreId, root, context, ...opened });
        return id;
      } catch (error) {
        peer.close();
        throw error;
      }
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
    browserChannelForAttachment(root: string, taskId: string, id: string) {
      const active = views.get(id);
      if (active?.supportsBrowser && active.root === root && active.context.kind === 'task' && active.context.id === taskId) return active.piChannel;
    },
    piChannelForAttachment(id: string): string {
      const { piChannel } = view(id);
      if (!piChannel) throw new Error('The Pi preview extension is unavailable in this terminal.');
      return piChannel;
    },
    read: (id: string) => view(id).stream.next(),
    write: (id: string, text: string) => view(id).stream.write(text),
    resize: (id: string, size: TerminalSize) => view(id).stream.resize(size),
    updateColors: (id: string, colors: TerminalColors) => view(id).stream.updateColors(colors),
    detach,
    detachAll: () => { for (const id of views.keys()) detach(id); },
    async end(id: string) {
      const { coreId, address } = view(id);
      const control = await provider.connect();
      try {
        if (coreId !== control.coreId) throw new Error('The terminal provider changed.');
        await control.end(address);
      } finally {
        control.close();
      }
    },
  };
}
