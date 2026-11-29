import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import type { WebContents } from 'electron';
import { readBrowserDiagnostics } from '../electron/browser-diagnostics';
import { createBrowserSessions } from '../electron/browser-sessions';

const origin = 'http://127.0.0.1:3000';
const url = `${origin}/app?diagnostic-secret#fragment`;
const frame = { id: 'main', loaderId: 'app', securityOrigin: origin, url };
const frameTree = { frameTree: { frame } };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

class Transport extends EventEmitter {
  client: string | undefined;
  detachCount = 0;
  treeReads = 0;
  pending = deferred<void>();
  late = deferred<unknown>();
  intercept?: (method: string) => Promise<unknown> | undefined;
  commands: string[] = [];
  attach() { assert.equal(this.client, undefined); this.client = 'diagnostics'; }
  isAttached() { return Boolean(this.client); }
  detach() {
    this.detachCount++;
    this.client = undefined;
    this.emit('detach');
  }
  event(method: string, data: unknown) { this.emit('message', undefined, method, data, ''); }
  sendCommand(method: string) {
    this.commands.push(method);
    if (method === 'Page.getFrameTree') this.treeReads++;
    const blocked = this.intercept?.(method);
    if (blocked) { this.pending.resolve(); return blocked; }
    if (method === 'Page.getFrameTree') return Promise.resolve(frameTree);
    if (method === 'Runtime.enable') this.event('Runtime.executionContextCreated', { context: { id: 7,
      auxData: { frameId: frame.id, isDefault: true, type: 'default' } } });
    return Promise.resolve({});
  }
  run(signal = new AbortController().signal) {
    const contents = { getURL: () => url, debugger: this } as unknown as WebContents;
    return readBrowserDiagnostics(contents, origin, () => signal.throwIfAborted(), signal);
  }
  assertClean(client?: string) {
    assert.equal(this.client, client);
    assert.equal(this.listenerCount('message'), 0);
    assert.equal(this.listenerCount('detach'), 0);
  }
}

const abandon = /diagnostics did not complete/;

test('ending a Browser conversation drains a pending diagnostic setup without waiting for CDP', { timeout: 5_000 }, async () => {
  const channel = createBrowserSessions();
  const socket = new AbortController().signal;
  const transport = new Transport();
  transport.intercept = method => method === 'Runtime.enable' ? transport.late.promise : undefined;
  const old = channel.run('old', socket, ({ signal }) => transport.run(signal));
  const failed = assert.rejects(old, /session ended/);
  await transport.pending.promise;
  channel.end('old');
  // The new conversation can use a different card before the old command
  // replies. Its transport is intentionally still pending at this assertion.
  await channel.run('new', socket, async () => transport.assertClean());
  await failed;
  assert.equal(transport.detachCount, 1);
  transport.late.reject(new Error('late protocol rejection containing a secret'));
  await setImmediate();
  assert.ok(!transport.commands.includes('Network.enable'));
});

test('diagnostic setup has one deadline including pending Runtime.enable', { timeout: 5_000 }, async () => {
  const transport = new Transport();
  transport.intercept = method => method === 'Runtime.enable' ? transport.late.promise : undefined;
  const failed = assert.rejects(transport.run(), abandon);
  await transport.pending.promise;
  await failed;
  transport.assertClean();
  assert.equal(transport.detachCount, 1);
  transport.late.resolve({});
  await setImmediate();
  assert.ok(!transport.commands.includes('Network.enable'));
});

for (const reason of ['deadline', 'cancel'] as const) {
  test(`diagnostic final verification discards partial results and cleans up on ${reason}`, { timeout: 5_000 }, async () => {
    const transport = new Transport();
    const controller = new AbortController();
    transport.intercept = method => method === 'Page.getFrameTree' && transport.treeReads === 2 ? transport.late.promise : undefined;
    const expected = reason === 'cancel' ? /test cancellation/ : abandon;
    const failed = assert.rejects(transport.run(controller.signal), expected);
    await setImmediate();
    transport.event('Runtime.consoleAPICalled', { timestamp: Date.now() + 1, executionContextId: 7, type: 'error',
      stackTrace: { callFrames: [{ url }] }, args: ['diagnostic-secret'] });
    await transport.pending.promise;
    if (reason === 'cancel') controller.abort(new Error('test cancellation'));
    await failed;
    transport.assertClean();
    assert.equal(transport.detachCount, 1);
    transport.late.reject(new Error('late final verification rejection'));
    await setImmediate();
  });
}

test('diagnostic cleanup does not detach a client that replaced its CDP attachment', { timeout: 5_000 }, async () => {
  const transport = new Transport();
  transport.intercept = method => method === 'Runtime.enable' ? transport.late.promise : undefined;
  const failed = assert.rejects(transport.run(), abandon);
  await transport.pending.promise;
  transport.client = undefined;
  transport.emit('detach');
  transport.client = 'replacement';
  await failed;
  transport.assertClean('replacement');
  assert.equal(transport.detachCount, 0);
  transport.late.reject(new Error('late lost attachment rejection'));
  await setImmediate();
});

test('diagnostics excludes queued pre-window and invalid timestamps and only publishes fixed metadata', { timeout: 5_000 }, async (t) => {
  const transport = new Transport();
  const measuredStart = 1_700_000_000_000;
  t.mock.method(Date, 'now', () => measuredStart);
  const before = measuredStart - 50;
  const reply = transport.run();
  await setImmediate();
  assert.equal(transport.commands.at(-1), 'Network.enable');
  const during = measuredStart + 2.25;
  const request = (requestId: string, wallTime: unknown, timestamp: unknown = 50) => transport.event('Network.requestWillBeSent', {
    requestId, wallTime, timestamp, type: 'Fetch', frameId: frame.id, loaderId: frame.loaderId, documentURL: url,
    request: { url, headers: { Cookie: 'diagnostic-secret' }, postData: 'diagnostic-secret' },
  });
  const response = (requestId: string, status: number, timestamp: unknown = 50.01) => transport.event('Network.responseReceived', {
    requestId, timestamp, type: 'Fetch', frameId: frame.id, loaderId: frame.loaderId,
    response: { status, url, headers: { secret: 'diagnostic-secret' } },
  });
  // All are delivered during observation, including the start generated before it.
  for (const [id, wallTime, status, clock] of [
    ['old', before / 1_000, 499, 50], ['missing', undefined, 498, 50], ['invalid', Infinity, 497, 50],
    ['string', String(during / 1_000), 496, 50], ['future', (during + 2_100) / 1_000, 495, 50],
    ['missing-monotonic', during / 1_000, 494, null],
  ] as const) {
    request(id, wallTime, clock);
    response(id, status);
  }
  request('response-after-end', during / 1_000);
  response('response-after-end', 493, 52.1);
  request('missing-completion-clock', during / 1_000);
  response('missing-completion-clock', 492, null);
  // With the actual start at T+0.8 ms, this queued T+0.2 ms request
  // would pass a strict comparison against the integer host sample T.
  request('ambiguous-first-ms', (measuredStart + 0.2) / 1_000);
  response('ambiguous-first-ms', 491);
  request('valid', during / 1_000);
  response('valid', 503);
  for (const timestamp of [before, measuredStart + 0.2, String(during), Infinity, during + 2_100, during]) {
    transport.event('Runtime.consoleAPICalled', { executionContextId: 7, type: 'error', timestamp,
      stackTrace: { callFrames: [{ url }] }, args: ['diagnostic-secret'] });
  }
  const { text } = await reply as { text: string };
  assert.deepEqual(JSON.parse(text), { limited: false, errors: [
    { source: 'request', type: 'http', status: 503, count: 1 },
    { source: 'page', type: 'console-error', count: 1 },
  ] });
  assert.doesNotMatch(text, /diagnostic-secret|https?:|fragment/);
  transport.assertClean();
});
