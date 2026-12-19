import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { createInbox, inboxFile } from './inbox';
import { createInboxConversations, inboxConversationDirectory } from './inbox-conversations';
import { inboxPromptTitle, writeInboxConversation } from './terminal/pi-inbox-state';
import installResponsePreview from './terminal/pi-response-preview';

async function until(check: () => Promise<boolean>) {
  const end = Date.now() + 2000;
  while (!await check()) {
    assert.ok(Date.now() < end, 'Timed out waiting for an Inbox update');
    await new Promise(resolve => setTimeout(resolve, 15));
  }
}

test('restore only user prompt times from matching legacy histories after restart', async t => {
  const directory = await mkdtemp('/tmp/workspace-prompt-times-');
  t.after(() => rm(directory, { recursive: true, force: true }));
  const sessionFile = join(directory, 'pi.jsonl');
  await writeFile(sessionFile, [JSON.stringify({ type: 'session', id: 'legacy' }),
    ...['user', 'assistant', 'user', 'assistant'].map((role, i) => JSON.stringify({ type: 'message',
      message: { role }, timestamp: new Date(100 + i).toISOString() }))].join('\n'));
  for (const id of ['legacy', 'unrelated']) {
    await writeInboxConversation(directory, { sessionId: id, sessionFile, taskId: id, state: 'attended', title: 'fixture', version: crypto.randomUUID(), updatedAt: 500 });
  }
  const source = createInboxConversations(directory, () => {});
  t.after(() => source.close());
  assert.deepEqual(await source.taskPromptTimes(), new Map([['legacy', 102]]));
});

test('recent task conversations include attended sessions without disclosing file paths', async t => {
  const directory = await mkdtemp('/tmp/workspace-recent-');
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const [i, taskId] of ['first', 'second', undefined].entries()) {
    await writeInboxConversation(directory, { sessionId: `s${i}`, sessionFile: '/private/session.jsonl', taskId,
      tabId: taskId ? undefined : 'general', title: 'Review', state: 'attended', version: crypto.randomUUID(), updatedAt: i + 1 });
  }
  const source = createInboxConversations(directory, () => {});
  t.after(() => source.close());
  assert.deepEqual(await source.recent(), [
    { taskId: 'second', href: 'workspace://pi/conversation/s1', title: 'Review', updatedAt: 2 },
    { taskId: 'first', href: 'workspace://pi/conversation/s0', title: 'Review', updatedAt: 1 },
  ]);
});

test('Inbox titles use at most eight whole words and mark truncated text', () => {
  assert.equal(inboxPromptTitle('  Check\n\tthe rollout. '), 'Check the rollout.');
  assert.equal(inboxPromptTitle('one two three four five six seven eight nine'), 'one two three four five six seven eight…');
  assert.equal(inboxPromptTitle(`Check ${'x'.repeat(100)}`), 'Check…');
});

test('Pi publishes one Inbox case per conversation without storing responses', async (t) => {
  const profile = await mkdtemp('/tmp/workspace-inbox-conversations-');
  t.after(() => rm(profile, { recursive: true, force: true }));
  const directory = inboxConversationDirectory(profile, '/workspace');
  const isTTY = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
  Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
  t.after(() => { if (isTTY) Object.defineProperty(process.stdout, 'isTTY', isTTY); else Reflect.deleteProperty(process.stdout, 'isTTY'); });
  const env = { WORKSPACE_INBOX_RESPONSES: directory, WORKSPACE_INBOX_TASK: 'task', WORKSPACE_INBOX_TAB: '', WORKSPACE_PI_PREVIEW_SOCKET: '', WORKSPACE_DELEGATION_ID: '',
    WORKSPACE_NOTIFY_ENDPOINT: '', WORKSPACE_NOTIFY_TOKEN: '' };
  const before = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  t.after(() => { for (const [key, value] of Object.entries(before)) if (value === undefined) delete process.env[key]; else process.env[key] = value; });
  Object.assign(process.env, env);

  async function install(name: string, conversation: string, worker = false) {
    process.env.WORKSPACE_DELEGATION_ID = worker ? name : '';
    process.env.WORKSPACE_PI_PREVIEW_SOCKET = join(profile, `${name}.sock`);
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    installResponsePreview({ on: (name, handler) => handlers.set(name, handler as (...args: unknown[]) => unknown),
      registerMarkdownTransformer() {}, registerEntryRenderer() {} });
    const ctx = { hasUI: true, sessionManager: { getSessionId: () => conversation, getSessionFile: () => join(profile, `${conversation}.jsonl`),
      getBranch: () => [{ type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'Assistant response text' }] } }] }, ui: { setStatus: assert.fail } };
    await handlers.get('session_start')?.({}, ctx);
    return {
      send: (text: string, source = 'interactive') => handlers.get('input')?.({ text, source }, ctx),
      settle: () => handlers.get('agent_settled')?.({}, ctx),
      close: () => handlers.get('session_shutdown')?.({ reason: 'quit' }),
    };
  }

  const lead = await install('lead', 'conversation');
  const worker = await install('worker', 'worker-conversation', true);
  const file = inboxFile(profile);
  const inbox = createInbox('/workspace', file, () => {});
  const source = createInboxConversations(directory, facts => inbox.reconcile('pi-conversations', facts));
  const items = async () => (await inbox.snapshot()).items;
  try {
    await lead.send('one two three four five six seven eight nine');
    await lead.settle();
    await worker.send('Worker request');
    await worker.settle();
    await source.ready;
    const legacy = 'a'.repeat(64) + '.json';
    await writeFile(join(directory, legacy), JSON.stringify({ markdown: 'Obsolete response copy' }));
    await until(async () => (await items()).length === 1 && !(await readdir(directory)).includes(legacy));
    const [first] = await items();
    assert.equal(first.title, 'one two three four five six seven eight…');
    assert.equal(first.conversationHref, 'workspace://pi/conversation/conversation');
    await inbox.moveToEnd(first);
    await inbox.change({ ...first, expected: first.disposition, disposition: { kind: 'snoozed', until: Date.now() + 5000 } });
    await inbox.change({ ...first, expected: (await items())[0].disposition, disposition: { kind: 'done' } });
    assert.equal((await items())[0].disposition.kind, 'done');
    await lead.send('An extension follow-up', 'extension');
    assert.equal((await items())[0].disposition.kind, 'done');
    await lead.send('Second human message');
    await until(async () => (await items()).length === 0);
    const promptAt = source.promptTimes.get('task');
    assert.ok(promptAt && promptAt > first.addedAt);
    await lead.settle();
    await until(async () => (await items()).length === 1);
    const [second] = await items();
    assert.equal(source.get('conversation')?.promptAt, promptAt);
    assert.equal(source.promptTimes.get('task'), promptAt);
    assert.equal(second.id, first.id);
    assert.notEqual(second.version, first.version);
    assert.equal(second.disposition.kind, 'active');
    assert.equal(second.title, 'Second human message');
    const [stored, ...more] = await readdir(directory);
    assert.deepEqual(more, []);
    const record = await readFile(join(directory, stored), 'utf8');
    assert.doesNotMatch(record, /markdown|Assistant response text|Second human message.*Second human message/);
    assert.equal(source.get('conversation')?.sessionFile, join(profile, 'conversation.jsonl'));
  } finally { source.close(); inbox.close(); await lead.close(); await worker.close(); }
});
