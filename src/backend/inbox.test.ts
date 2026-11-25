import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createInbox, inboxFile, inboxKey } from './inbox';
import { createPiInboxSource, type PiInboxObservation } from './inbox-pi';
import type { InboxItem } from '../shared/inbox';

const question: PiInboxObservation = {
  source: { coreId: 'core', address: 't9', context: { kind: 'task', id: 'task' }, session: { kind: 'pi-session', key: 'a'.repeat(64) } },
  available: true, question: true, questionId: 'q1',
};
const noop = () => {};
const verifyTask = async (id: string) => assert.equal(id, 'task');
const done = { kind: 'done' } as const;
const active = { kind: 'active' } as const;
const change = (item: InboxItem, disposition: InboxItem['disposition']) => ({ id: item.id, version: item.version, expected: item.disposition, disposition });

test('persists personal decisions and source links in the profile, scoped to the workspace', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'workspace-inbox-test-'));
  let clock = 100;
  const inbox = createInbox('/workspace', inboxFile(profile), noop, () => clock);
  try {
    await assert.rejects(inbox.add({ title: 'Follow up', url: 'file:///tmp/note' }, verifyTask), /valid HTTP/);
    await inbox.add({ title: 'Review repo #42', url: 'https://github.com/test/repo/pull/42', taskId: 'task' }, verifyTask);
    await assert.rejects(inbox.add({ title: 'Review again', url: 'https://github.com/test/repo/pull/42' }, verifyTask), /already in Inbox/);
    const [link] = (await inbox.snapshot()).items;
    assert.equal(link.provider, 'github');
    assert.equal(link.title, 'Review repo #42');
    assert.equal(link.taskId, 'task');
    assert.deepEqual(await inbox.destination(link), { kind: 'web', url: 'https://github.com/test/repo/pull/42' });
    assert.deepEqual((await inbox.snapshot()).items[0].disposition, active);
    await inbox.change(change(link, { kind: 'snoozed', until: 1000 }));
    await assert.rejects(inbox.change(change(link, done)), /another view/);
    inbox.close();
    const reopened = createInbox('/workspace', inboxFile(profile), noop, () => clock);
    const other = createInbox('/elsewhere', inboxFile(profile), noop);
    try {
      assert.deepEqual((await reopened.snapshot()).items[0].disposition, { kind: 'snoozed', until: 1000 });
      assert.deepEqual((await other.snapshot()).items, []);
      clock = 1000;
      assert.deepEqual((await reopened.snapshot()).items[0].disposition, active);
    } finally { reopened.close(); other.close(); }
  } finally { inbox.close(); await rm(profile, { recursive: true, force: true }); }
});

test('older saved links without titles still open with a generated title', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'workspace-inbox-legacy-'));
  const store = inboxFile(profile);
  const url = 'https://github.com/test/repo/pull/42';
  const id = inboxKey('link', url);
  try {
    await store.save('/workspace', { format: 1, links: [{ id, version: id, title: '', addedAt: 100, url }], decisions: [] });
    const inbox = createInbox('/workspace', store, noop);
    try {
      const [item] = (await inbox.snapshot()).items;
      assert.equal(item.title, 'Review repo #42');
      assert.deepEqual(await inbox.destination(item), { kind: 'web', url });
    } finally { inbox.close(); }
  } finally { await rm(profile, { recursive: true, force: true }); }
});

test('manual cases need a title but no link, survive a profile reload and can be marked done', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'workspace-inbox-manual-'));
  const inbox = createInbox('/workspace', inboxFile(profile), noop);
  try {
    await assert.rejects(inbox.add({ title: '  ' }, verifyTask), /Enter a title/);
    await inbox.add({ title: '  Check the rollout  ', taskId: 'task' }, verifyTask);
    await inbox.add({ title: 'Check the rollout', url: '  ' }, verifyTask);
    const entries = (await inbox.snapshot()).items;
    const first = entries.find(item => item.taskId === 'task')!;
    const second = entries.find(item => item.taskId === undefined)!;
    assert.equal(first.title, 'Check the rollout');
    assert.equal(first.taskId, 'task');
    assert.equal(first.provider, 'manual');
    assert.notEqual(first.id, second.id);
    await assert.rejects(inbox.destination(first), /no source to open/);
    await inbox.change(change(first, done));
    inbox.close();
    const restored = createInbox('/workspace', inboxFile(profile), noop);
    try {
      assert.deepEqual((await restored.snapshot()).items.find(item => item.id === first.id)?.disposition, done);
    } finally { restored.close(); }
  } finally { inbox.close(); await rm(profile, { recursive: true, force: true }); }
});

test('Pi uses source identity and question occurrence independently of user decisions', async () => {
  const storage = inboxFile();
  const inbox = createInbox('/workspace', storage, noop);
  const pi = createPiInboxSource();
  inbox.reconcile('pi', pi([question]));
  const [original] = (await inbox.snapshot()).items;
  await inbox.change(change(original, done));
  inbox.reconcile('pi', pi([{ ...question, available: false, question: false }]));
  assert.equal((await inbox.snapshot()).items[0].stale, true);
  inbox.reconcile('pi', pi([question, { ...question, source: { ...question.source, address: 't10' } }]));
  assert.deepEqual((await inbox.snapshot()).items.map(item => item.disposition), [active, done]);
  inbox.close();
  const reopened = createInbox('/workspace', storage, noop);
  try {
    const restoredPi = createPiInboxSource();
    reopened.reconcile('pi', restoredPi([question]));
    assert.deepEqual((await reopened.snapshot()).items[0].disposition, done);
    reopened.reconcile('pi', restoredPi([{ ...question, questionId: 'q2' }]));
    const [fresh] = (await reopened.snapshot()).items;
    assert.equal(fresh.id, original.id);
    assert.notEqual(fresh.version, original.version);
    assert.deepEqual(fresh.disposition, active);
    assert.deepEqual(await reopened.destination(fresh), { kind: 'pi', source: question.source });
    await assert.rejects(reopened.change(change(original, done)), /no longer available/);
    reopened.reconcile('pi', restoredPi([{ ...question, question: false }]));
    assert.deepEqual((await reopened.snapshot()).items, []);
    assert.equal(reopened.piSource(fresh.id, fresh.version), undefined);
  } finally { reopened.close(); }
});

test('editing manually entered cases preserves identity, task, state and queue position', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'workspace-inbox-edit-'));
  const originalUrl = 'https://example.org/one';
  const pr = 'https://github.com/test/repo/pull/42';
  const inbox = createInbox('/workspace', inboxFile(profile), noop);
  try {
    await inbox.add({ title: 'Original', url: originalUrl, taskId: 'task' }, verifyTask);
    await inbox.add({ title: 'Review PR', url: pr }, verifyTask);
    const original = (await inbox.snapshot()).items.find(item => item.title === 'Original')!;
    await inbox.moveToEnd(original);
    await assert.rejects(inbox.edit({ ...original, title: 'Duplicate', url: pr }), /already in Inbox/);
    await assert.rejects(inbox.edit({ ...original, title: 'Invalid', url: 'file:///tmp/example' }), /valid HTTP/);
    const deadlineAt = 1_800_000_000_000;
    await assert.rejects(inbox.edit({ ...original, title: 'Invalid deadline', deadlineAt: -1 }), /valid deadline/);
    await inbox.edit({ id: original.id, version: original.version, title: 'Renamed', deadlineAt });
    await inbox.add({ title: 'Link reused', url: originalUrl }, verifyTask);
    const updated = (await inbox.snapshot()).items.at(-1)!;
    const { context: _context, ...expected } = original;
    assert.deepEqual(updated, { ...expected, title: 'Renamed', provider: 'manual', editable: {}, deadlineAt });
    await inbox.change(change(updated, done));
    const pi = createPiInboxSource();
    inbox.reconcile('pi', pi([question]));
    const piCase = (await inbox.snapshot()).items[0];
    await assert.rejects(inbox.edit({ ...piCase, title: 'Not editable' }), /Only manually added cases/);
    inbox.close();
    const restored = createInbox('/workspace', inboxFile(profile), noop);
    try {
      const existing = (await restored.snapshot()).items.find(item => item.id === original.id)!;
      assert.equal(existing.title, 'Renamed');
      assert.equal(existing.deadlineAt, deadlineAt);
      await restored.edit({ id: existing.id, version: existing.version, title: existing.title });
      assert.equal((await restored.snapshot()).items.find(item => item.id === original.id)?.deadlineAt, undefined);
      assert.deepEqual(existing.disposition, done);
      await restored.change(change(existing, active));
      assert.equal((await restored.snapshot()).items.at(-1)?.id, original.id);
    } finally { restored.close(); }
  } finally { inbox.close(); await rm(profile, { recursive: true, force: true }); }
});

test('moving an active case to the end persists the queue without changing its status', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'workspace-inbox-queue-'));
  let clock = 100;
  const inbox = createInbox('/workspace', inboxFile(profile), noop, () => ++clock);
  const pi = createPiInboxSource();
  try {
    await inbox.add({ title: 'First' }, verifyTask);
    await inbox.add({ title: 'Second' }, verifyTask);
    inbox.reconcile('pi', pi([question]));
    const [piCase, second, first] = (await inbox.snapshot()).items;
    await inbox.moveToEnd(piCase);
    await inbox.moveToEnd(second);
    await inbox.add({ title: 'New' }, verifyTask);
    const order = async (service: typeof inbox) => (await service.snapshot()).items.map(item => item.title);
    assert.deepEqual(await order(inbox), ['New', 'First', piCase.title, 'Second']);
    inbox.close();
    const restored = createInbox('/workspace', inboxFile(profile), noop, () => ++clock);
    try {
      restored.reconcile('pi', pi([question]));
      assert.deepEqual(await order(restored), ['New', 'First', piCase.title, 'Second']);
      await restored.moveToEnd(piCase);
      assert.deepEqual(await order(restored), ['New', 'First', 'Second', piCase.title]);
      restored.reconcile('pi', pi([{ ...question, questionId: 'q2' }]));
      assert.deepEqual(await order(restored), [piCase.title, 'New', 'First', 'Second']);
      await assert.rejects(restored.moveToEnd(piCase), /no longer available/);
      await restored.change(change(first, done));
      await assert.rejects(restored.moveToEnd(first), /Only cases that need attention/);
    } finally { restored.close(); }
  } finally { inbox.close(); await rm(profile, { recursive: true, force: true }); }
});

test('snoozed cases publish a wake without a new source event', async () => {
  let newest: InboxItem | undefined;
  const inbox = createInbox('/workspace', inboxFile(), snapshot => { newest = snapshot.items[0]; });
  try {
    await inbox.add({ title: 'Reply on Slack', url: 'https://app.slack.com/archives/a/p123' }, verifyTask);
    assert.equal(newest?.provider, 'slack');
    await inbox.change(change(newest!, { kind: 'snoozed', until: Date.now() + 40 }));
    assert.equal(newest?.disposition.kind, 'snoozed');
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.deepEqual(newest?.disposition, active);
  } finally { inbox.close(); }
});
