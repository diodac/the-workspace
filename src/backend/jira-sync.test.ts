import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JiraSyncUpdate, TaskSummary } from '../shared/desktop-api';
import { createJiraSync } from './jira-sync';
import type { JiraCredentials } from '../shared/jira-config';
import type { TagEdits } from './workspace-cli';

const site = 'https://example.atlassian.net';
const config: JiraCredentials = { site, email: 'person@example.test', apiToken: 'mock-token', tokenType: 'unscoped' };
const cloudId = 'f8b70cfe-d4f3-4f6a-9b7d-2e68a389ce30';
const task = (id: string, key: string, tags = ['status:To Do'], origin = site): TaskSummary => ({
  id, title: id, tags, archived: false, error: null, jiraLinks: [{ kind: 'Task', label: key, href: `${origin}/browse/${key}` }],
});
const statusResponse = (name: unknown) => Response.json({ fields: { status: { name } } });

function fixture(t: { after(fn: () => unknown): void }, initial: TaskSummary[], request: typeof fetch, delay?: number) {
  let credentials: JiraCredentials | undefined;
  const tasks = new Map(initial.map(item => [item.id, item]));
  const writes: [string, TagEdits][] = [];
  const updates: JiraSyncUpdate[] = [];
  let lists = 0;
  const sync = createJiraSync({ root: '/workspace', readCredentials: async () => credentials, request, delay,
    workspace: {
      async listTasks(root) { lists++; return { root, tasks: [...tasks.values()].map(item => ({ ...item })) }; },
      async readTask(_root, id) { return { ...tasks.get(id)!, markdown: '', directory: '' }; },
    },
    async writeStatus(id, reconcile) {
      const edits = await reconcile();
      if (!edits) return;
      writes.push([id, edits]);
      const current = tasks.get(id)!;
      return current.tags = [...current.tags.filter(tag => !edits.remove?.includes(tag)), ...(edits.add ?? [])];
    },
    publish: update => updates.push(update),
  });
  t.after(() => sync.close());
  const configure = (settings: JiraCredentials = config) => { credentials = settings; };
  return { tasks, writes, updates, configure, lists: () => lists, ...sync };
}

test('reads status once per primary Jira issue and only reconciles stale status tags', async (t) => {
  const current = task('current', 'APP-1', ['status:In Review']);
  const editable = task('editable', 'APP-1', ['pin', 'status:To Do', 'status:Open', 'priority:high']);
  const child = task('nested-task', 'APP-2', ['backend']);
  const archived = { ...task('archived', 'APP-3'), archived: true };
  const broken = { ...task('broken', 'APP-4'), error: 'Metadata error' };
  const epicOnly = { ...task('epic-only', 'APP-5'), jiraLinks: [{ ...task('epic-only', 'APP-5').jiraLinks![0], kind: 'Epic' as const }] };
  const elsewhere = task('other-site', 'APP-6', [], 'https://other.atlassian.net');
  const keys: string[] = [];
  let discoveries = 0;
  const f = fixture(t, [current, editable, child, archived, broken, epicOnly, elsewhere], async (input, options) => {
    const url = new URL(String(input));
    if (url.href === `${site}/_edge/tenant_info`) {
      discoveries++;
      assert.equal(options?.credentials, 'omit');
      assert.equal(options?.redirect, 'error');
      assert.equal(new Headers(options?.headers).has('authorization'), false);
      return Response.json({ cloudId });
    }
    assert.equal(url.origin, 'https://api.atlassian.com');
    assert.match(url.pathname, /^\/ex\/jira\/f8b70cfe-d4f3-4f6a-9b7d-2e68a389ce30\/rest\/api\/3\/issue\/APP-\d+$/);
    assert.equal(url.search, '?fields=status');
    assert.equal(options?.redirect, 'error');
    assert.equal(new Headers(options?.headers).get('authorization'), `Basic ${Buffer.from('person@example.test:mock-token').toString('base64')}`);
    const key = url.pathname.split('/').at(-1)!;
    keys.push(key);
    return statusResponse(key === 'APP-1' ? 'In Review' : 'Done');
  });
  await f.refresh();
  assert.equal(f.lists(), 0, 'absent config disables synchronization');
  assert.equal(f.snapshot().state, 'not-configured');
  assert.equal(f.snapshot().nextCheck, null);
  assert.equal(discoveries, 0);
  f.configure({ ...config, tokenType: 'scoped' });
  await f.refresh();
  assert.deepEqual(keys, ['APP-1', 'APP-2']);
  assert.deepEqual(f.writes, [
    ['editable', { add: ['status:In Review'], remove: ['status:To Do', 'status:Open'] }],
    ['nested-task', { add: ['status:Done'], remove: [] }],
  ]);
  assert.deepEqual(f.updates.at(-3), { root: '/workspace', kind: 'tags', id: 'editable', tags: ['pin', 'priority:high', 'status:In Review'] });
  const first = f.snapshot();
  assert.equal(first.state, 'ready');
  assert.deepEqual([first.issuesChecked, first.issuesFound, first.tasksUpdated], [2, 2, 2]);
  assert.equal(first.lastCheck, first.lastSuccess);
  assert.ok(first.nextCheck! > first.lastCheck!);
  await f.refresh();
  assert.equal(f.snapshot().tasksUpdated, 0);
  assert.equal(f.writes.length, 2, 'repeated cycles must not rewrite up-to-date tags');
  assert.equal(discoveries, 1, 'reuse successful discovery for the current site');
});

test('retries failed Cloud ID discovery without sending credentials or changing tags', async (t) => {
  let discoveries = 0;
  const f = fixture(t, [task('linked', 'APP-1')], async (input) => {
    if (String(input) === `${site}/_edge/tenant_info`) {
      return Response.json({ cloudId: ++discoveries === 1 ? '../other-site' : cloudId });
    }
    assert.equal(String(input), `https://api.atlassian.com/ex/jira/${cloudId}/rest/api/3/issue/APP-1?fields=status`);
    return statusResponse('Done');
  });
  f.configure({ ...config, tokenType: 'scoped' });
  await f.refresh();
  assert.deepEqual(f.writes, []);
  assert.match(JSON.stringify(f.updates), /Could not look up the Jira Cloud ID/);
  await f.refresh();
  assert.equal(discoveries, 2);
  assert.deepEqual(f.tasks.get('linked')?.tags, ['status:Done']);
});

test('leaves statuses intact on 404, malformed status and rate limits, and stops a throttled cycle', async (t) => {
  const keys: string[] = [];
  const f = await fixture(t, [1, 2, 3, 4].map(n => task(`task-${n}`, `APP-${n}`)), async (input) => {
    const url = new URL(String(input));
    assert.equal(url.origin, site);
    const key = url.pathname.split('/').at(-1)!;
    keys.push(key);
    if (key === 'APP-1') return new Response(null, { status: 404 });
    if (key === 'APP-2') return statusResponse('Invalid\nstatus');
    return new Response(null, { status: 429, headers: { 'Retry-After': '5' } });
  });
  await f.configure();
  await f.refresh();
  assert.deepEqual(keys, ['APP-1', 'APP-2', 'APP-3']);
  assert.deepEqual(f.writes, []);
  const status = f.snapshot();
  assert.equal(status.state, 'error');
  assert.deepEqual(status.errors, ['APP-1: Jira returned HTTP 404.', 'APP-2: Jira did not return a valid status.', 'APP-3: Jira returned HTTP 429.']);
  assert.equal(status.issuesFound, 4);
  assert.equal(status.issuesChecked, 0);
  assert.equal(status.lastSuccess, null);
  assert.ok(status.retryNotBefore! > status.lastCheck!);
  await f.refresh();
  assert.equal(f.snapshot(), status, 'manual refresh must not bypass Retry-After');
});

test('does not overwrite a relinked task and reconciles against the latest tags', async (t) => {
  const f = await fixture(t, [task('moved', 'APP-1'), task('edited', 'APP-1')], async () => {
    f.tasks.set('moved', task('moved', 'APP-2'));
    f.tasks.set('edited', task('edited', 'APP-1', ['new-manual-tag', 'status:Blocked']));
    return statusResponse('Done');
  });
  await f.configure();
  await f.refresh();
  assert.deepEqual(f.writes, [['edited', { add: ['status:Done'], remove: ['status:Blocked'] }]]);
  assert.deepEqual(f.tasks.get('edited')?.tags, ['new-manual-tag', 'status:Done']);
});

test('coalesces concurrent runs and cancels pending lookups on workspace close', async (t) => {
  let started!: (signal: AbortSignal) => void;
  const requestStarted = new Promise<AbortSignal>(resolve => { started = resolve; });
  const f = await fixture(t, [task('task', 'APP-1')], async (_input, options) => {
    const signal = options!.signal!;
    return new Promise(resolve => {
      signal.addEventListener('abort', () => resolve(statusResponse('Done')), { once: true });
      started(signal);
    });
  });
  await f.configure();
  const pending = f.refresh();
  assert.equal(f.refresh(), pending);
  const signal = await requestStarted;
  f.close();
  await pending;
  assert.equal(signal.aborted, true);
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.updates.map(update => update.kind === 'status' ? update.status.state : update.kind), ['checking']);
});

test('polls again after the configured delay and stops polling on close', { timeout: 3000 }, async (t) => {
  let polledAgain!: () => void;
  const secondPoll = new Promise<void>(resolve => { polledAgain = resolve; });
  let polls = 0;
  const f = await fixture(t, [task('task', 'APP-1')], async () => {
    if (++polls === 2) polledAgain();
    return statusResponse('In Review');
  }, 10);
  await f.configure();
  await f.refresh();
  // The production timer is unref'd so it cannot keep Electron alive.
  const keepAlive = setTimeout(() => {}, 2500);
  try { await secondPoll; }
  finally { clearTimeout(keepAlive); f.close(); }
  assert.equal(polls, 2);
});
