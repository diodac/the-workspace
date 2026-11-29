import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const script = join(import.meta.dirname, 'install-pi.mjs');
const quote = await readFile(join(import.meta.dirname, 'pi-extensions/quote-selection.ts'), 'utf8');
const fork = 'git:github.com/diodac/pi-mcp-adapter@workspace/mcp-apps';
const publicPackages = [
  'npm:pi-web-access@0.48.0',
  'npm:@juicesharp/rpiv-ask-user-question@2.16.0',
  'npm:@juicesharp/rpiv-todo@2.16.0',
  'npm:pi-image-paste@1.0.0',
];
const defaultPackages = [...publicPackages, fork];

async function fixture(t, version = '1.6.1') {
  const root = await mkdtemp(join(tmpdir(), 'workspace-install-pi-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const pi = join(root, 'test pi');
  const agent = join(root, 'Pi agent');
  const log = join(root, 'commands.log');
  await writeFile(pi, `#!/bin/sh
if [ "$1" = --version ]; then printf '%s\\n' "$WORKSPACE_TEST_PI_VERSION"; exit; fi
[ "$1" = install ] && [ "$3" = --no-approve ] && [ "$#" = 3 ] || exit 1
printf '%s\\n' "$2" >> "$WORKSPACE_TEST_PI_LOG"
`, { mode: 0o700 });
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: 'utf8', env: {
    ...process.env, WORKSPACE_PI_BIN: pi, PI_CODING_AGENT_DIR: agent, WORKSPACE_TEST_PI_LOG: log, WORKSPACE_TEST_PI_VERSION: version,
  } });
  const installs = async () => (await readFile(log, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return '';
  })).split('\n').filter(Boolean);
  return { root, agent, extension: join(agent, 'extensions/quote-selection.ts'), run, installs };
}

test('installs the quote, npm packages and Workspace adapter fork by default', async t => {
  const f = await fixture(t);
  const projectSettings = '{"packages":["./local-tools"]}\n';
  await mkdir(join(f.root, '.pi'));
  await writeFile(join(f.root, '.pi/settings.json'), projectSettings);
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(await f.installs(), defaultPackages);
  assert.equal(await readFile(f.extension, 'utf8'), quote);
  assert.equal(await readFile(join(f.root, '.pi/settings.json'), 'utf8'), projectSettings);
});

test('supports installing only the quote extension and is safe to repeat', async t => {
  const f = await fixture(t);
  assert.equal(f.run('--quote-only').status, 0);
  const second = f.run('--quote-only');
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /quote-selection is already installed/);
  assert.equal(await readFile(f.extension, 'utf8'), quote);
  assert.deepEqual(await f.installs(), []);
});

test('the previous --with-mcp-adapter flag still installs the default set', async t => {
  const f = await fixture(t);
  const result = f.run('--with-mcp-adapter');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(await f.installs(), defaultPackages);
});

test('keeps configured npm and Git adapters, including Git refs with slashes', async t => {
  const sources = ['npm:pi-mcp-adapter@7.0.1', fork, 'git:git@github.com:diodac/pi-mcp-adapter.git@workspace/mcp-apps'];
  for (const source of sources) {
    await t.test(source, async t => {
      const f = await fixture(t);
      await mkdir(f.agent, { recursive: true });
      const settings = JSON.stringify({ packages: [...publicPackages, { source, extensions: [] }] });
      await writeFile(join(f.agent, 'settings.json'), settings);
      const result = f.run();
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /Kept the configured pi-mcp-adapter package/);
      assert.deepEqual(await f.installs(), []);
      assert.equal(await readFile(join(f.agent, 'settings.json'), 'utf8'), settings);
    });
  }
});

test('keeps a customized quote, package filters, and an existing local MCP adapter', async t => {
  const f = await fixture(t);
  await mkdir(join(f.agent, 'extensions'), { recursive: true });
  const settings = JSON.stringify({ extensions: ['-builtin:mcp'], packages: [
    { source: 'npm:pi-web-access@0.47.0', extensions: [] }, '/path/to/pi-mcp-adapter',
  ] });
  await writeFile(join(f.agent, 'settings.json'), settings);
  await writeFile(f.extension, '// custom quote extension\n');
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Kept the existing file/);
  assert.match(result.stdout, /Kept the configured pi-mcp-adapter package/);
  assert.deepEqual(await f.installs(), publicPackages.slice(1));
  assert.equal(await readFile(join(f.agent, 'settings.json'), 'utf8'), settings);
  assert.equal(await readFile(f.extension, 'utf8'), '// custom quote extension\n');
});

test('fails before writing to an incompatible Pi installation', async t => {
  const f = await fixture(t, '1.6.0');
  const result = f.run();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Pi 1\.6\.1 or newer/);
  await assert.rejects(readFile(f.extension), { code: 'ENOENT' });
  assert.deepEqual(await f.installs(), []);
});
