import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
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

test('peer targets require the full copied local terminal reference', () => {
  const coreId = '1'.repeat(32);
  assert.deepEqual(parsePeerTarget(`Pi session: Herdr terminal t8s (core ID: ${coreId})`), { coreId, terminal: 't8s' });
  for (const target of ['t8s', `Pi session: Herdr terminal other/t8s (core ID: ${coreId})`, 'Pi session: Herdr terminal t8s (core ID: unknown)']) {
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

test('spawn inherits the lead directory or resolves an existing directory inside the workspace task tree', async () => {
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
    assert.equal(await resolveChildCwd(lead, undefined, undefined), lead, 'Existing Pi sessions can still use the default');
    const expected = await realpath(child);
    for (const requested of ['tasks/child', child, 'child-link']) {
      assert.equal(await resolveChildCwd(lead, requested, tasksDir), expected);
    }
    for (const requested of ['outside-link', '../../tasks-neighbor', '..', external]) {
      await assert.rejects(resolveChildCwd(lead, requested, tasksDir), /must be under/);
    }
    await assert.rejects(resolveChildCwd(lead, 'missing', tasksDir), /does not exist/);
    await assert.rejects(resolveChildCwd(lead, 'briefing.md', tasksDir), /not a directory/);
    await assert.rejects(resolveChildCwd(lead, '', tasksDir), /valid working directory/);
    await assert.rejects(resolveChildCwd(lead, 'tasks/child', undefined), /new Workspace Pi terminal/);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test('loading the extension outside an app-started Pi does not register a delegation tool', () => {
  const keys = ['WORKSPACE_DELEGATION_ID', 'WORKSPACE_DELEGATION_REPLY', 'WORKSPACE_DELEGATION_TASK', 'WORKSPACE_DELEGATION_TASKS_DIR', 'WORKSPACE_DELEGATION_PROFILE', 'WORKSPACE_DELEGATION_PI'];
  const saved = keys.map((key) => process.env[key]);
  try {
    keys.forEach((key) => delete process.env[key]);
    const unexpected = () => assert.fail('The extension must be inert outside an app session.');
    install({ on: unexpected, registerTool: unexpected, sendMessage: unexpected });
  } finally {
    keys.forEach((key, index) => { if (saved[index] !== undefined) process.env[key] = saved[index]; });
  }
});
