import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createServer } from './server';
import type { LiveTerminal, TerminalProvider } from './terminal/provider';

const keyFor = (...values: string[]) => createHash('sha256').update(JSON.stringify(values)).digest('hex');
const terminalKey = '65df98df-cf37-48ae-8d0e-d580f2e1ceb4';

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

test('only the active workspace observes sessions, without ending them during a switch', { timeout: 5000 }, async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'ws-lifecycle-')));
  const profile = 'fixture';
  const [a, b] = ['a', 'b'].map((name) => join(directory, name));
  const task = { id: 'task', title: 'Task', tags: [], archived: false, error: null };
  const taskPath = (root: string) => join(root, 'tasks', task.id);
  const session = (root: string, address: string): LiveTerminal => {
    const identity = [profile, root, task.id, taskPath(root), 'pi'];
    const key = keyFor(...identity, terminalKey);
    return { address, name: `ws-${key.slice(0, 29)}`, cwd: taskPath(root), activity: { state: 'idle', question: false },
      labels: { 'workspace-app-session': key, 'workspace-app-pi-task': keyFor(...identity), 'workspace-app-terminal-key': terminalKey } };
  };
  const catalogStarted = gate();
  const releaseCatalog = gate();
  const watchedB = gate();
  const watchedA = gate();
  const stops: string[] = [];
  let connections = 0;
  let holdFirstRestore = false;
  const provider: TerminalProvider = {
    async connect() {
      connections++;
      return {
        coreId: 'fixture', async list(labels) {
          return [session(a, 'ta'), session(b, 'tb')].filter(({ labels: actual }) => Object.entries(labels ?? {}).every(([key, value]) => actual[key] === value));
        },
        async launch() { assert.fail('Existing sessions must not be relaunched'); },
        async end() { assert.fail('Switching or detaching must not end live terminals'); },
        async setLabels() { assert.fail('Existing keys and labels must be preserved'); },
        async attach(address) {
          return { next: async () => ({ closed: 'fixture' }), write() {}, resize() {}, updateColors() {}, close: () => stops.push(`view:${address}`) };
        },
        close() {},
      };
    },
    watchAgent(_core, address, update, pid) {
      update({ state: 'idle', question: false }, false);
      pid(address === 'ta' ? 42 : 43);
      (address === 'ta' ? watchedA : watchedB).resolve();
      return () => stops.push(address);
    },
    watchList() { return () => stops.push('subagents'); },
  };
  const server = createServer({
    async listTasks(root) {
      if (root === a && holdFirstRestore) {
        holdFirstRestore = false;
        catalogStarted.resolve();
        await releaseCatalog.promise;
      }
      return { root, tasks: [{ ...task, directory: taskPath(root) }] };
    },
    async readTask(root) { return { ...task, directory: taskPath(root), markdown: '' }; },
    async updateTags() { return []; },
  }, { profile, terminalProvider: provider, piExtensions: { directory: profile, extensions: [{ file: 'fixture.ts', feature: 'delegation' }] } });
  try {
    await Promise.all([a, b].map((root) => mkdir(taskPath(root), { recursive: true })));
    assert.deepEqual(await server.listTasks(a), { root: a, tasks: [{ ...task, workspacePath: join('tasks', task.id) }] });
    assert.equal(connections, 0);
    holdFirstRestore = true;
    server.activateWorkspace(a);
    await catalogStarted.promise;
    server.activateWorkspace(b);
    await watchedB.promise;
    releaseCatalog.resolve();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(server.getAgentActivity(a), []);
    assert.deepEqual(server.getAgentProcesses(b), [
      { pid: 43, address: 'tb', context: { kind: 'task', id: task.id }, state: 'idle', attached: false },
    ]);
    assert.deepEqual(stops, ['subagents']);

    server.activateWorkspace(a);
    assert.deepEqual(server.getAgentActivity(b), []);
    await watchedA.promise;
    const id = await server.terminal.attach({ root: a, context: { kind: 'task', id: task.id }, target: { kind: 'terminal', key: terminalKey, program: 'pi' }, size: { cols: 80, rows: 24 }, colors: { foreground: '#0a0a0a', background: '#ffffff', cursor: '#0a0a0a' } });
    assert.deepEqual(server.getAgentProcesses(a), [
      { pid: 42, address: 'ta', context: { kind: 'task', id: task.id }, state: 'idle', attached: true },
    ]);
    server.terminal.detach(id);
    assert.equal(server.getAgentProcesses(a)[0]?.attached, false);
    server.deactivateWorkspace();
    assert.deepEqual(server.getAgentProcesses(a), []);
    assert.deepEqual(stops, ['subagents', 'subagents', 'tb', 'view:ta', 'subagents', 'ta']);
  } finally {
    releaseCatalog.resolve();
    server.terminal.detachAll();
    server.deactivateWorkspace();
    await rm(directory, { recursive: true, force: true });
  }
});
