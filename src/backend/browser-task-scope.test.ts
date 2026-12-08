import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createTerminalSessions } from './terminal/sessions';
import { createBrowserTaskAuthority } from './terminal/browser-task-authority';
import type { LiveTerminal, TerminalControl, TerminalProvider } from './terminal/provider';
import type { WorkspaceReader } from './workspace-cli';
import type { BrowserLaunchEnd, BrowserPiEndpoint, BrowserTaskDirectory } from '../shared/browser';

async function fixture(t: TestContext, archived = false) {
  const root = await realpath(await mkdtemp('/tmp/ws-browser-task-scope-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const original = join(root, 'tasks', 'task');
  const replacement = join(root, 'tasks', 'other', 'task');
  await Promise.all([original, replacement].map(dir => mkdir(dir, { recursive: true })));
  const task = { id: 'task', title: 'Task', archived, error: null as string | null, tags: [], markdown: '# Task', directory: original };
  const profile = 'fixture';
  const signature = (key?: string) => createHash('sha256').update(JSON.stringify([profile, root, task.id, original, 'pi', ...(key ? [key] : [])])).digest('hex');
  function terminal(address: string, nonce: string): LiveTerminal {
    const moduleId = randomUUID();
    const key = signature(moduleId);
    return { address, cwd: original, name: `ws-${key.slice(0, 29)}`, activity: { state: 'idle', question: false }, labels: {
      'workspace-app-session': key, 'workspace-app-pi-task': signature(), 'workspace-app-terminal-key': moduleId,
      'workspace-pi-browser': '1', 'workspace-pi-preview': `workspace-pi-${nonce}`,
    } };
  }
  // The provider keeps reporting the original launch throughout these changes.
  const launches = [terminal('t1', 'aB1234')];
  const attach = t.mock.fn(async () => { throw new Error('Discovery must not attach a terminal'); });
  let core = 'core';
  const provider: TerminalProvider = {
    async connect() { return { coreId: core, list: async () => launches, close() {}, attach } as unknown as TerminalControl; },
    watchAgent: () => () => {}, watchList: () => () => {},
  };
  const workspace: WorkspaceReader = { listTasks: async () => ({ root, tasks: [{ ...task }] }), readTask: async () => ({ ...task }) };
  const changes: (BrowserTaskDirectory | undefined)[] = [];
  let observed!: () => void;
  const initialObservation = new Promise<void>(resolve => { observed = resolve; });
  const sessions = createTerminalSessions(provider, workspace, profile, undefined, () => observed(), () => {}, () => {},
    undefined, undefined, undefined, undefined, (r, id, directory) => {
      assert.equal(r, root);
      assert.equal(id, task.id);
      changes.push(directory);
    });
  sessions.startObserving(root);
  t.after(sessions.stopObserving);
  await initialObservation;
  async function waitForLaunch(address = 't1') {
    for (let i = 0; i < 200; i++) {
      const known = sessions.browserLaunches(root).find(item => item.endpoint.address === address);
      if (known) return { ...known.context, ...known.endpoint };
      await delay(5);
    }
    throw new Error(`Eligible launch ${address} was not discovered`);
  }
  const refresh = (tasks = [{ ...task }]) => sessions.beginBrowserTaskRefresh(root)!(tasks, 'refresh');
  return { root, task, original, replacement, workspace, sessions, changes, refresh, waitForLaunch, attach, provider,
    changeCore: () => { core = 'replacement'; }, addReplacement: () => launches.push(terminal('t2', 'fG4567')),
    addThird: () => launches.push(terminal('t3', 'hI8901')) };
}

test('Browser task authority fails closed at capacity and retires only on confirmed lifecycle events', () => {
  const watchers = new Map<string, (reason?: BrowserLaunchEnd) => void>();
  const authority = createBrowserTaskAuthority(({ path }, ended) => {
    watchers.set(path, ended);
    return () => { watchers.delete(path); };
  });
  const endpoint = (n: number): BrowserPiEndpoint => ({ coreId: 'old', address: `t${n}`, path: `/pi-${n}`,
    taskDirectory: { path: '/root/tasks/task', dev: '1', ino: '2' } });
  const bind = (pi: BrowserPiEndpoint) => authority.bind('/root', 'task', pi);
  const first = endpoint(0);
  assert.equal(bind(first), true);
  let n = 1;
  while (n <= 256 && bind(endpoint(n))) n++;
  assert.ok(n <= 256, 'The launch store must be bounded');
  assert.equal(authority.allows('/root', 'task', first), true, 'An existing live pin is not evicted');
  const subscriber = new Set<BrowserLaunchEnd | undefined>();
  assert.ok(authority.watch(first, reason => subscriber.add(reason)));
  authority.noteDirectory('/root', 'task', { ...first.taskDirectory!, ino: '3' });
  assert.equal(bind(endpoint(n)), false, 'Invalidated live pins still occupy capacity');
  watchers.get(first.path)!('terminal-exit');
  assert.deepEqual([...subscriber], ['terminal-exit']);
  assert.equal(bind(endpoint(n)), true);
  authority.retireCore('old');
  assert.equal(watchers.size, 0);
  assert.equal(bind({ ...first, coreId: 'new', taskDirectory: { ...first.taskDirectory!, ino: '3' } }), true);
});

test('Browser launch validation requires the current trusted task and canonical directory despite live Herdr labels', async t => {
  const f = await fixture(t);
  const identity = await f.waitForLaunch();
  const live = () => f.sessions.isBrowserLaunchLive(identity);
  assert.equal(await live(), true);
  f.task.archived = true;
  assert.equal(await live(), false);
  assert.equal(f.changes.at(-1), undefined);
  assert.deepEqual(f.sessions.browserLaunches(f.root), []);
  f.task.archived = false;
  await f.refresh();
  assert.equal(await live(), true);
  f.task.directory = f.replacement;
  assert.equal(await live(), false, 'A relocation invalidates the old launch, even if its old directory still exists');
  assert.equal(f.changes.at(-1)?.path, f.replacement);
  await f.refresh([]);
  assert.equal(f.changes.at(-1), undefined);
  f.task.directory = f.original;
  f.task.error = 'Invalid briefing';
  await f.refresh();
  assert.deepEqual(f.sessions.browserLaunches(f.root), []);
  f.task.error = null;
  await f.refresh();
  assert.equal(await live(), false, 'A verified replacement permanently invalidates the old launch');
});

test('replacing a task directory at the same path revokes its remembered inode', async t => {
  const f = await fixture(t);
  const identity = await f.waitForLaunch();
  assert.equal(identity.taskDirectory?.path, f.original);
  let requested!: () => void;
  let resume!: () => void;
  const started = new Promise<void>(resolve => { requested = resolve; });
  const held = new Promise<void>(resolve => { resume = resolve; });
  const read = t.mock.method(f.workspace, 'readTask');
  read.mock.mockImplementationOnce(async () => { requested(); await held; return { ...f.task }; });
  const lookup = f.sessions.isBrowserLaunchLive(identity);
  await started;
  try {
    // Keep the old directory alive so the filesystem cannot immediately
    // recycle its inode for the replacement at this pathname.
    await rename(f.original, join(f.root, 'tasks', 'displaced'));
    await mkdir(f.original);
    await f.refresh();
    const replacement = f.changes.at(-1);
    assert.equal(replacement?.path, identity.taskDirectory?.path);
    assert.notEqual(replacement?.ino, identity.taskDirectory?.ino);
    assert.deepEqual(f.sessions.browserLaunches(f.root), []);
  } finally { resume(); }
  assert.equal(await lookup, false, 'An already-started lookup cannot accept the replacement');
  f.addReplacement();
  f.task.archived = true;
  await f.refresh();
  f.task.archived = false;
  await f.refresh();
  const fresh = await f.waitForLaunch('t2');
  assert.notDeepEqual(fresh.taskDirectory, identity.taskDirectory);
  assert.deepEqual(f.sessions.browserLaunches(f.root).map(({ endpoint }) => endpoint.address), ['t2'],
    'Rediscovery must not rebind the original Pi to the replacement directory after unarchive');
  assert.equal(await f.sessions.isBrowserLaunchLive(fresh), true);
});

test('a catalog commit discovers a previously archived live Pi without attaching it', async t => {
  const f = await fixture(t, true);
  assert.deepEqual(f.sessions.browserLaunches(f.root), []);
  f.task.archived = false;
  await f.refresh();
  const identity = await f.waitForLaunch();
  assert.equal(await f.sessions.isBrowserLaunchLive(identity), true);
  assert.equal(f.attach.mock.callCount(), 0);
});

test('task launch pins and their invalidation survive workspace switches without an attached view or grant', async t => {
  const f = await fixture(t);
  const identity = await f.waitForLaunch();
  const other = await mkdtemp('/tmp/ws-browser-other-root-');
  t.after(() => rm(other, { recursive: true, force: true }));
  const displaced = join(f.root, 'tasks', 'displaced');
  f.sessions.startObserving(other);
  await rename(f.original, displaced);
  await mkdir(f.original);
  f.addReplacement();
  f.sessions.startObserving(f.root);
  const fresh = await f.waitForLaunch('t2');
  assert.notDeepEqual(fresh.taskDirectory, identity.taskDirectory);
  assert.deepEqual(f.sessions.browserLaunches(f.root).map(({ endpoint }) => endpoint.address), ['t2']);
  assert.equal(await f.sessions.isBrowserLaunchLive(identity), false);

  // Even restoring the old inode after a replacement was verified cannot
  // let a new window rediscover the invalidated Pi and create a fresh channel.
  f.sessions.stopObserving();
  await rename(f.original, join(f.root, 'tasks', 'newer'));
  await rename(displaced, f.original);
  f.addThird();
  f.sessions.startObserving(f.root);
  const third = await f.waitForLaunch('t3');
  assert.deepEqual(third.taskDirectory, identity.taskDirectory);
  assert.deepEqual(f.sessions.browserLaunches(f.root).map(({ endpoint }) => endpoint.address), ['t3']);
  assert.equal(await f.sessions.isBrowserLaunchLive(identity), false);
});

test('a failed unarchive discovery retries on the next unchanged catalog refresh', async t => {
  const f = await fixture(t, true);
  const connect = t.mock.method(f.provider, 'connect');
  connect.mock.mockImplementationOnce(async () => { throw new Error('Temporary Herdr outage'); });
  f.task.archived = false;
  await f.refresh();
  assert.equal(connect.mock.callCount(), 1);
  await delay(20);
  assert.deepEqual(f.sessions.browserLaunches(f.root), []);
  assert.equal(connect.mock.callCount(), 1, 'Failure must not spin an immediate retry');
  await f.refresh();
  const identity = await f.waitForLaunch();
  assert.equal(connect.mock.callCount(), 2);
  assert.equal(await f.sessions.isBrowserLaunchLive(identity), true);
  assert.equal(f.attach.mock.callCount(), 0);
});

test('a successful core handshake can retire a stale launch before its watch retries', async t => {
  const f = await fixture(t);
  const identity = await f.waitForLaunch();
  f.changeCore();
  const retire = t.mock.fn(() => {});
  assert.equal(await f.sessions.isBrowserLaunchLive(identity, retire), false);
  assert.equal(retire.mock.callCount(), 1);
  assert.deepEqual(f.sessions.browserLaunches(f.root), []);
});

test('a failed briefing read revokes only when trusted inventory confirms task removal', async t => {
  const f = await fixture(t);
  const identity = await f.waitForLaunch();
  t.mock.method(f.workspace, 'readTask', async () => { throw new Error('briefing unavailable'); });
  assert.equal(await f.sessions.isBrowserLaunchLive(identity), false);
  assert.deepEqual(f.changes.map(scope => scope?.path), [f.original], 'A transient read failure denies this request without revoking a valid task scope');
  t.mock.method(f.workspace, 'listTasks', async () => ({ root: f.root, tasks: [] }));
  assert.equal(await f.sessions.isBrowserLaunchLive(identity), false);
  assert.deepEqual(f.changes.map(scope => scope?.path), [f.original, undefined]);
  assert.deepEqual(f.sessions.browserLaunches(f.root), []);
});

test('a slow task validation cannot undo a newer authoritative archive', async t => {
  const f = await fixture(t);
  const identity = await f.waitForLaunch();
  const prior = { ...f.task };
  let started!: () => void;
  let release!: () => void;
  const reading = new Promise<void>(resolve => { started = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  t.mock.method(f.workspace, 'readTask', async () => { started(); await held; return prior; });
  const validating = f.sessions.isBrowserLaunchLive(identity);
  await reading;
  f.task.archived = true;
  try { await f.refresh(); }
  finally { release(); }
  assert.equal(await validating, false);
  assert.deepEqual(f.changes, [undefined]);
  assert.deepEqual(f.sessions.browserLaunches(f.root), []);
});
