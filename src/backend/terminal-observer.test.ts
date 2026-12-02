import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseTerminalLink, terminalLink } from '../shared/workspace-links';
import { frame, type HerdrConnection } from './terminal/herdr';
import { TerminalStream } from './terminal/stream';
import { createTerminalSessions } from './terminal/sessions';
import type { LiveTerminal, TerminalProvider } from './terminal/provider';
import type { AlertSource } from '../shared/pi-alerts';

const size = { cols: 80, rows: 24 };
const colors = { foreground: '#fafafa', background: '#0a0a0a', cursor: '#fafafa' };

function core(observe: boolean) {
  const calls: [string, object][] = [];
  const sent: number[] = [];
  const connection = {
    onFrame: (_channel: number, _kind: number, _payload: Buffer) => {},
    onClose: (_error: Error) => {},
    async call(method: string, params: object) {
      calls.push([method, params]);
      if (method === 'rpc.discover') return { methods: [{ name: 'terminal.attach', params: observe ? [{ name: 'observe' }] : [] }] };
      connection.onFrame(1, frame.data, Buffer.from('initial'));
      return { channel: 1, resize_notifications: true, terminal: { cols: 200, rows: 120 } };
    },
    send(_channel: number, kind: number) { sent.push(kind); },
    close(error = new Error('Connection closed.')) { connection.onClose(error); },
  };
  return { calls, sent, connection, peer: connection as unknown as HerdrConnection };
}

test('terminal links identify one exact local terminal on one Herdr Core', () => {
  const ref = { address: 't1xp', coreId: '0123456789abcdef0123456789abcdef' };
  const href = terminalLink(ref);
  assert.deepEqual(parseTerminalLink(href), ref);
  for (const invalid of [href + '?other', href + '\n', href + '/', href.replace('t1xp', 'host/t1xp'), href.replace('t1xp', '%741xp'), href.replace(ref.coreId, 'core')]) {
    assert.equal(parseTerminalLink(invalid), undefined, invalid);
  }
});

test('a Pi terminal can only publish links for its live children on the same core', async () => {
  const source: AlertSource = { coreId: '0123456789abcdef0123456789abcdef', address: 't1',
    context: { kind: 'task', id: 'task' }, session: { kind: 'pi-session', key: 'pi' } };
  const terminal = (address: string, parent?: string): LiveTerminal => ({ address, parent, cwd: '/fixture',
    labels: {}, activity: { state: 'unknown', question: false } });
  const provider: TerminalProvider = {
    async connect() {
      return { coreId: source.coreId, async list() { return [terminal('t1'), terminal('t2', 't1'), terminal('t3')]; },
        async launch() { assert.fail('Generating a link does not start a terminal'); },
        async attach() { assert.fail('Generating a link does not attach a terminal'); },
        async setLabels() { assert.fail('Generating a link does not label a terminal'); },
        async end() { assert.fail('Generating a link does not end a terminal'); }, close() {} };
    },
    watchAgent() { return () => {}; }, watchList() { return () => {}; },
  };
  const sessions = createTerminalSessions(provider, {
    async listTasks() { assert.fail('Generating a link does not read task files'); },
    async readTask() { assert.fail('Generating a link does not read task files'); },
  }, 'fixture', undefined, () => {}, () => {}, () => {});
  assert.equal(await sessions.childTerminalLink(source, 't2'), `workspace://terminal/${source.coreId}/t2`);
  await assert.rejects(sessions.childTerminalLink(source, 't3'), /not started by the source Pi session/);
  await assert.rejects(sessions.childTerminalLink(source, 't4'), /terminal t4 is no longer running/);
  await assert.rejects(sessions.childTerminalLink({ ...source, coreId: 'different' }, 't2'), /different or previous Herdr Core/);
});

test('terminal previews fail closed if the core cannot observe without changing the PTY', async () => {
  const { peer, calls } = core(false);
  await assert.rejects(TerminalStream.attach(peer, 't1xp', size, colors, true), /does not support read-only terminal previews/);
  assert.deepEqual(calls, [['rpc.discover', {}]]);
});

test('observer paints match the remote geometry and only send stream credit and close', async () => {
  const { peer, connection, calls, sent } = core(true);
  const stream = await TerminalStream.attach(peer, 't1xp', size, colors, true);
  assert.deepEqual(calls.at(-1), ['terminal.attach', { terminal: 't1xp', ...size, observe: true, resize_notifications: true, history: 500 }]);
  connection.onFrame(1, frame.resize, Buffer.from([100, 0, 40, 0]));
  connection.onFrame(1, frame.data, Buffer.from('repaint'));
  stream.write('input');
  stream.resize(size);
  stream.updateColors(colors);
  assert.deepEqual(await stream.next(), { size: { cols: 200, rows: 120 } });
  assert.deepEqual(await stream.next(), { bytes: Uint8Array.from(Buffer.from('initial')) });
  assert.deepEqual(await stream.next(), { size: { cols: 100, rows: 40 } });
  assert.deepEqual(await stream.next(), { bytes: Uint8Array.from(Buffer.from('repaint')) });
  stream.close();
  assert.deepEqual(sent, [frame.credit, frame.close]);
});
