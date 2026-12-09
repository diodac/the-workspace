import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type RequestListener } from 'node:http';
import { test, type TestContext } from 'node:test';
import type { AddressInfo } from 'node:net';
import type { McpApp } from '../shared/mcp-app';
import { createMcpAppPresentation, probeMcpAppOutcome } from './mcp-app-presentation';

const token = '00000000-0000-4000-8000-000000000001';
const app = (tool: string, port: number, server = 'demo'): McpApp => ({ id: token, url: `http://localhost:${port}/?session=${token}`, server, tool });

async function host(t: TestContext, handle: RequestListener) {
  const server = createServer(handle).listen(0, '127.0.0.1');
  t.after(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }));
  await once(server, 'listening');
  return (server.address() as AddressInfo).port;
}

const frame = (event: string, value: unknown) => `event: ${event}\ndata: ${JSON.stringify(value)}\n\n`;

test('the desktop reads final outcomes from the existing local App stream', async t => {
  const cases: Array<[string, 'ready' | 'dismissed' | undefined]> = [
    [frame('tool-result', { content: [{ type: 'text', text: 'a chart' }] }), 'ready'],
    [frame('tool-result', { _meta: { 'openai/closeWidget': true } }), 'dismissed'],
    [frame('tool-result', { isError: true }), 'dismissed'],
    [frame('tool-cancelled', { reason: 'cancelled' }), 'dismissed'],
    [frame('session-complete', { reason: 'closed' }), 'dismissed'],
    [frame('result-patch', { content: [{ type: 'text', text: 'not final' }] }), undefined],
  ];
  const signal = new AbortController().signal;
  for (const [result, expected] of cases) {
    const port = await host(t, (req, res) => {
      assert.equal(req.method, 'GET');
      assert.equal(req.url, `/events?session=${token}`);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(': connected\n\n');
      res.write(frame('tool-input', {}));
      const split = Math.floor(result.length / 2);
      res.write(result.slice(0, split));
      setImmediate(() => res.write(result.slice(split)));
    });
    assert.equal(await probeMcpAppOutcome(app('query', port).url, signal), expected);
  }
});

test('the desktop does not follow redirects from an App outcome stream', async t => {
  let requests = 0;
  const port = await host(t, (_req, res) => {
    requests++;
    res.writeHead(302, { Location: '/another-endpoint' }).end();
  });
  const url = app('query', port).url;
  const signal = new AbortController().signal;
  assert.equal(await probeMcpAppOutcome(url, signal), undefined);
  assert.equal(await probeMcpAppOutcome(url.replace('localhost', 'example.com'), signal), 'dismissed');
  assert.equal(requests, 1);
});

test('presentation hides ignored views, waits for deferred ones, and keeps rules for existing views', async t => {
  let outcome: Awaited<ReturnType<typeof probeMcpAppOutcome>>;
  const probes: string[] = [];
  const closed: string[] = [];
  const presenter = createMcpAppPresentation(async url => { probes.push(url); return outcome; });
  t.after(() => presenter.close());
  const deferred = app('execute', 1234);
  const ignored = { ...app('metrics', 1235), id: '00000000-0000-4000-8000-000000000002' };
  const other = { ...app('execute', 1236, 'Other'), id: '00000000-0000-4000-8000-000000000003' };
  const settings = { ignoredApps: ['demo/metrics'], deferredApps: ['demo/execute', 'demo/metrics'] };
  const observe = (rules = settings) => presenter.visible([deferred, ignored, other], rules, async id => { closed.push(id); });
  assert.deepEqual(await observe(), [other]);
  assert.deepEqual(closed, [ignored.id]);
  assert.deepEqual(probes, [deferred.url]);
  outcome = 'ready';
  assert.deepEqual(await observe(), [deferred, other]);
  assert.deepEqual(await observe({ ignoredApps: ['Other/execute'], deferredApps: [] }), [deferred, other]);
  assert.deepEqual(probes, [deferred.url, deferred.url]);
  assert.deepEqual(closed, [ignored.id]);
});
