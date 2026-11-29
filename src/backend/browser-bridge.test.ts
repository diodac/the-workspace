import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { listenForBrowserActions } from '../electron/browser-bridge';

async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const directory = await mkdtemp(join(tmpdir(), 'browser-bridge-'));
  await chmod(directory, 0o700);
  t.after(() => rm(directory, { recursive: true, force: true }));
  return { directory, pi: join(directory, 'pi.sock'), browser: join(directory, 'browser.sock') };
}

async function exchange(path: string) {
  const socket = createConnection(path);
  socket.setEncoding('utf8');
  socket.setTimeout(2000, () => socket.destroy(new Error('Browser test timed out')));
  let response = '';
  socket.on('data', (chunk) => { response += chunk; });
  socket.once('connect', () => socket.end('{"action":"snapshot"}\n'));
  await once(socket, 'end');
  return JSON.parse(response);
}

test('Browser recovers a socket left by an exited host', async (t) => {
  const { pi, browser } = await fixture(t);
  const child = spawn(process.execPath, ['-e', `require('node:net').createServer().listen(process.argv[1], () => process.exit(0))`, browser], { stdio: 'ignore' });
  assert.deepEqual(await once(child, 'exit'), [0, null]);
  assert.ok((await lstat(browser)).isSocket());
  const close = await listenForBrowserActions(pi, async () => ({ text: 'Recovered' }));
  t.after(close);
  assert.deepEqual(await exchange(browser), { text: 'Recovered' });
});

test('Browser does not replace a live channel belonging to another host', async (t) => {
  const { pi, browser } = await fixture(t);
  const close = await listenForBrowserActions(pi, async () => ({ text: 'Original' }));
  t.after(close);
  const original = await lstat(browser);
  await assert.rejects(listenForBrowserActions(pi, async () => ({ text: 'Wrong host' })), /already has a browser channel/);
  assert.equal((await lstat(browser)).ino, original.ino);
  assert.deepEqual(await exchange(browser), { text: 'Original' });
});

test('Browser leaves a non-socket path untouched', async (t) => {
  const { pi, browser } = await fixture(t);
  await writeFile(browser, 'preserve');
  await assert.rejects(listenForBrowserActions(pi, async () => ({ text: 'No' })), /already has a browser channel/);
  assert.equal(await readFile(browser, 'utf8'), 'preserve');
});

test('Browser rejects a channel directory accessible by other users', async (t) => {
  const { directory, pi } = await fixture(t);
  await chmod(directory, 0o755);
  await assert.rejects(listenForBrowserActions(pi, async () => ({ text: 'No' })), /not private/);
});

test('Browser starts normally and can reconnect after a clean close', async (t) => {
  const { pi, browser } = await fixture(t);
  const close = await listenForBrowserActions(pi, async () => ({ text: 'First' }));
  assert.deepEqual(await exchange(browser), { text: 'First' });
  close();
  const next = await listenForBrowserActions(pi, async () => ({ text: 'Next' }));
  t.after(next);
  assert.deepEqual(await exchange(browser), { text: 'Next' });
});
