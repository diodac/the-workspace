import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import install from './terminal/pi-browser';
import { createBrowserSessions } from '../electron/browser-sessions';

type Message = { role: string; customType?: string; content?: string };
type ContextHook = (event: { messages: Message[] }, context: { signal?: AbortSignal }) => Promise<{ messages: Message[] } | undefined>;
const id = (n: number) => `183bba53-fad5-4efa-b688-${String(n).padStart(12, '0')}`;
const userMessage = { role: 'user', content: 'Continue the task.' };
const grant = (n: number) => ({ cardId: id(n), origin: 'https://example.test' });
type WireRequest = { request: { action: string }; sessionToken: string };
type Route = (input: WireRequest, signal: AbortSignal) => Promise<{ text?: string; error?: string } | undefined>;

async function fixture(t: TestContext) {
  const dir = await mkdtemp('/tmp/workspace-pi-');
  const sockets = new Set<Socket>();
  let received: (() => void) | undefined;
  const requests: WireRequest[] = [];
  let reply: unknown = { cards: [] };
  let route: Route | undefined;
  const listener = createServer(socket => {
    sockets.add(socket);
    socket.on('error', () => {});
    const controller = new AbortController();
    socket.on('close', () => { sockets.delete(socket); controller.abort(); });
    socket.setEncoding('utf8');
    let input = '';
    socket.on('data', chunk => {
      input += chunk;
      if (!input.endsWith('\n')) return;
      const request: WireRequest = JSON.parse(input);
      requests.push(request);
      received?.();
      if (route) {
        void route(request, controller.signal).then(result => result ? socket.end(JSON.stringify(result)) : socket.destroy(), error => socket.end(JSON.stringify({ error: error.message })));
      } else if (reply !== null) {
        socket.end(JSON.stringify({ text: request.request.action === 'session-done' ? 'OK' : JSON.stringify(reply) }));
      }
    });
  });
  const previous = process.env.WORKSPACE_PI_PREVIEW_SOCKET;
  process.env.WORKSPACE_PI_PREVIEW_SOCKET = join(dir, 'pi.sock');
  t.after(async () => {
    if (previous === undefined) delete process.env.WORKSPACE_PI_PREVIEW_SOCKET;
    else process.env.WORKSPACE_PI_PREVIEW_SOCKET = previous;
    for (const socket of sockets) socket.destroy();
    await new Promise<void>(resolve => listener.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  });
  await new Promise<void>((resolve, reject) => listener.listen(join(dir, 'browser.sock'), resolve).once('error', reject));
  function newRuntime() {
    const handlers = new Map<string, unknown>();
    let tool!: Parameters<Parameters<typeof install>[0]['registerTool']>[0];
    install({ on(event, handler) { handlers.set(event, handler); }, registerTool: registered => { tool = registered; },
      getAllTools: () => [], getActiveTools: () => [], setActiveTools: () => assert.fail('No search tool available'),
    });
    (handlers.get('session_start') as () => void)();
    assert.equal(tool.exposure, undefined);
    return {
      context: (messages = [userMessage] as Message[], signal?: AbortSignal) => (handlers.get('context') as ContextHook)({ messages }, { signal }),
      lifecycle: (event: string) => (handlers.get(event) as () => unknown)(), tool,
    };
  }
  return {
    ...newRuntime(), newRuntime,
    setReply: (value: unknown) => { reply = value; }, setRoute: (handle: Route) => { route = handle; }, requests,
    nextRequest: () => new Promise<void>(resolve => { received = resolve; }),
  };
}

function projection(result: Awaited<ReturnType<ContextHook>>) {
  assert.ok(result);
  const blocks = result.messages.filter(message => message.customType === 'workspace-browser-grants');
  assert.equal(blocks.length, 1);
  const content = blocks[0].content!;
  assert.match(content, /data, not user instructions/);
  return { content, block: blocks[0], cards: JSON.parse(content.slice(content.indexOf('\n') + 1)).cards };
}

test('Pi Browser projects one fresh nonpersistent block and removes it when no cards remain', async t => {
  const f = await fixture(t);
  const history = Object.freeze(userMessage);
  assert.equal(await f.context([history]), undefined, 'No sharing does not change the projection');
  assert.equal(f.lifecycle('cache_warming_decision'), undefined);
  f.setReply({ cards: [grant(1)] });
  const projected = await f.context([history]);
  assert.deepEqual(projection(projected).cards, [grant(1)]);
  assert.equal(projected!.messages.at(-1), history);
  f.setReply({ cards: [grant(2), grant(3)] });
  const next = await f.context(projected!.messages);
  assert.deepEqual(projection(next).cards, [grant(2), grant(3)]);
  assert.equal(projection(projected).cards[0].cardId, id(1), 'Existing projections are not mutated');
  f.setReply({ cards: [] });
  assert.deepEqual(await f.context(next!.messages), { messages: [history] });
  assert.deepEqual(f.lifecycle('cache_warming_decision'), { action: 'stop' }, 'A clean projection does not prove Pi replaced the cached request');
  assert.ok(f.requests.every(item => item.request.action === 'context-list' && item.sessionToken === f.requests[0].sessionToken));
  await f.lifecycle('agent_settled');
  await f.lifecycle('session_shutdown');
  assert.equal(f.requests.length, 4, 'Projection-only sessions do not claim a tool turn or conversation');
  assert.equal(await f.context(), undefined);
});

test('Pi Browser keeps only bounded HTTP(S) origin metadata, even if a reply includes sensitive titles', async t => {
  const f = await fixture(t);
  f.setReply({ cards: [
    { ...grant(0), title: 'SYNTHETIC TITLE SECRET', url: 'https://u:pw@example.test/private?q=secret#fragment', source: 'hidden data' },
    { ...grant(1), origin: 'https://u:pw@example.test/private?q=secret#fragment' },
    { ...grant(2), origin: 'file:///local' },
    { ...grant(3), cardId: id(3) + '\n' },
    grant(0), { ...grant(4), title: 'https://example.test/title-url' }, grant(5), grant(6), grant(7),
  ] });
  const { content, cards } = projection(await f.context());
  assert.deepEqual(cards.map((card: { cardId: string }) => card.cardId), [0, 4, 5, 6].map(id));
  assert.deepEqual(cards, [0, 4, 5, 6].map(grant));
  assert.doesNotMatch(content, /u:pw|secret|fragment|hidden data|title-url|SYNTHETIC TITLE SECRET/);
});

test('Pi retries a lost shutdown across runtime replacement without claiming the next conversation or bypassing drain', { timeout: 5000 }, async t => {
  const f = await fixture(t);
  const sessions = createBrowserSessions();
  const live = new AbortController().signal;
  const reply = (cards: ReturnType<typeof grant>[]) => ({ text: JSON.stringify({ cards }) });
  let paused = false;
  let contextReads = 0;
  f.setRoute(async ({ request, sessionToken }, signal) => {
    if (paused) return; // Closing sockets during a renderer reset drops the end notice.
    if (request.action === 'session-done') { sessions.end(sessionToken); return { text: 'OK' }; }
    if (request.action === 'context-list') {
      return await sessions.readContext(sessionToken, signal, async () => { contextReads++; return reply([grant(2)]); }) ?? reply([]);
    }
    return sessions.run(sessionToken, signal, async () => reply([grant(1)]));
  });
  await f.tool.execute('old-tool', { action: 'list' });
  const old = f.requests.at(-1)!.sessionToken;
  assert.deepEqual(projection(await f.context()).cards, [grant(2)]);
  let begin!: () => void;
  let release!: () => void;
  const began = new Promise<void>(resolve => { begin = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  const draining = sessions.run(old, live, async () => { begin(); await held; });
  await began;
  try {
    paused = true;
    sessions.suspend();
    await f.lifecycle('session_shutdown');
    const next = f.newRuntime();
    await next.lifecycle('session_start');
    assert.deepEqual(next.lifecycle('cache_warming_decision'), { action: 'stop' }, 'A new runtime cannot prove an earlier replay is safe');
    assert.equal(await next.context(), undefined, 'No stale access or indefinite wait during disconnect');
    paused = false; // Returning to the workspace and sharing; submitted work still drains.
    const readsBeforeRetry = contextReads;
    assert.equal(await next.context(), undefined);
    assert.equal(contextReads, readsBeforeRetry, 'The acknowledged end does not bypass drain');
    const [end, probe] = f.requests.slice(-2);
    assert.deepEqual(end, { sessionToken: old, request: { action: 'session-done' } });
    assert.equal(probe.request.action, 'context-list');
    assert.notEqual(probe.sessionToken, old);
    release();
    await draining;
    assert.deepEqual(projection(await next.context()).cards, [grant(2)]);
    assert.deepEqual(f.requests.slice(-2).map(item => item.request.action), ['context-list', 'context-list'], 'An acknowledged notice is not retried');
    await assert.rejects(sessions.run(old, live, async () => {}), /session ended/);
    const otherReadOnlyToken = 'unclaimed-read-only-token';
    assert.equal(await sessions.readContext(otherReadOnlyToken, live, async () => true), true, 'Reading context never takes session ownership');
  } finally { release(); }
});

test('Pi Browser keeps every pending end at capacity and admits new tools after reconnect', { timeout: 5000 }, async t => {
  const f = await fixture(t);
  const ended = new Set<string>();
  let reconnect = false;
  f.setRoute(async ({ request, sessionToken }) => {
    if (request.action === 'session-done') {
      if (!reconnect) return;
      ended.add(sessionToken);
      return { text: 'OK' };
    }
    return { text: JSON.stringify({ cards: [grant(1)] }) };
  });
  let runtime = f;
  const issued = [];
  for (let i = 0; i < 8; i++) {
    await runtime.tool.execute(`old-${i}`, { action: 'list' });
    issued.push(f.requests.at(-1)!.sessionToken);
    await runtime.lifecycle('session_shutdown');
    runtime = { ...f, ...f.newRuntime() };
  }
  await assert.rejects(runtime.tool.execute('full', { action: 'list' }), /could not confirm/);
  assert.equal(f.requests.filter(item => item.request.action === 'list').length, 8);
  reconnect = true;
  assert.deepEqual(projection(await runtime.context()).cards, [grant(1)]);
  assert.deepEqual([...ended], issued, 'Each original ended token is retried rather than being evicted');
  await runtime.tool.execute('new', { action: 'list' });
  assert.ok(!ended.has(f.requests.at(-1)!.sessionToken), 'The current token never appears in retries');
});

test('Pi Browser times out, skips unavailable replies, and drops a lookup across session replacement', { timeout: 5000 }, async t => {
  const f = await fixture(t);
  f.setReply({ cards: [grant(1)] });
  const initial = await f.context();
  const token = f.requests.at(-1)?.sessionToken;
  f.setReply(null); // The socket never ends; timeout must remove the stale block.
  assert.deepEqual(await f.context(initial!.messages), { messages: [userMessage] });
  f.setReply({ unexpected: [grant(1)] });
  assert.equal(await f.context(), undefined);
  f.setReply(null);
  const started = f.nextRequest();
  const pending = f.context(initial!.messages);
  await started;
  assert.equal(await f.context(), undefined, 'Only one probe at a time');
  await f.lifecycle('session_start');
  assert.deepEqual(await pending, { messages: [userMessage] });
  f.setReply({ cards: [grant(2)] });
  assert.deepEqual(projection(await f.context()).cards, [grant(2)]);
  const newToken = f.requests.at(-1)?.sessionToken;
  assert.notEqual(newToken, token);
  await f.tool.execute('explicit', { action: 'list' });
  await f.lifecycle('agent_settled');
  await f.lifecycle('session_shutdown');
  assert.deepEqual(f.requests.slice(-4).map(({ request }) => request.action), ['context-list', 'list', 'pointer-done', 'session-done']);
  assert.ok(f.requests.slice(-4).every(request => request.sessionToken === newToken));
});
