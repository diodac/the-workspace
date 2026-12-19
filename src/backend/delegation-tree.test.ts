import { strict as assert } from 'node:assert';
import { copyFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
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
  const previewDir = await mkdtemp('/tmp/workspace-pi-');
  const monitors = new Map<string, () => void>();
  let parentAddress = 't0';
  const server = createServer(client => {
    client.on('error', () => {});
    client.once('data', data => {
      const { method, params } = JSON.parse(data.toString());
      if (method === 'events.subscribe') {
        monitors.set(params.terminal, () => client.write(JSON.stringify({ method: 'event', params: { terminal: params.terminal, type: 'finished' } }) + '\n'));
      }
      if (method === 'terminal.list') {
        client.end(JSON.stringify({ result: { terminals: [] } }) + '\n');
      }
      if (method === 'terminal.get') {
        const address = params.terminal;
        const labels = address === 't0' ? { 'workspace-app-pi-task': 'task', 'workspace-pi-preview': previewDir.split('/').pop() }
          : launches[Number(address.slice(1)) - 1]?.labels;
        client.end(JSON.stringify({ result: { address, state: 'live', labels, parent: parentAddress } }) + '\n');
      }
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
    await rm(previewDir, { recursive: true, force: true });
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
  async function agent(index: number, reason = 'startup') {
    const launch = launches[index - 1];
    const hooks = new Map<string, Handler[]>();
    const on = (name: string, fn: Handler) => { hooks.set(name, [...(hooks.get(name) ?? []), fn]); };
    let busy = false;
    const liveTools = new Set(['read']);
    const messages: string[] = [];
    const branch: { type: string; customType?: string; content?: string; message?: { role: string; content: string; stopReason?: string; toolName?: string; details?: object } }[] = [
      { type: 'message', message: { role: 'user', content: launch?.argv.at(-1) ?? '' } },
    ];
    const ctx = { cwd: dir, mode: 'tui', isIdle: () => !busy, sessionManager: { getSessionDir: () => join(dir, 'parent'), getSessionId: () => `session-${index}`, getBranch: () => branch },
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
    await emit('session_start', { reason });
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
    const access = async (enabled?: boolean | 'reconnect') => {
      const state: { enabled?: boolean | 'reconnect'; result?: Promise<string> } = { enabled };
      await emit('workspace:delegation-access:v1', state);
      return state.result;
    };
    const restore = async (id: string) => {
      const state: { id: string; result?: Promise<string> } = { id };
      await emit('workspace:resume-child:v1', state);
      return state.result;
    };
    return { get run() { return run; }, restore, liveTools, access, emit, messages, answer, start, message, branch, setBusy: (value: boolean) => { busy = value; } };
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

  // A result completed during the parent's reload must survive even a second
  // reload of the child. No later answer may replace its original payload.
  const { WORKSPACE_DELEGATION_ID: id, WORKSPACE_DELEGATION_REPLY: path } = launches[6].env;
  await root.emit('session_shutdown', { reason: 'reload' });
  await ordinary.answer('Original result');
  await ordinary.emit('session_shutdown', { reason: 'reload' });
  const worker = await agent(7, 'reload');
  await worker.answer('Later text');
  const restored = await agent(0, 'reload');
  for (let n = 0; n < 60 && !restored.messages.length; n++) await delay(50);
  assert.equal(restored.messages.length, 1);
  assert.match(restored.messages[0], /Original result/);
  assert.doesNotMatch(restored.messages[0], /Later text/);
  const repeat = () => new Promise<boolean>((resolve, reject) => {
    const client = createConnection(path!);
    client.on('error', reject);
    client.once('connect', () => client.write(JSON.stringify({ id, assignmentId: id, state: 'done', text: 'Original result' }) + '\n'));
    client.once('data', data => { client.destroy(); resolve(JSON.parse(data.toString()).ok); });
  });
  assert.equal(await repeat(), true);
  assert.equal(restored.messages.length, 1);
  await restored.run!({ mode: 'continue', id, task: 'Second phase' });
  await restored.emit('session_shutdown', { reason: 'reload' });
  const next = await agent(0, 'reload');
  assert.equal(await repeat(), true);
  await assert.rejects(next.run!({ mode: 'continue', id, task: 'Too early' }), /owes a report/);
  await worker.answer('Second result');
  assert.equal(next.messages.length, 1);
  assert.match(next.messages[0], /Second result/);
  assert.equal(launches.length, 7);
  await thread.emit('session_shutdown', { reason: 'reload' });
  const detachedAgain = await agent(1, 'reload');
  const status: { current?: boolean } = {};
  await detachedAgain.emit('workspace:manual-forwarding:v1', status);
  assert.equal(status.current, true);
  await detachedAgain.answer('No repeated initial assignment');
  assert.equal(next.messages.length, 1);
  await configure(2);
  await restricted.emit('session_shutdown', { reason: 'reload' });
  const coordinatorAgain = await agent(5, 'reload');
  assert.ok(coordinatorAgain.run);
  assert.equal(await coordinatorAgain.access(), 'enabled');
  await coordinatorAgain.access(false);
  await coordinatorAgain.emit('session_shutdown', { reason: 'reload' });
  const revoked = await agent(5, 'reload');
  assert.equal(await revoked.access(), 'disabled');
  assert.equal(revoked.run, undefined);
  await next.emit('session_shutdown', { reason: 'fork' });
  const fork = await agent(0, 'fork');
  await assert.rejects(fork.run!({ mode: 'continue', id, task: 'Wrong conversation' }), /No live subagent/);

  // Simulate upgrading two old extension runners: no saved state, no
  // inherited launch profile in the child and no original inbox directory.
  await worker.emit('session_shutdown', { reason: 'quit' });
  launches[6].env = { WORKSPACE_DELEGATION_ID: id, WORKSPACE_DELEGATION_REPLY: path, WORKSPACE_DELEGATION_LIMIT: '0' };
  const legacy = await agent(7, 'reload');
  const lead = await agent(0, 'reload');
  const preview = createServer(client => client.once('data', async bytes => {
    const request = JSON.parse(bytes.toString());
    assert.equal(request.command, 'recover-child');
    await lead.emit('workspace:recover-child:v1', request);
    client.end(JSON.stringify(await request.result ?? {}) + '\n');
  }));
  await new Promise<void>(resolve => preview.listen(join(previewDir, 'pi.sock'), resolve));
  cleanup.push(async () => preview.close());
  assert.equal(await legacy.access(), undefined);
  await assert.rejects(legacy.access('reconnect'), /Invalid recovery offer/);
  lead.branch.push({ type: 'message', message: { role: 'toolResult', content: '', toolName: 'workspace_delegate', details: { id, terminal: 't7', cwd: dir } } });
  parentAddress = 't9';
  await assert.rejects(legacy.access('reconnect'), /Wrong child/);
  parentAddress = 't0';
  legacy.setBusy(true);
  await assert.rejects(legacy.access('reconnect'), /idle original/);
  legacy.setBusy(false);
  const launch = legacy.branch.shift()!;
  await assert.rejects(legacy.access('reconnect'), /idle original/);
  legacy.branch.push(launch);
  assert.equal(await legacy.access('reconnect'), 'disabled');
  assert.equal(await legacy.access(), 'disabled');
  assert.equal(await legacy.access(true), 'enabled');
  const forwarding: { current?: boolean } = {};
  await legacy.emit('workspace:manual-forwarding:v1', forwarding);
  assert.equal(forwarding.current, false);
  await legacy.answer('Old result');
  assert.deepEqual(lead.messages, []);
  await legacy.emit('session_shutdown', { reason: 'reload' });
  const recovered = await agent(7, 'reload');
  assert.equal(await recovered.access(), 'enabled');
  assert.ok(recovered.run);
  const selected: { answer: string; sent?: Promise<boolean> } = { answer: 'Explicit selection' };
  await recovered.emit('workspace:send-to-parent:v1', selected);
  assert.equal(await selected.sent, true);
  assert.match(lead.messages[0], /Explicit selection/);
  await lead.run!({ mode: 'continue', id, task: 'Recovered work' });
  await assert.rejects(recovered.access('reconnect'), /idle original/);
  await recovered.answer('Only the new result');
  assert.equal(lead.messages.length, 2);
  assert.match(lead.messages[1], /Only the new result/);
  assert.equal(launches.length, 7);

  // Simulate a reboot with no in-memory jobs or old Herdr addresses.
  assert.ok(id);
  const reboot = await agent(0);
  const cwd = await realpath(dir);
  const sessions = join(dir, `--${cwd.slice(1).replaceAll('/', '-')}--`);
  await mkdir(sessions);
  const sessionId = '01a27f43-4882-7053-ba42-6f33044559b3';
  const file = join(sessions, `saved_${sessionId}.jsonl`);
  const history = (fork = false) => [JSON.stringify({ type: 'session', id: sessionId, cwd, parentSession: fork ? file : undefined }),
    JSON.stringify({ type: 'message', message: { role: 'user', content: `[Workspace delegation ${id}]\nOld assignment` } })].join('\n');
  await writeFile(file, history());
  await assert.rejects(reboot.restore(id), /not on the current parent branch/);
  reboot.branch.push({ type: 'message', message: { role: 'toolResult', toolName: 'workspace_delegate',
    content: 'Started Reviewer in Herdr terminal t7 (working directory: ...)', details: { id, terminal: 't7', cwd } } });
  const copy = join(sessions, `copy_${sessionId}.jsonl`);
  await writeFile(copy, history());
  const catalog = {};
  await reboot.emit('workspace:saved-children:v1', catalog);
  assert.deepEqual(catalog, { children: [{ id, name: 'Reviewer' }] });
  assert.equal(launches.length, 7);
  await assert.rejects(reboot.restore(id), /Multiple histories/);
  await writeFile(copy, history(true));
  assert.deepEqual(await Promise.all([reboot.restore(id), reboot.restore(id)]), ['t8', 't8']);
  assert.deepEqual(launches[7].argv.slice(-2), ['--session', file]);
  assert.equal(launches[7].parent, 't0');
  assert.equal(launches[7].labels['workspace-app-delegation'], id);
  assert.equal(launches[7].labels['workspace-app-subagent-name'], 'Reviewer');
  await assert.rejects(reboot.restore(id), /already running/);
  assert.equal(launches.length, 8);
  const resumed = await agent(8);
  const sleepable = async () => {
    const decision: { allowed?: boolean } = {};
    await resumed.emit('workspace:can-sleep:v1', decision);
    return decision.allowed;
  };
  await resumed.answer('No replay');
  assert.equal(await sleepable(), false, 'A detached thread without a report cannot sleep');
  assert.deepEqual(reboot.messages, []);
  await reboot.run!({ mode: 'continue', id, task: 'New assignment' });
  assert.equal(await sleepable(), false, 'An assignment is still pending');
  await resumed.answer('New report');
  assert.equal(reboot.messages.length, 1);
  assert.match(reboot.messages[0], /New report/);
  assert.equal(await sleepable(), true);
  const saved = history() + '\n' + JSON.stringify({ type: 'message', id: 'answer' }) + '\n';
  await writeFile(file, saved);
  const reservation: { sessionFile: string; leafId: string; result?: Promise<boolean> } = { sessionFile: file, leafId: 'answer' };
  await resumed.emit('workspace:reserve-sleep:v1', reservation);
  assert.equal(await reservation.result, true);
  await resumed.emit('session_shutdown', { reason: 'quit' });
  monitors.get('t8')!();
  await writeFile(file, saved + '{"id":"different"}\n');
  await assert.rejects(reboot.run!({ mode: 'continue', id, task: 'Reject changed history' }), /conversation changed/);
  assert.equal(launches.length, 8);
  await writeFile(file, saved);
  const followUp = reboot.run!({ mode: 'continue', id, task: 'Wake exactly once' });
  for (let i = 0; i < 100 && launches.length < 9; i++) await delay(10);
  assert.deepEqual(launches[8].argv.slice(-2), ['--session', file]);
  assert.equal(launches[8].env.WORKSPACE_DELEGATION_ID, id);
  const awake = await agent(9);
  await followUp;
  assert.equal(awake.messages.length, 1);
  assert.match(awake.messages[0], /Wake exactly once/);
  await awake.answer('Report after waking');
  assert.equal(reboot.messages.length, 2);
  assert.match(reboot.messages[1], /Report after waking/);
});
