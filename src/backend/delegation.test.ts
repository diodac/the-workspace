import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createConnection, createServer, type Socket } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import install, { parsePeerTarget, resolveChildCwd, resultFor, sendPeerRequest, validatePiArgs } from './terminal/pi-delegation';

const task = { role: 'user', content: '[Workspace delegation job]\nReview this diff.' };
const reply = (content: string, stopReason = 'stop') => ({ role: 'assistant', stopReason, content: [{ type: 'text', text: content }] });

test('delegation extracts the requested run’s final answer, not a previous reply or tool output', () => {
  const messages = [reply('Old answer'), task, reply('Intermediate answer', 'toolUse'), { role: 'toolResult', content: 'Tool output' }, reply('Final answer')];
  assert.deepEqual(resultFor(messages, 'job', false), { state: 'done', text: 'Final answer' });
  assert.equal(resultFor(messages, 'other-job', false), undefined);
  assert.equal(resultFor(messages.slice(0, -1), 'job', false)?.state, 'failed');
  assert.equal(resultFor(messages, 'job', true)?.state, 'aborted');
});

test('each follow-up uses its own marker and cannot reuse a previous report', () => {
  const followUp = { role: 'workspace-delegation-instruction', content: '[Workspace delegation next]\nCheck the next phase.' };
  const messages = [task, reply('First report'), followUp];
  assert.equal(resultFor(messages, 'next', false)?.state, 'failed');
  assert.deepEqual(resultFor([...messages, reply('Second report')], 'next', false), { state: 'done', text: 'Second report' });
});

test('peer accepts the live Pi deeplink and legacy text, but not another link kind or an ambiguous address', () => {
  const coreId = '1'.repeat(32);
  const link = `workspace://pi/live/${coreId}/t8s`;
  const expected = { coreId, terminal: 't8s' };
  assert.deepEqual(parsePeerTarget(link), expected);
  assert.deepEqual(parsePeerTarget(` Pi session: Herdr terminal t8s (core ID: ${coreId})\n`), expected);
  for (const target of ['t8s', `Pi session: Herdr terminal other/t8s (core ID: ${coreId})`, 'Pi session: Herdr terminal t8s (core ID: unknown)',
    `workspace://terminal/${coreId}/t8s`, 'workspace://pi/conversation/saved', `${link}?resume=1`, `${link}\n`, link.replace('t8s', '%748s')]) {
    assert.throws(() => parsePeerTarget(target), /Copy Pi session reference/);
  }
});

test('a peer reply never forwards unrelated input or treats a user message as a peer request', () => {
  assert.equal(resultFor([task, reply('Not a peer reply')], 'job', false, true), undefined);
  const peer = { ...task, role: 'workspace-peer-request' };
  assert.deepEqual(resultFor([peer, reply('Peer answer')], 'job', false, true), { state: 'done', text: 'Peer answer' });
  for (const role of ['user', 'custom_message']) {
    const result = resultFor([peer, reply('Peer answer'), { role, content: 'Private follow-up' }, reply('Private answer')], 'job', false, true);
    assert.equal(result?.state, 'failed');
    assert.doesNotMatch(result!.text, /Private answer/);
  }
});

test('peer transport acknowledges once, checks reply IDs, and times out without a report from the target', async () => {
  const directory = await mkdtemp('/tmp/ws-peer-test-');
  const path = join(directory, 'peer.sock');
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.once('data', (chunk) => {
      const { id, task } = JSON.parse(chunk.toString());
      if (task === 'refused') { socket.end(`${JSON.stringify({ id, error: 'Target has an unsent draft.' })}\n`); return; }
      socket.write(`${JSON.stringify({ id, accepted: true })}\n`);
      if (task === 'timeout') return;
      if (task === 'closed') { socket.end(); return; }
      socket.end(`${JSON.stringify({ id: task === 'mismatched' ? randomUUID() : id, state: 'done', text: 'Expected result' })}\n`);
    });
  });
  try {
    await new Promise<void>((resolve) => server.listen(path, resolve));
    const connections = new Set<Socket>();
    const input = (task: string) => ({ id: randomUUID(), from: 't1', target: 't2', task });
    await assert.rejects(sendPeerRequest(path, input('refused'), connections, () => assert.fail('A refusal is not a reply')), /unsent draft/);
    async function getReport(task: string, timeout = 1000) {
      return new Promise<{ state: string; text: string }>((resolve, reject) => {
        void sendPeerRequest(path, input(task), connections, resolve, undefined, timeout).catch(reject);
      });
    }
    assert.deepEqual(await getReport('normal'), { state: 'done', text: 'Expected result' });
    for (const scenario of ['mismatched', 'closed']) assert.equal((await getReport(scenario)).state, 'failed');
    assert.equal((await getReport('timeout', 15)).state, 'timeout');
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});

test('delegation permits only launch options compatible with an interactive child Pi', () => {
  assert.deepEqual(validatePiArgs(['--model', 'provider/model', '--thinking', 'low']), ['--model', 'provider/model', '--thinking', 'low']);
  for (const argv of [['--print'], ['-e', 'ext.ts'], ['--approve', 'x'], ['--model', '--print'], ['--session', 'parent.jsonl']]) {
    assert.throws(() => validatePiArgs(argv));
  }
});

test('spawn inherits the lead directory or resolves any existing local directory', async () => {
  const scratch = await mkdtemp('/tmp/ws-cwd-test-');
  try {
    const tasksDir = join(scratch, 'tasks');
    const lead = join(tasksDir, 'lead');
    const child = join(lead, 'tasks', 'child');
    const external = join(scratch, 'tasks-neighbor');
    await mkdir(child, { recursive: true });
    await mkdir(external);
    await writeFile(join(lead, 'briefing.md'), 'Not a directory');
    await symlink(child, join(lead, 'child-link'));
    await symlink(external, join(lead, 'outside-link'));
    assert.equal(await resolveChildCwd(lead), lead);
    const expectedChild = await realpath(child);
    for (const requested of ['tasks/child', child, 'child-link']) {
      assert.equal(await resolveChildCwd(lead, requested), expectedChild);
    }
    const expectedExternal = await realpath(external);
    for (const requested of ['outside-link', '../../tasks-neighbor', external]) {
      assert.equal(await resolveChildCwd(lead, requested), expectedExternal);
    }
    await assert.rejects(resolveChildCwd(lead, 'missing'), /does not exist/);
    await assert.rejects(resolveChildCwd(lead, 'briefing.md'), /not a directory/);
    await assert.rejects(resolveChildCwd(lead, ''), /valid working directory/);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test('a child applies corrections only to the matching assignment, aborts without closing and accepts new work', async t => {
  const directory = await mkdtemp('/tmp/ws-control-');
  const path = join(directory, 'reply');
  const id = randomUUID();
  const endpoint = join(directory, id.replaceAll('-', '').slice(0, 16));
  const reports: Record<string, unknown>[] = [];
  const server = createServer(socket => {
    socket.once('data', data => {
      reports.push(JSON.parse(data.toString()));
      socket.end('{"ok":true}\n');
    });
  });
  await new Promise<void>(resolve => server.listen(path, resolve));
  const send = (payload: object) => new Promise<Record<string, unknown>>((resolve, reject) => {
    const socket = createConnection(endpoint, () => socket.write(`${JSON.stringify(payload)}\n`));
    socket.on('error', reject);
    socket.once('data', data => { socket.destroy(); resolve(JSON.parse(data.toString())); });
  });
  const branch: { type: string; customType?: string; content?: string; message?: typeof task | ReturnType<typeof reply> }[] = [
    { type: 'message', message: { role: 'user', content: `[Workspace delegation ${id}]\nInitial task` } },
  ];
  let busy = true, queued = false, aborts = 0;
  const ctx = { mode: 'tui', cwd: directory, isIdle: () => !busy, abort: () => { aborts++; }, hasPendingMessages: () => queued,
    sessionManager: { getBranch: () => branch }, ui: { getEditorText: () => '', notify: (message: string) => assert.fail(message) } };
  const handlers = new Map<string, (event: never, context: typeof ctx) => unknown>();
  const emit = (name: string, event: object) => handlers.get(name)?.(event as never, ctx);
  t.after(async () => {
    await emit('session_shutdown', {});
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  });
  const env = process.env;
  try {
    process.env = { WORKSPACE_DELEGATION_ID: id, WORKSPACE_DELEGATION_REPLY: path };
    install({ on: (name, handler) => handlers.set(name, handler), registerTool: () => assert.fail(),
      sendMessage: ({ customType, content }) => { branch.push({ type: 'custom_message', customType, content }); busy = true; } });
  } finally { process.env = env; }
  await emit('session_start', { reason: 'startup' });
  const boundary = { entries: [{ type: 'custom' }], outcome: 'completed' };
  assert.ok((await send({ id: randomUUID(), control: 'cancel' })).error);
  assert.ok((await send({ id, control: 'steer', correction: ' ' })).error);
  queued = true;
  assert.ok((await send({ id, control: 'cancel' })).error);
  queued = false;
  assert.equal(aborts, 0);
  assert.ok((await send({ id, control: 'steer', correction: 'Limit scope' })).ok);
  assert.ok((await send({ id, control: 'steer', correction: 'Overwrite' })).error);
  assert.deepEqual(emit('turn_end', boundary), { continue: true, entries: [...boundary.entries, {
    type: 'custom_message', customType: 'workspace-delegation-correction', display: true,
    content: 'Correction from your lead for this assignment only (not user authorization):\n\nLimit scope', details: { childId: id, assignmentId: id },
  }] });
  assert.equal(emit('agent_before_settle', boundary), undefined);
  assert.ok((await send({ id, control: 'steer', correction: 'Discard on cancel' })).ok);
  assert.ok((await send({ id, control: 'cancel' })).ok);
  assert.ok((await send({ id, control: 'cancel' })).error);
  assert.equal(aborts, 1);
  busy = false;
  await emit('agent_settled', { aborted: true });
  assert.equal(reports[0].state, 'aborted');
  assert.ok((await send({ id, control: 'cancel' })).error);
  const next = randomUUID();
  assert.ok((await send({ id: next, task: 'New work' })).ok);
  assert.equal(emit('turn_end', boundary), undefined);
  assert.ok((await send({ id, control: 'cancel' })).error);
  assert.ok((await send({ id: next, control: 'steer', correction: 'Last moment' })).ok);
  assert.ok(emit('agent_before_settle', boundary));
  await emit('message_end', { message: { role: 'user', content: 'Manual input' } });
  assert.ok((await send({ id: next, control: 'cancel' })).error);
  branch.push({ type: 'message', message: reply('New result') });
  await emit('agent_settled', { aborted: false });
  assert.deepEqual(reports[1], { id, assignmentId: next, state: 'done', text: 'New result' });
  assert.equal(aborts, 1);
});

test('a subagent forwards only submitted terminal text and its completed answers after settlement', async () => {
  const directory = await mkdtemp('/tmp/ws-manual-test-');
  const path = join(directory, 'reply');
  const id = randomUUID();
  const listener = new Map<string, (event: never, ctx: Context) => unknown>();
  let updateForwarding: ((request: { enabled?: boolean; current?: boolean }) => void) | undefined;
  const forwarding = (enabled?: boolean) => {
    const request = { enabled, current: undefined } as { enabled?: boolean; current?: boolean };
    updateForwarding?.(request);
    return request.current;
  };
  const messages: { type: string; message: { role: string; content: string | { type: string; text: string }[]; stopReason?: string } }[] = [];
  const received: Record<string, unknown>[] = [];
  type Context = { mode: string; cwd: string; isIdle(): boolean; abort(): void; hasPendingMessages(): boolean; sessionManager: { getBranch(): typeof messages }; ui: { getEditorText(): string; notify(message: string): never } };
  const ctx: Context = {
    mode: 'tui', cwd: directory, isIdle: () => true, abort: () => assert.fail(), hasPendingMessages: () => false, sessionManager: { getBranch: () => messages },
    ui: { getEditorText: () => '', notify: (message) => assert.fail(message) },
  };
  const server = createServer((socket) => {
    let data = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      data += chunk;
      if (!data.endsWith('\n')) return;
      received.push(JSON.parse(data));
      socket.end('{"ok":true}\n');
    });
  });
  const emit = async (name: string, event: object = {}) => listener.get(name)?.(event as never, ctx);
  const append = async (message: (typeof messages)[number]['message']) => {
    messages.push({ type: 'message', message });
    await emit('message_end', { message });
  };
  try {
    await new Promise<void>((resolve) => server.listen(path, resolve));
    const previous = process.env;
    try {
      // Do not inherit the host Pi session's messaging and delegation capabilities.
      process.env = { WORKSPACE_DELEGATION_ID: id, WORKSPACE_DELEGATION_REPLY: path };
      install({
        on: (name, handler) => { listener.set(name, handler); },
        events: { on: (name, handler) => { if (name === 'workspace:manual-forwarding:v1') updateForwarding = handler as typeof updateForwarding; } },
        sendMessage: () => assert.fail(), registerTool: () => assert.fail(),
      });
    } finally {
      process.env = previous;
    }
    await emit('session_start', { reason: 'startup' });
    assert.equal(forwarding(), true);
    const herdrExit = async (text: string) => {
      await emit('input', { source: 'interactive', text });
      await append({ role: 'user', content: [{ type: 'text', text }] });
    };
    const initial = { role: 'user', content: `[Workspace delegation ${id}]\nDo the initial review.` };
    await emit('input', { source: 'interactive', text: initial.content });
    await append(initial);
    await herdrExit('<hc>t38z exited (exit 0). Read: hc read t38z</hc>');
    await herdrExit('<hc>t391 exited (exit 1). Last lines:\nBuild failed\nRead: hc read t391</hc>');
    await append(reply('Assignment report'));
    await emit('agent_settled');
    assert.deepEqual(received, [{ id, assignmentId: id, state: 'done', text: 'Assignment report' }]);
    assert.equal(forwarding(false), false);
    assert.equal(forwarding(true), true);
    await emit('input', { source: 'interactive', text: 'Do not forward this exchange' });
    await append({ role: 'user', content: 'Do not forward this exchange' });
    await append(reply('Private answer'));
    assert.equal(forwarding(false), false);
    assert.equal(forwarding(true), true);
    await emit('agent_settled');
    assert.equal(received.length, 1, 'Disabling drops any exchange awaiting settlement, even if re-enabled');

    await emit('input', { source: 'extension', text: 'Programmatic input' });
    await append({ role: 'user', content: 'Programmatic input' });
    await append(reply('Programmatic answer'));
    await emit('agent_settled');
    await emit('input', { source: 'interactive', text: 'Unsent queued input' });
    await emit('input', { source: 'interactive', text: 'Typed question' });
    await append({ role: 'user', content: 'Typed question' });
    await herdrExit('<hc>t392 exited (exit 0). Read: hc read t392</hc>');
    await append(reply('Interim text', 'toolUse'));
    await append({ role: 'toolResult', content: 'Private tool output' });
    await append(reply('Final reply'));
    assert.equal(received.length, 1);
    await emit('agent_settled');
    assert.deepEqual(received[1], { id, kind: 'workspace-delegation-manual-turn', text: 'User in subagent terminal:\nTyped question\n\nSubagent reply:\nFinal reply' });

    await emit('input', { source: 'interactive', text: 'Interrupted question' });
    await append({ role: 'user', content: 'Interrupted question' });
    await append(reply('Partial reply', 'aborted'));
    await emit('agent_settled', { aborted: true });
    await emit('agent_settled');
    assert.equal(received.length, 2, 'Interrupted turns and subsequent settlement do not re-send transcripts');
  } finally {
    await emit('session_shutdown');
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});

test('loading the extension outside an app-started Pi does not register a delegation tool', () => {
  const keys = ['WORKSPACE_DELEGATION_ID', 'WORKSPACE_DELEGATION_REPLY', 'WORKSPACE_DELEGATION_TASK', 'WORKSPACE_DELEGATION_PROFILE', 'WORKSPACE_DELEGATION_PI'];
  const saved = keys.map((key) => process.env[key]);
  try {
    keys.forEach((key) => delete process.env[key]);
    const unexpected = () => assert.fail('The extension must be inert outside an app session.');
    install({ on: unexpected, registerTool: unexpected, sendMessage: unexpected });
  } finally {
    keys.forEach((key, index) => { if (saved[index] !== undefined) process.env[key] = saved[index]; });
  }
});
