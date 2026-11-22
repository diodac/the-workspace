import { createHash, randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import type { AgentActivity, TaskAgentActivity, TerminalProgram, TerminalSize } from '../../shared/desktop-api';
import type { WorkspaceInventory, WorkspaceReader } from '../workspace-cli';
import { trackCompletedTurn, watchAgent } from './activity';
import { prepareLaunch } from './agent';
import { HerdrConnection } from './herdr';
import { TerminalStream } from './stream';

const sessionLabel = 'workspace-app-session';

type LiveSession = { address: string; cwd: string; name: string; labels: Record<string, unknown> };

function isAppSession(value: unknown): value is LiveSession {
  if (!value || typeof value !== 'object') return false;
  const { address, cwd, name, state, labels } = value as Partial<LiveSession> & { state?: unknown };
  return state === 'live' && typeof address === 'string' && /^t\w+$/.test(address)
    && typeof cwd === 'string' && typeof name === 'string' && typeof labels?.[sessionLabel] === 'string';
}

function insideTasks(tasksDir: string, cwd: string): boolean {
  const subpath = relative(tasksDir, cwd);
  return Boolean(subpath) && !isAbsolute(subpath) && subpath !== '..' && !subpath.startsWith(`..${sep}`);
}

export function createTerminalSessions(workspace: WorkspaceReader, profile: string, questionExtension: string | undefined, onActivity: (root: string) => void, onCompletedTurn: (root: string, taskId: string) => void) {
  type ObservedAgent = { coreId: string; address: string; pid?: number; activity: AgentActivity; stop: () => void };
  const agents = new Map<string, Map<string, ObservedAgent>>();
  let stopped = false;

  function observe(root: string, taskId: string, coreId: string, address: string) {
    if (stopped) return;
    let tasks = agents.get(root);
    if (!tasks) agents.set(root, tasks = new Map());
    const previous = tasks.get(taskId);
    if (previous?.coreId === coreId && previous.address === address) return;
    previous?.stop();
    const entry: ObservedAgent = { coreId, address, activity: { state: 'unknown', question: false }, stop: () => {} };
    tasks.set(taskId, entry);
    const completedTurn = trackCompletedTurn();
    entry.stop = watchAgent(coreId, address, (activity, live) => {
      if (completedTurn(activity, live)) onCompletedTurn(root, taskId);
      if (entry.activity.state === activity.state && entry.activity.question === activity.question) return;
      entry.activity = activity;
      onActivity(root);
    }, (pid) => { entry.pid = pid; });
    onActivity(root);
  }
  const opening = new Map<string, Promise<string>>();
  const views = new Map<string, { stream: TerminalStream; peer: HerdrConnection; address: string }>();

  function identity(root: string, taskId: string, cwd: string, program: TerminalProgram) {
    // Keep the recovery key in herdr, alongside the process it identifies. A unique live name
    // also prevents two desktop processes sharing a profile from launching duplicate sessions.
    const key = createHash('sha256').update(JSON.stringify([profile, root, taskId, cwd, program])).digest('hex');
    return { key, name: `ws-${key.slice(0, 29)}` };
  }

  async function listAppSessions(peer: HerdrConnection, labels: Record<string, string> = {}): Promise<LiveSession[]> {
    const { terminals } = await peer.call('terminal.list', { labels });
    if (!Array.isArray(terminals)) throw new Error('herdr-core did not return a terminal list.');
    return terminals.filter(isAppSession);
  }

  async function restoreActivity({ root, tasks }: WorkspaceInventory): Promise<void> {
    const candidates = tasks.flatMap(({ id, archived, error, directory }) => !archived && !error && directory ? [{ id, directory }] : []);
    if (stopped || candidates.length === 0) return;
    const before = new Map(agents.get(root));
    const peer = await HerdrConnection.connect();
    try {
      const sessions = await listAppSessions(peer);
      if (!sessions.length || stopped) return;
      const byKey = new Map(sessions.map((session) => [session.labels[sessionLabel], session]));
      const tasksDir = await realpath(join(root, 'tasks'));
      await Promise.all(candidates.map(async ({ id, directory }) => {
        const cwd = await realpath(directory).catch(() => undefined);
        // A terminal opened while this inventory was loading takes precedence.
        if (!cwd || !insideTasks(tasksDir, cwd) || agents.get(root)?.get(id) !== before.get(id)) return;
        const { key, name } = identity(root, id, cwd, 'pi');
        const session = byKey.get(key);
        if (session?.cwd === cwd && session.name === name) observe(root, id, peer.coreId, session.address);
      }));
    } finally {
      peer.close();
    }
  }

  async function open(peer: HerdrConnection, root: string, taskId: string, program: TerminalProgram, size: TerminalSize): Promise<string> {
    const task = await workspace.readTask(root, taskId);
    if (task.error || task.archived) throw new Error('This task cannot start a terminal.');
    const tasksDir = await realpath(join(root, 'tasks'));
    const cwd = await realpath(task.directory);
    if (!insideTasks(tasksDir, cwd)) throw new Error('Task directory is outside this workspace.');
    const { key, name } = identity(root, taskId, cwd, program);
    const labels = { [sessionLabel]: key };

    async function findLive(): Promise<string | undefined> {
      const sessions = await listAppSessions(peer, labels);
      return sessions.find((session) => session.name === name && session.cwd === cwd && session.labels[sessionLabel] === key)?.address;
    }

    const existing = await findLive();
    if (existing) return existing;
    const argv = await prepareLaunch(program, questionExtension);
    try {
      const result = await peer.call('terminal.run', { argv, cwd, size, labels, name, no_parent: true, no_notify: true });
      if (typeof result.address !== 'string') throw new Error('herdr-core did not return a terminal ID.');
      return result.address;
    } catch (error) {
      const concurrent = await findLive().catch(() => undefined);
      if (concurrent) return concurrent;
      throw error;
    }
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
    getAgentPids(root: string): number[] {
      return [...new Set([...(agents.get(root)?.values() ?? [])].flatMap(({ pid }) => pid ?? []))];
    },
    restoreActivity,
    getActivity(root: string): TaskAgentActivity[] {
      return [...agents.get(root) ?? []].map(([taskId, { activity }]) => ({ taskId, activity }));
    },
    stopObservers(): void {
      stopped = true;
      for (const tasks of agents.values()) for (const agent of tasks.values()) agent.stop();
    },
    async attach(root: string, taskId: string, program: TerminalProgram, size: TerminalSize): Promise<string> {
      const peer = await HerdrConnection.connect();
      try {
        const key = JSON.stringify([peer.coreId, root, taskId, program]);
        let session = opening.get(key);
        if (!session) {
          session = open(peer, root, taskId, program, size).finally(() => opening.delete(key));
          opening.set(key, session);
        }
        const address = await session;
        const stream = await TerminalStream.attach(peer, address, size);
        if (program === 'pi') observe(root, taskId, peer.coreId, address);
        const id = randomUUID();
        views.set(id, { stream, peer, address });
        return id;
      } catch (error) {
        peer.close();
        throw error;
      }
    },
    read: (id: string) => view(id).stream.next(),
    write: (id: string, text: string) => view(id).stream.write(text),
    resize: (id: string, size: TerminalSize) => view(id).stream.resize(size),
    detach,
    detachAll: () => { for (const id of views.keys()) detach(id); },
    async end(id: string) {
      const { peer, address } = view(id);
      const control = await HerdrConnection.connect();
      try {
        if (peer.coreId !== control.coreId) throw new Error('The terminal provider changed.');
        await control.call('terminal.kill', { terminal: address });
      } finally {
        control.close();
      }
    },
  };
}
