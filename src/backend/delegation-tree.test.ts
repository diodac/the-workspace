import { strict as assert } from 'node:assert';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import type installDelegation from './terminal/pi-delegation';
import { parseDelegationDepth } from './terminal/agent-delegation-presets';
import { parentReplyChoices } from './terminal/pi-response-preview';

test('only final assistant text is selectable, newest first', () => {
  const entry = (id: string, role = 'assistant', stopReason = 'stop') => ({ id, type: 'message', message: { role, stopReason,
    content: [{ type: 'thinking', text: 'private' }, { type: 'text', text: id }] } });
  assert.deepEqual(parentReplyChoices([entry('first'), entry('question', 'user'), entry('partial', 'aborted'),
    entry('tool', 'assistant', 'toolUse'), entry('last')]), [{ entryId: 'last', answer: 'last' }, { entryId: 'first', answer: 'first' }]);
});

test('depth counts children below root and rejects invalid settings', () => {
  assert.equal(parseDelegationDepth(undefined), 2);
  for (const n of [1, 2, 8]) assert.equal(parseDelegationDepth(n), n);
  for (const n of [0, -1, 1.5, '2', null, 9]) assert.throws(() => parseDelegationDepth(n), /agentDelegationMaxDepth/);
});

test('lead and child communicate over real mailboxes with isolated handoff and bounded delegation', async t => {
  const dir = await mkdtemp('/tmp/ws-tree-');
  const settings = join(dir, 'settings.json');
  const configure = (depth: number) => writeFile(settings, JSON.stringify({ version: 1, app: { agentDelegationMaxDepth: depth } }));
  const socket = join(dir, 'hc');
  type Launch = { env: NodeJS.ProcessEnv; argv: string[]; parent: string; labels: Record<string, string> };
  const launches: Launch[] = [];
  const server = createServer(client => {
    client.on('error', () => {});
    client.once('data', data => {
      const { method, params } = JSON.parse(data.toString());
      if (method === 'terminal.run') {
        launches.push(params);
        client.end(JSON.stringify({ result: { address: `t${launches.length}` } }) + '\n');
      }
    });
  });
  const cleanup: (() => Promise<unknown>)[] = [];
  t.after(async () => {
    for (const stop of cleanup.reverse()) await stop();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  });
  await new Promise<void>(resolve => server.listen(socket, resolve));
  await copyFile(new URL('../shared/workspace-links.ts', import.meta.url), join(dir, 'pi-workspace-links.ts'));
  for (const name of ['pi-delegation', 'pi-launch', 'agent-delegation-presets']) {
    await copyFile(new URL(`./terminal/${name}.ts`, import.meta.url), join(dir, `${name}.ts`));
  }
  await writeFile(join(dir, 'package.json'), '{"type":"module"}');
  await writeFile(join(dir, 'workspace-pi-launch.json'), '[{"file":"pi-delegation.ts","feature":"delegation"}]');
  const install: typeof installDelegation = (await import(join(dir, 'pi-delegation.ts'))).default;
  type Handler = (...args: never[]) => unknown;
  async function agent(index: number) {
    const launch = launches[index - 1];
    const hooks = new Map<string, Handler>();
    const messages: string[] = [];
    const branch: { type: string; message: { role: string; content: string; stopReason?: string } }[] = [
      { type: 'message', message: { role: 'user', content: launch?.argv.at(-1) ?? '' } },
    ];
    const ctx = { cwd: dir, mode: 'tui', isIdle: () => true, sessionManager: { getBranch: () => branch },
      hasPendingMessages: () => false, abort: () => assert.fail(), ui: { getEditorText: () => '', notify: (warning: string) => assert.fail(warning) } };
    let run: ((input: object) => Promise<unknown>) | undefined;
    const before = process.env;
    try {
      process.env = { HC_TERMINAL_SOCKET: socket, HC_TERMINAL_ID: `t${index}`, ...(launch?.env ?? {
        WORKSPACE_DELEGATION_TASK: 'task', WORKSPACE_DELEGATION_PROFILE: 'profile', WORKSPACE_DELEGATION_PI: '/fixture/pi', WORKSPACE_DELEGATION_SETTINGS: settings,
      }) };
      install({ on: (name, fn) => hooks.set(name, fn), events: { on: (name, fn) => hooks.set(name, fn) },
        sendMessage: message => messages.push(message.content),
        registerTool: tool => { run = input => tool.execute('test', input as never, undefined, undefined, ctx); } });
    } finally { process.env = before; }
    const emit = async (name: string, data: object = {}) => hooks.get(name)?.(data as never, ctx as never);
    await emit('session_start', { reason: 'startup' });
    cleanup.push(() => emit('session_shutdown'));
    const answer = async (content: string) => {
      branch.push({ type: 'message', message: { role: 'assistant', content, stopReason: 'stop' } });
      await emit('agent_settled');
    };
    return { run, emit, messages, answer };
  }
  const root = await agent(0);
  const spawn = { mode: 'spawn', task: 'Review', name: 'Reviewer' };
  await assert.rejects(root.run!({ ...spawn, detached: true, delivery: 'steer' }), /Detached/);
  await root.run!({ ...spawn, detached: true });
  const thread = await agent(1);
  assert.equal(thread.run, undefined);
  const toggle: { current?: boolean; enabled?: boolean } = {};
  await thread.emit('workspace:manual-forwarding:v1', toggle);
  assert.equal(toggle.current, false);
  await thread.answer('Private reply');
  assert.deepEqual(root.messages, []);
  const selection: { answer: string; sent?: Promise<boolean> } = { answer: 'Selected reply' };
  await thread.emit('workspace:send-to-parent:v1', selection);
  assert.equal(await selection.sent, true);
  assert.match(root.messages[0], /Selected reply/);
  await thread.emit('workspace:manual-forwarding:v1', toggle);
  assert.equal(toggle.current, false);
  toggle.enabled = true;
  await thread.emit('workspace:manual-forwarding:v1', toggle);
  assert.equal(toggle.current, true);
  await root.run!({ ...spawn, allowDelegation: true });
  const coordinator = await agent(2);
  assert.ok(coordinator.run);
  await assert.rejects(coordinator.run({ mode: 'peer', task: 'x' }), /peer/);
  await configure(4);
  await assert.rejects(coordinator.run({ ...spawn, allowDelegation: true }), /depth limit/);
  await coordinator.run(spawn);
  assert.equal(launches[2].parent, 't2');
  assert.equal(launches[2].labels['workspace-app-subagent-task'], 'task');
  const leaf = await agent(3);
  assert.equal(leaf.run, undefined);
  await coordinator.answer('Waiting');
  assert.equal(root.messages.length, 1);
  await leaf.answer('Leaf report');
  assert.match(coordinator.messages[0], /Leaf report/);
  await coordinator.answer('Combined report');
  assert.equal(root.messages.length, 2);
  assert.match(root.messages[1], /Combined report/);
  await configure(1);
  await assert.rejects(coordinator.run(spawn), /depth limit/);
  await assert.rejects(root.run!({ ...spawn, allowDelegation: true }), /depth limit/);
  assert.equal(launches.length, 3);
});
