import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import type { AgentActivity } from '../shared/desktop-api';
import { preparePiRestart, preparePiSleep, requestPiRestart, requestPiSleep } from './terminal/pi-channel';
import { preparePiIntegration } from './terminal/pi-launch';
import installResponsePreview from './terminal/pi-response-preview';
import { createPiSleepStore, verifyPiSleepPoint } from './terminal/pi-sleep-store';
import { createTerminalSessions } from './terminal/sessions';
import type { LiveTerminal, TerminalLaunch, TerminalProvider } from './terminal/provider';

const terminalKey = '65df98df-cf37-48ae-8d0e-d580f2e1ceb4';
const task = { id: 'sample', title: 'Sample task', tags: [], archived: false, error: null };
const context = { kind: 'task', id: task.id } as const;
const target = { kind: 'terminal', program: 'pi', key: terminalKey } as const;
const size = { cols: 80, rows: 24 };
const colors = { foreground: '#ffffff', background: '#000000', cursor: '#ffffff' };
const done = { state: 'done', question: false } as const;
const entries = [
  { id: 'ask', type: 'message', parentId: null, message: { role: 'user', content: 'Keep this exact conversation' } },
  { id: 'answer', type: 'message', parentId: 'ask', message: { role: 'assistant', content: 'Answer from this terminal' } },
];

async function until(check: () => boolean | Promise<boolean>, message: string) {
  const end = Date.now() + 3000;
  while (!await check()) {
    assert.ok(Date.now() < end, message);
    await delay(10);
  }
}

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp('/tmp/ws-sleep-test-'));
  const cwd = join(root, 'tasks', task.id);
  await mkdir(cwd, { recursive: true });
  const sessionFile = join(root, 'original.jsonl');
  const sessionId = 'original-conversation';
  const history = [{ type: 'session', id: sessionId, cwd }, ...entries].map(item => JSON.stringify(item)).join('\n') + '\n';
  await writeFile(sessionFile, history);
  const adjustments = {
    WORKSPACE_INBOX_RESPONSES: '', WORKSPACE_DELEGATION_ID: '', WORKSPACE_DELEGATION_PROFILE: '',
    WORKSPACE_PI_BIN: process.execPath, WORKSPACE_PI_PREVIEW_SOCKET: '',
  };
  const before = Object.fromEntries(Object.keys(adjustments).map(key => [key, process.env[key]]));
  Object.assign(process.env, adjustments);
  const isTTY = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
  Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
  const cleanup: (() => void | Promise<void>)[] = [];
  t.after(async () => {
    for (const stop of cleanup.reverse()) await stop();
    if (isTTY) Object.defineProperty(process.stdout, 'isTTY', isTTY);
    else Reflect.deleteProperty(process.stdout, 'isTTY');
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  });

  async function startPi(socket: string, shutdown: () => void, launchCwd = cwd) {
    const listeners = new Map<string, (...args: unknown[]) => unknown>();
    const state = { draft: '', idle: true, pending: false, leafId: 'answer', customEditor: false, delegationIdle: true, reserve: async () => false, cancelled: 0 };
    let onInput: (() => void) | undefined;
    process.env.WORKSPACE_PI_PREVIEW_SOCKET = socket;
    installResponsePreview({ on: (name, handler) => { listeners.set(name, handler as (...args: unknown[]) => unknown); },
      events: { on() {}, emit(name, request) {
        if (name === 'workspace:can-sleep:v1') Object.assign(request, { allowed: state.delegationIdle });
        if (name === 'workspace:reserve-sleep:v1') Object.assign(request, { result: state.reserve(), cancel: () => state.cancelled++ });
      } },
      registerMarkdownTransformer() {}, registerEntryRenderer() {} });
    const ctx = {
      hasUI: true, cwd: launchCwd, shutdown, isIdle: () => state.idle, hasPendingMessages: () => state.pending,
      sessionManager: { getSessionId: () => sessionId, getSessionFile: () => sessionFile, getBranch: () => entries, getEntries: () => entries,
        getLeafId: () => state.leafId },
      ui: { getEditorText: () => state.draft, getEditorComponent: () => state.customEditor || undefined,
        onTerminalInput: (handler: () => void) => { onInput = handler; return () => { onInput = undefined; }; } },
    };
    const emit = async (name: string, event = {}) => await listeners.get(name)?.(event, ctx);
    await emit('session_start');
    cleanup.push(async () => { await emit('session_shutdown', { reason: 'quit' }); });
    return { state, emit, type: () => onInput?.() };
  }
  return { root, cwd, sessionFile, sessionId, history, startPi, cleanup };
}

test('Pi only accepts an exact, still-safe sleep point and uses graceful shutdown', { timeout: 5000 }, async t => {
  const f = await fixture(t);
  let exits = 0;
  const socket = join(f.root, 'pi.sock');
  const { state, emit, type } = await f.startPi(socket, () => { exits++; });
  const point = await preparePiSleep(socket);
  assert.ok(point);
  assert.equal(point.sessionId, f.sessionId);
  assert.equal(point.title, 'Keep this exact conversation');
  await verifyPiSleepPoint(point);
  await assert.rejects(verifyPiSleepPoint({ ...point, leafId: 'ask' }), /last saved position/);
  await assert.rejects(verifyPiSleepPoint({ ...point, sessionId: 'another-conversation' }), /could not be verified/);

  state.draft = 'unsent';
  assert.equal(await requestPiSleep(socket, point), false, 'A draft created after preparation must veto shutdown');
  state.draft = '';
  state.pending = true;
  assert.equal(await preparePiSleep(socket), undefined);
  state.pending = false;
  state.idle = false;
  assert.equal(await preparePiSleep(socket), undefined);
  state.idle = true;
  state.leafId = 'ask';
  assert.equal(await preparePiSleep(socket), undefined, 'A different /tree position would not survive resume');
  state.leafId = 'answer';
  state.customEditor = true;
  assert.equal(await preparePiSleep(socket), undefined);
  state.customEditor = false;
  await emit('ui_prompt_start');
  assert.equal(await preparePiSleep(socket), undefined);
  await emit('ui_prompt_end');
  process.env.WORKSPACE_DELEGATION_PROFILE = 'fixture';
  state.delegationIdle = false;
  assert.equal(await preparePiSleep(socket), undefined);
  state.delegationIdle = true;
  type();
  assert.equal(await preparePiSleep(socket), undefined, 'Unclassified input after the last completed turn may have opened a TUI view');
  assert.deepEqual(await preparePiRestart(socket), point, 'Explicit restart is not blocked by terminal input alone');
  state.draft = 'unsent';
  await assert.rejects(preparePiRestart(socket), /unsent draft/);
  assert.deepEqual(await requestPiRestart(socket, point), { accepted: false, reason: 'There is an unsent draft in Pi. Send it or save it and clear the editor before restarting.' });
  assert.equal(exits, 0);
  state.draft = '';
  await emit('agent_start');
  await emit('agent_settled');
  assert.equal(await requestPiSleep(socket, { ...point, sessionId: 'another-conversation' }), false);
  assert.equal(exits, 0);
  assert.equal(await requestPiSleep(socket, point), true);
  assert.equal(exits, 1);
  assert.equal(await requestPiSleep(socket, point), false);
});

async function terminalFixture(t: TestContext, idleMs = 25) {
  const f = await fixture(t);
  const launches: TerminalLaunch[] = [];
  const terminals = new Map<string, LiveTerminal>();
  const pi = new Map<string, Awaited<ReturnType<typeof f.startPi>>>();
  const listeners = new Map<string, (activity: AgentActivity, live: boolean) => void>();
  const profile = join(f.root, 'profile');
  const sleepStore = createPiSleepStore(profile, f.root);
  function activity(address: string, next: AgentActivity) {
    const terminal = terminals.get(address);
    if (terminal) terminal.activity = next;
    listeners.get(address)?.(next, true);
  }
  const provider: TerminalProvider = {
    async connect() {
      return {
        coreId: 'fixture', async list(labels = {}) {
          return [...terminals.values()].filter(terminal => Object.entries(labels).every(([key, value]) => terminal.labels[key] === value));
        },
        async launch(request) {
          launches.push(request);
          const address = `t${launches.length}`;
          const socket = request.env.WORKSPACE_PI_PREVIEW_SOCKET;
          f.cleanup.push(() => rm(dirname(socket), { recursive: true, force: true }));
          pi.set(address, await f.startPi(socket, () => {
            terminals.delete(address);
            activity(address, { state: 'exited', question: false });
          }, request.cwd));
          terminals.set(address, { address, cwd: request.cwd, name: request.name, labels: request.labels, activity: done });
          return address;
        },
        async attach() { return { next: async () => ({ closed: 'fixture' }), write() {}, resize() {}, updateColors() {}, close() {} }; },
        async end() { assert.fail('Pi must exit gracefully, not be killed through Herdr'); },
        async setLabels() {}, close() {},
      };
    },
    watchAgent(_coreId, address, publish, pid) {
      listeners.set(address, publish);
      publish(terminals.get(address)!.activity, false);
      pid(address === 't1' ? 41 : 42);
      return () => { listeners.delete(address); };
    },
    watchList() { return () => {}; },
  };
  const workspace = { listTasks: async (root: string) => ({ root, tasks: [{ ...task, directory: f.cwd }] }),
    readTask: async () => ({ ...task, directory: f.cwd, markdown: '' }) };
  function start() {
    const sessions = createTerminalSessions(provider, workspace, 'fixture', { directory: profile, extensions: [{ file: 'preview.ts', feature: 'preview' }, { file: 'delegate.ts', feature: 'delegation' }] },
      () => {}, () => {}, () => {}, undefined, undefined, undefined, { profile, idleMs, sweepMs: 10 });
    sessions.startObserving(f.root);
    f.cleanup.push(() => { sessions.detachAll(); sessions.stopObserving(); });
    return sessions;
  }
  return { ...f, start, activity, launches, terminals, pi, sleepStore };
}

test('a detached subagent needs a parent reservation and a still-safe editor before exiting', { timeout: 5000 }, async t => {
  const f = await terminalFixture(t);
  const first = f.start();
  await first.attach(f.root, context, target, size, colors);
  first.detachAll();
  first.stopObserving();
  const plan = await preparePiIntegration({ directory: f.root, extensions: [{ file: 'preview.ts', feature: 'preview' }] }, { role: 'subagent', task: true });
  f.cleanup.push(plan.discard);
  process.env.WORKSPACE_DELEGATION_ID = terminalKey;
  const { state } = await f.startPi(plan.piChannel!, () => {
    f.terminals.delete('t2');
    f.activity('t2', { state: 'exited', question: false });
  });
  const env = f.launches[0].env;
  f.terminals.set('t2', { address: 't2', parent: 't1', cwd: f.cwd, activity: done, labels: { ...plan.labels,
    'workspace-app-subagent-task': env.WORKSPACE_DELEGATION_TASK, 'workspace-app-subagent-profile': env.WORKSPACE_DELEGATION_PROFILE,
    'workspace-app-subagent-name': 'Worker', 'workspace-app-subagent-parent': 't1', 'workspace-app-delegation': terminalKey } });
  f.activity('t1', { state: 'working', question: false });
  f.start();
  await until(() => state.cancelled > 0, 'Parent veto should leave the child alive');
  state.reserve = async () => { state.draft = 'typing'; return true; };
  await until(() => !!state.draft, 'Expected another attempt');
  assert.ok(f.terminals.has('t2'));
  state.reserve = async () => true;
  state.draft = '';
  await until(() => !f.terminals.has('t2'), 'Expected graceful subagent shutdown');
  assert.deepEqual(await f.sleepStore.list(), []);
  assert.ok(f.terminals.has('t1'));
});

test('only detached task leads sleep; the original terminal key resumes the verified file after restart', { timeout: 10_000 }, async t => {
  const f = await terminalFixture(t);
  const { start, activity, launches, terminals, sleepStore } = f;
  const running = start();
  const id = await running.attach(f.root, context, target, size, colors);
  await until(() => running.getAgentProcesses(f.root)[0]?.attached === true, 'The process should be attached');
  running.setViewVisibility(id, false, 'Background review');
  assert.deepEqual(running.openAgents(f.root).map(agent => agent.title), ['Background review']);
  assert.deepEqual(running.openAgents('other-root'), []);
  await delay(85);
  assert.equal(terminals.has('t1'), true, 'A hidden but attached view must keep its process');
  assert.equal(basename(launches[0].argv[0]), basename(process.execPath));
  activity('t1', { state: 'done', question: true });
  running.detach(id);
  assert.deepEqual(running.openAgents(f.root), []);
  await delay(85);
  assert.equal(terminals.has('t1'), true, 'An open question must prevent sleeping');
  terminals.set('tchild', { address: 'tchild', parent: 't1', cwd: f.cwd, activity: done, labels: {} });
  activity('t1', done);
  await delay(85);
  assert.equal(terminals.has('t1'), true, 'A live subagent must prevent sleeping its lead');
  terminals.delete('tchild');
  await until(() => running.getActivity(f.root).some(entry => entry.activity.state === 'sleeping'), 'Expected the detached lead to sleep');
  assert.deepEqual(running.getAgentProcesses(f.root), []);
  const [saved] = await sleepStore.list();
  assert.equal(saved?.sessionId, f.sessionId);
  running.stopObserving();

  const restarted = start();
  await until(() => restarted.getActivity(f.root).some(entry => entry.activity.state === 'sleeping'), 'Expected the sleeping session after restart');
  assert.equal(launches.length, 1, 'Observing a task must not launch Pi');
  await rm(f.sessionFile);
  await assert.rejects(restarted.attach(f.root, context, target, size, colors), /conversation file is no longer available/);
  assert.equal(launches.length, 1, 'A missing history file must not launch a blank session');
  await writeFile(f.sessionFile, f.history);
  const [first, second] = await Promise.all([restarted.attach(f.root, context, { kind: 'pi-session', key: saved.key }, size, colors),
    restarted.attach(f.root, context, target, size, colors)]);
  assert.deepEqual(restarted.livePiReference(f.root, first), restarted.livePiReference(f.root, second));
  assert.equal(launches.length, 2, 'Concurrent views share a single resumed process');
  assert.deepEqual(launches[1].argv.slice(-2), ['--session', f.sessionFile]);
  assert.equal(launches[0].labels['workspace-app-terminal-key'], launches[1].labels['workspace-app-terminal-key']);
  await until(async () => (await sleepStore.list()).length === 0, 'Expected Pi to confirm the original conversation and clear the sleep record');
});

for (const restartContext of [context, { kind: 'workspace', id: '5ebe5938-01fd-4646-aaba-ad2403cdc58a' }] as const) {
  test(`Restart Pi in ${restartContext.kind} preserves the module and resumes only the verified conversation`, { timeout: 10_000 }, async t => {
    const f = await terminalFixture(t, 60_000);
    const cwd = restartContext.kind === 'task' ? f.cwd : f.root;
    await writeFile(f.sessionFile, f.history.replace(JSON.stringify(f.cwd), JSON.stringify(cwd)));
    const { start, activity, launches, terminals, pi, sleepStore } = f;
    const running = start();
    const id = await running.attach(f.root, restartContext, target, size, colors);
    assert.equal(running.canRestartPi(f.root, id), true);
    assert.equal(running.canRestartPi('/wrong-workspace', id), false);
    const { state } = pi.get('t1')!;
    const restart = () => running.restartPi(f.root, id, async legacy => { assert.equal(legacy, false); return true; });
    activity('t1', { state: 'working', question: false });
    await assert.rejects(restart(), /finish working/);
    activity('t1', done);
    state.draft = 'unsent';
    await assert.rejects(restart(), /unsent draft/);
    state.draft = '';
    terminals.set('tchild', { address: 'tchild', parent: 't1', cwd, activity: done, labels: {} });
    await assert.rejects(restart(), /child terminals/);
    terminals.delete('tchild');
    assert.equal(await running.restartPi(f.root, id, async legacy => { assert.equal(legacy, false); return false; }), false);
    terminals.set('tunrelated', { address: 'tunrelated', cwd, activity: done, labels: {} });
    assert.deepEqual(await sleepStore.list(), []);
    assert.equal(terminals.has('t1'), true);

    const [first, duplicate] = await Promise.allSettled([restart(), restart()]);
    assert.equal(first.status, 'fulfilled');
    assert.equal(duplicate.status, 'rejected');
    assert.equal(terminals.has('t1'), false);
    assert.equal(terminals.has('tunrelated'), true);
    assert.equal(running.livePiReference(f.root, id), undefined);
    const [saved] = await sleepStore.list();
    assert.equal(saved.sessionId, f.sessionId);
    assert.equal(saved.terminalKey, terminalKey);
    assert.equal(saved.taskId ?? saved.workspaceTabId, restartContext.id);

    running.detach(id);
    running.stopObserving();
    const restarted = start();
    await rm(f.sessionFile);
    await assert.rejects(restarted.attach(f.root, restartContext, target, size, colors), /conversation file is no longer available/);
    assert.equal(launches.length, 1, 'Do not silently replace the missing saved conversation with a blank one');
    await writeFile(f.sessionFile, f.history.replace(JSON.stringify(f.cwd), JSON.stringify(cwd)));
    const replacement = await restarted.attach(f.root, restartContext, target, size, colors);
    assert.deepEqual(restarted.livePiReference(f.root, replacement), { coreId: 'fixture', address: 't2' });
    assert.deepEqual(launches[1].argv.slice(-2), ['--session', f.sessionFile]);
    assert.deepEqual(launches[1].cwd, cwd);
    assert.equal(launches[1].labels['workspace-app-terminal-key'], terminalKey);
    await until(async () => (await sleepStore.list()).length === 0, 'Replacement confirmed the exact conversation');
  });
}
