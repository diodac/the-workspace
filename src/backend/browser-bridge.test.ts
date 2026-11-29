import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmod, lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createBrowserChannels, listenForBrowserActions } from '../electron/browser-bridge';
import { createBrowserSessions } from '../electron/browser-sessions';

async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const directory = await mkdtemp(join(tmpdir(), 'browser-bridge-'));
  await chmod(directory, 0o700);
  t.after(() => rm(directory, { recursive: true, force: true }));
  return { directory, pi: join(directory, 'pi.sock'), browser: join(directory, 'browser.sock') };
}

async function exchange(path: string, action: object = { action: 'snapshot' }) {
  const socket = createConnection(path);
  socket.setEncoding('utf8');
  socket.setTimeout(2000, () => socket.destroy(new Error('Browser test timed out')));
  let response = '';
  socket.on('data', (chunk) => { response += chunk; });
  socket.once('connect', () => socket.write(`${JSON.stringify(action)}\n`));
  await once(socket, 'end');
  return JSON.parse(response);
}

function connectionRefused(error: unknown) {
  const { code } = error as NodeJS.ErrnoException;
  return code === 'ENOENT' || code === 'ECONNREFUSED';
}

async function whenListening(path: string, action: object = { action: 'snapshot' }) {
  for (let attempt = 0;; attempt++) {
    try { return await exchange(path, action); }
    catch (error) {
      if (attempt === 50 || !connectionRefused(error)) throw error;
      await delay(10);
    }
  }
}

const scope = (path: string) => ({ path, owner: {}, root: '/workspace', taskId: 'test', coreId: 'core-a', address: 't1' });

test('Browser reattaches the same live Pi without forgetting its pending drain or retired token', { timeout: 5000 }, async (t) => {
  const { pi, browser } = await fixture(t);
  const identity = scope(pi);
  const a = randomUUID(), b = randomUUID();
  let oldSocket!: AbortSignal;
  let entered!: () => void, release!: () => void, received!: () => void;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  const work = new Promise<void>((resolve) => { release = resolve; });
  const sawList = new Promise<void>((resolve) => { received = resolve; });
  let drained = false, listed = false, watches = 0;
  const channels = createBrowserChannels<string, ReturnType<typeof createBrowserSessions>>(createBrowserSessions,
    async (_identity, clients, sessions, action, socket, token) => {
      if (action.action === 'session-done') { sessions.end(token); return { text: 'OK' }; }
      if (token === b) received();
      return sessions.run(token, socket, async ({ signal }) => {
        if (action.action === 'snapshot') {
          oldSocket = socket;
          entered();
          await work;
          drained = true;
          signal.throwIfAborted();
        }
        if (token === b) listed = true;
        return { text: JSON.stringify({ clients, drained }) };
      });
    }, () => { watches++; return () => { watches--; }; }, () => {});
  t.after(() => { release(); channels.closeAll(); });
  const request = (sessionToken: string, action: string) => ({ sessionToken, request: { action } });
  channels.attach(identity, 'first', 'old attachment');
  await whenListening(browser, request(a, 'list'));
  const old = assert.rejects(exchange(browser, request(a, 'snapshot')), SyntaxError);
  await started;
  assert.deepEqual(await exchange(browser, request(a, 'session-done')), { text: 'OK' });
  channels.detach('first');
  assert.equal(oldSocket.aborted, true, 'closing the listener cancels the old socket immediately');
  await old;
  await assert.rejects(exchange(browser, request(b, 'list')), connectionRefused);
  assert.equal(channels.state(identity, 'first'), undefined);
  assert.equal(watches, 1, 'the same live terminal is watched even with no attachments');

  channels.attach({ ...identity }, 'second', 'new attachment');
  assert.match((await whenListening(browser, request(a, 'list'))).error, /session ended/);
  const next = exchange(browser, request(b, 'list'));
  void next.catch(() => {});
  await sawList;
  assert.match((await exchange(browser, request(a, 'list'))).error, /session ended/);
  assert.equal(listed, false, 'the new list has arrived but cannot overtake the previous renderer work');
  release();
  assert.deepEqual(JSON.parse((await next).text), { clients: ['new attachment'], drained: true });
  assert.equal(watches, 1);
});

test('Browser isolates channel identities and drops dormant state only on a confirmed end or owner close', { timeout: 5000 }, async (t) => {
  const { pi, browser } = await fixture(t);
  const identity = scope(pi);
  const watcher = new Map<string, () => void>();
  let stateId = 0;
  const channels = createBrowserChannels<string, number>(() => ++stateId, async (_identity, _clients, state) => ({ text: String(state) }),
    ({ path }, ended) => { watcher.set(path, ended); return () => watcher.delete(path); }, () => {});
  t.after(channels.closeAll);
  channels.attach(identity, 'first', 'first');
  assert.equal((await whenListening(browser)).text, '1');
  channels.detachAll();
  for (const replacement of [{ owner: {} }, { root: '/other-workspace' }, { taskId: 'other-task' }, { coreId: 'core-b' }, { address: 't2' }]) {
    channels.attach({ ...identity, ...replacement }, 'different', 'different');
    await assert.rejects(exchange(browser), connectionRefused);
  }
  const ended = watcher.get(pi)!;
  ended();
  assert.equal(watcher.has(pi), false);
  const replacement = { ...identity, address: 't2' };
  channels.attach(replacement, 'second', 'second');
  assert.equal((await whenListening(browser)).text, '2');
  ended(); // A notification for a previous identity must not close its replacement.
  assert.equal((await exchange(browser)).text, '2');
  channels.forgetOwner(identity.owner);
  assert.equal(watcher.has(pi), false);
  await assert.rejects(exchange(browser), connectionRefused);
});

test('Browser recovers a socket left by an exited host', async (t) => {
  const { pi, browser } = await fixture(t);
  const child = spawn(process.execPath, ['-e', `require('node:net').createServer().listen(process.argv[1], () => process.exit(0))`, browser], { stdio: 'ignore' });
  assert.deepEqual(await once(child, 'exit'), [0, null]);
  assert.ok((await lstat(browser)).isSocket());
  const close = await listenForBrowserActions(pi, async () => ({ text: 'Recovered' }));
  t.after(close);
  assert.deepEqual(await exchange(browser), { text: 'Recovered' });
});

test('Browser does not replace a live channel belonging to another host', async (t) => {
  const { pi, browser } = await fixture(t);
  const close = await listenForBrowserActions(pi, async () => ({ text: 'Original' }));
  t.after(close);
  const original = await lstat(browser);
  await assert.rejects(listenForBrowserActions(pi, async () => ({ text: 'Wrong host' })), /already has a browser channel/);
  assert.equal((await lstat(browser)).ino, original.ino);
  assert.deepEqual(await exchange(browser), { text: 'Original' });
});

test('Browser leaves a non-socket path untouched', async (t) => {
  const { pi, browser } = await fixture(t);
  await writeFile(browser, 'preserve');
  await assert.rejects(listenForBrowserActions(pi, async () => ({ text: 'No' })), /already has a browser channel/);
  assert.equal(await readFile(browser, 'utf8'), 'preserve');
});

test('Browser rejects a channel directory accessible by other users', async (t) => {
  const { directory, pi } = await fixture(t);
  await chmod(directory, 0o755);
  await assert.rejects(listenForBrowserActions(pi, async () => ({ text: 'No' })), /not private/);
});

test('Browser starts normally and can reconnect after a clean close', async (t) => {
  const { pi, browser } = await fixture(t);
  const close = await listenForBrowserActions(pi, async () => ({ text: 'First' }));
  assert.deepEqual(await exchange(browser), { text: 'First' });
  close();
  const next = await listenForBrowserActions(pi, async () => ({ text: 'Next' }));
  t.after(next);
  assert.deepEqual(await exchange(browser), { text: 'Next' });
});

test('Browser transports targeted actions and private Pi session metadata without changing legacy requests', async (t) => {
  const { pi, browser } = await fixture(t);
  const cardId = '01234567-0123-4567-8901-012345678901';
  const sessionToken = '89abcdef-0123-4567-8901-012345678901';
  const close = await listenForBrowserActions(pi, async (action, _signal, token) => ({ text: JSON.stringify({ action, token }) }));
  t.after(close);
  const request = { action: 'snapshot', cardId };
  assert.deepEqual(JSON.parse((await exchange(browser, request)).text), { action: request });
  assert.deepEqual(JSON.parse((await exchange(browser, { sessionToken, request })).text), { action: request, token: sessionToken });
  const end = { action: 'session-done' };
  assert.deepEqual(JSON.parse((await exchange(browser, { sessionToken, request: end })).text), { action: end, token: sessionToken });
  assert.match((await exchange(browser, end)).error, /Invalid Workspace Browser action/);
  assert.match((await exchange(browser, { sessionToken: 'session', request })).error, /Invalid Browser session token/);
});

test('Browser transports validated wait actions and cancels work on client disconnect', { timeout: 3000 }, async (t) => {
  const { pi, browser } = await fixture(t);
  const wait = { action: 'wait', until: { kind: 'text-present', text: 'Saved' }, timeoutMs: 25_000 };
  let running!: (signal: AbortSignal) => void;
  let cancelled!: () => void;
  const started = new Promise<AbortSignal>(resolve => { running = resolve; });
  const cancellation = new Promise<void>(resolve => { cancelled = resolve; });
  const close = await listenForBrowserActions(pi, async (action, signal) => {
    assert.deepEqual(action, wait);
    running(signal);
    await once(signal, 'abort');
    cancelled();
    throw signal.reason;
  });
  t.after(close);
  assert.match((await exchange(browser, { ...wait, timeoutMs: 30_001 })).error, /timeoutMs/);
  const socket = createConnection(browser);
  t.after(() => socket.destroy());
  await once(socket, 'connect');
  socket.write(`${JSON.stringify(wait)}\n`);
  const signal = await started;
  assert.equal(signal.aborted, false);
  socket.destroy();
  await cancellation;
  assert.equal(signal.aborted, true);
});
