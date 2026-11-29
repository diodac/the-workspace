import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createBrowserHistoryStore, readBrowserHistoryRoot } from '../electron/browser-history';
import { readBrowserToolAction } from '../shared/browser';

const alpha = '/workspaces/alpha';
const beta = '/workspaces/beta';
const day = 24 * 60 * 60 * 1000;

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'ws-browser-history-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let now = Date.UTC(2026, 0, 1);
  const store = () => createBrowserHistoryStore(directory, () => now);
  return { directory, store, advance: (ms: number) => { now += ms; } };
}

test('history stores only canonical origins and last-visit times per workspace', async t => {
  const { directory, store, advance } = await fixture(t);
  const history = store();
  assert.equal(await history.record(alpha, 'https://fixture-user:fixture-password@example.test'), false);
  assert.equal(await history.record(alpha, 'file:///path-to-omit'), false);
  assert.equal(await history.record(alpha, 'chrome://settings'), false);
  assert.equal(await history.record(alpha, 'https://example.test/path-to-omit?query-to-omit#fragment-to-omit'), true);
  advance(1);
  await history.record(alpha, 'http://localhost:3001/path-to-omit');
  await history.record(beta, 'http://localhost:3002/path-to-omit');
  advance(1);
  await history.record(alpha, 'https://EXAMPLE.TEST:443/another-path');
  const snapshot = await store().list(alpha);
  assert.deepEqual(snapshot.map(entry => entry.origin), ['https://example.test', 'http://localhost:3001']);
  assert.ok(snapshot[0].visitedAt > snapshot[1].visitedAt);
  assert.deepEqual((await store().list(beta)).map(entry => entry.origin), ['http://localhost:3002']);
  const files = await readdir(directory);
  assert.equal(files.length, 2);
  for (const file of files) {
    assert.match(file, /^[a-f0-9]{64}\.json$/);
    assert.doesNotMatch(await readFile(join(directory, file), 'utf8'), /omit|fixture|another-path|workspaces/);
    if (process.platform !== 'win32') assert.equal((await stat(join(directory, file))).mode & 0o777, 0o600);
  }
});

test('history caps entries, prunes expired data on read, and serializes clear against queued writes', async t => {
  const { directory, store, advance } = await fixture(t);
  const history = store();
  const writes = Array.from({ length: 205 }, (_, i) => history.record(alpha, `https://site-${i}.test`));
  await Promise.all(writes);
  const bounded = (await history.list(alpha)).map(entry => entry.origin);
  assert.equal(bounded.length, 200);
  assert.equal(bounded[0], 'https://site-204.test');
  assert.equal(bounded.at(-1), 'https://site-5.test');
  advance(30 * day);
  assert.deepEqual(await store().list(alpha), []);
  assert.deepEqual(await readdir(directory), [], 'Expired entries are also removed from the profile');

  const oldWrite = history.record(alpha, 'https://visited-before-clear.test');
  const otherWorkspace = history.record(beta, 'https://only-beta.test');
  const clear = history.clear(alpha);
  const readAfterClear = history.list(alpha);
  const newWrite = history.record(alpha, 'https://visited-after-clear.test');
  await Promise.all([oldWrite, otherWorkspace, clear, newWrite]);
  assert.deepEqual(await readAfterClear, []);
  assert.deepEqual((await store().list(alpha)).map(entry => entry.origin), ['https://visited-after-clear.test']);
  assert.deepEqual((await store().list(beta)).map(entry => entry.origin), ['https://only-beta.test']);
});

test('history ignores interrupted, malformed and oversized profile writes', async t => {
  const { directory, store } = await fixture(t);
  await store().record(alpha, 'https://previous.test');
  const [name] = await readdir(directory);
  const file = join(directory, name);
  await writeFile(`${file}.next`, '[{"origin":"https://unfinished.test"');
  assert.deepEqual((await store().list(alpha)).map(entry => entry.origin), ['https://previous.test']);
  assert.deepEqual(await readdir(directory), [name]);

  await writeFile(file, '[{"origin": "https://invalid.test/sensitive?data#more", "visitedAt": 1767225600000}, {"origin": "https://valid.test", "visitedAt": 1767225600000, "title": "sensitive"}]');
  assert.deepEqual((await store().list(alpha)).map(entry => entry.origin), ['https://valid.test']);
  assert.doesNotMatch(await readFile(file, 'utf8'), /invalid|sensitive/);
  for (const invalid of ['[{', 'x'.repeat(129 * 1024)]) {
    await writeFile(file, invalid);
    assert.deepEqual(await store().list(alpha), []);
  }
  assert.deepEqual(await readdir(directory), []);
});

test('history IPC requires the exact active root and is not a Browser Pi action', () => {
  assert.equal(readBrowserHistoryRoot(alpha, alpha), alpha);
  for (const requested of [beta, `${alpha}/`, '', null, [alpha], { root: alpha }]) {
    assert.throws(() => readBrowserHistoryRoot(alpha, requested), /Invalid Browser history workspace/);
  }
  assert.throws(() => readBrowserHistoryRoot(undefined, alpha), /Invalid Browser history workspace/);
  for (const action of ['history', 'clear-history']) assert.throws(() => readBrowserToolAction({ action }), /Invalid Workspace Browser action/);
});
