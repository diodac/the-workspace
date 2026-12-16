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
    const hooks = new Map<string, Handler[]>();
    const on = (name: string, fn: Handler) => { hooks.set(name, [...(hooks.get(name) ?? []), fn]); };
    let busy = false;
    const liveTools = new Set(['read']);
    const messages: string[] = [];
    const branch: { type: string; customType?: string; content?: string; message?: { role: string; content: string; stopReason?: string } }[] = [
      { type: 'message', message: { role: 'user', content: launch?.argv.at(-1) ?? '' } },
    ];
    const ctx = { cwd: dir, mode: 'tui', isIdle: () => !busy, sessionManager: { getBranch: () => branch },
      hasPendingMessages: () => false, abort: () => assert.fail(), ui: { getEditorText: () => '', notify: (warning: string) => assert.fail(warning) } };
    type Execute = (input: object) => Promise<unknown>;
    let run: Execute | undefined, message: Execute | undefined;
    const before = process.env;
    try {
      process.env = { HC_TERMINAL_SOCKET: socket, HC_TERMINAL_ID: `t${index}`, ...(launch?.env ?? {
        WORKSPACE_DELEGATION_TASK: 'task', WORKSPACE_DELEGATION_PROFILE: 'profile', WORKSPACE_DELEGATION_PI: '/fixture/pi', WORKSPACE_DELEGATION_SETTINGS: settings,
      }) };
      install({ on, events: { on }, getActiveTools: () => [...liveTools],
        setActiveTools: names => { liveTools.clear(); names.forEach(name => liveTools.add(name)); },
        sendMessage: msg => { messages.push(msg.content); branch.push({ type: 'custom_message', ...msg }); },
        registerTool: tool => {
          const execute: Execute = input => tool.execute('test', input as never, undefined, undefined, ctx);
          if (tool.name === 'workspace_message') message = execute;
          else run = execute;
        } });
    } finally { process.env = before; }
    const emit = async (name: string, data: object = {}) => {
      for (const fn of hooks.get(name) ?? []) await fn(data as never, ctx as never);
    };
    await emit('session_start', { reason: 'startup' });
    cleanup.push(() => emit('session_shutdown'));
    const answer = async (content: string) => {
      branch.push({ type: 'message', message: { role: 'assistant', content, stopReason: 'stop' } });
      await emit('agent_settled');
    };
    const start = async (messageType = 'user') => {
      const sections: Record<string, string> = {};
      await emit('before_agent_start', { messageType, systemPromptOptions: { sections } });
      return sections;
    };
    const access = async (enabled?: boolean) => {
      const state: { enabled?: boolean; result?: Promise<string> } = { enabled };
      await emit('workspace:delegation-access:v1', state);
      return state.result;
    };
    return { get run() { return run; }, liveTools, access, emit, messages, answer, start, message, branch, setBusy: (value: boolean) => { busy = value; } };
  }
  const root = await agent(0);
  const spawn = { mode: 'spawn', task: 'Review', name: 'Reviewer' };
  await assert.rejects(root.run!({ ...spawn, detached: true, delivery: 'steer' }), /Detached/);
  await root.run!({ ...spawn, detached: true });
  const thread = await agent(1);
  assert.ok(thread.run);
  assert.equal(await thread.access(), 'enabled');
  assert.equal(await thread.access(false), 'disabled');
  await assert.rejects(thread.run(spawn), /disabled/);
  assert.match((await thread.start()).workspace_hierarchy, /delegation: disabled.*Never silently/);
  const systemPromptOptions = { sections: {}, selectedTools: ['read', 'workspace_delegate'] };
  await thread.emit('before_agent_start', { systemPromptOptions });
  assert.deepEqual(systemPromptOptions.selectedTools, ['read']);
  assert.equal(await thread.access(true), 'enabled');
  await thread.emit('before_agent_start', { systemPromptOptions });
  assert.deepEqual(systemPromptOptions.selectedTools, ['read', 'workspace_delegate']);
  assert.deepEqual([...thread.liveTools], ['read', 'workspace_delegate']);
  const toggle: { current?: boolean; enabled?: boolean } = {};
  await thread.emit('workspace:manual-forwarding:v1', toggle);
  assert.equal(toggle.current, false);
  await thread.answer('Private reply');
  assert.deepEqual(root.messages, []);
  const selection: { answer: string; comment: string; sent?: Promise<boolean> } = { answer: 'Selected reply', comment: 'API choice' };
  await thread.emit('workspace:send-to-parent:v1', selection);
  assert.equal(await selection.sent, true);
  assert.match(root.messages[0], /API choice.*Selected subagent reply:\nSelected reply/s);
  assert.doesNotMatch(root.messages[0], /Private reply/);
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
  assert.equal(await leaf.access(true), 'limit');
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

  const hierarchy = (await leaf.start()).workspace_hierarchy;
  assert.match(hierarchy, /Immediate parent: "Reviewer"/);
  assert.match(hierarchy, /Depth: 2.*delegation: disabled/);
  const ask = { mode: 'ask', text: 'Which API?', target: 'parent' };
  await leaf.message!(ask);
  assert.match(coordinator.messages.at(-1)!, /ask from your child.*Which API/s);
  await coordinator.start('custom');
  await assert.rejects(coordinator.message!(ask), /direct user/);
  await coordinator.answer('API v2');
  assert.match(leaf.messages.at(-1)!, /reply from your parent.*API v2/s);
  assert.equal(root.messages.length, 2);
  await leaf.answer('Noted');
  const target = launches[0].env.WORKSPACE_DELEGATION_ID!;
  await root.start();
  await assert.rejects(root.message!({ ...ask, target: launches[2].env.WORKSPACE_DELEGATION_ID }), /direct child/);
  thread.setBusy(true);
  await root.message!({ ...ask, target });
  assert.equal(thread.messages.length, 0);
  thread.setBusy(false);
  await thread.answer('Private work');
  await new Promise(resolve => setImmediate(resolve));
  assert.match(thread.messages[0], /ask from your parent "Root"/);
  thread.branch.push({ type: 'message', message: { role: 'user', content: 'Unrelated' } });
  await thread.answer('Private text');
  assert.match(root.messages.at(-1)!, /no reply was forwarded/);
  assert.doesNotMatch(root.messages.at(-1)!, /Private/);
  await root.answer('Noted');
  await root.start();
  await root.message!({ mode: 'send', target, text: 'FYI' });
  assert.match(thread.messages.at(-1)!, /send from your parent.*FYI/s);
  await thread.answer('OK');
  assert.equal(root.messages.length, 3);
  await root.run!({ ...spawn, detached: true });
  const capped = await agent(4);
  assert.equal(await capped.access(true), 'limit');
  await configure(2);
  await root.run!({ ...spawn, detached: true, allowDelegation: false });
  const restricted = await agent(5);
  assert.equal(await restricted.access(), 'disabled');
  assert.equal(await restricted.access(true), 'enabled');
  await restricted.run!({ ...spawn, detached: true });
  assert.equal(launches[5].parent, 't5');
  assert.equal(launches[5].env.WORKSPACE_DELEGATION_GRANTED, '0');
  await root.run!(spawn);
  const ordinary = await agent(7);
  assert.equal(await ordinary.access(), 'disabled');
  assert.equal(ordinary.run, undefined);
  await configure(1);
  assert.equal(await ordinary.access(true), 'limit');
});
