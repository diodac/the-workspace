const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { promisify } = require('node:util');
const electron = require('electron');
const { _electron } = require('playwright');
const hcBinary = process.env.WORKSPACE_TEST_HC_BIN;

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'workspace-herdr-startup-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const hc = join(root, 'hc');
  const report = join(root, 'startup.jsonl');
  const args = [join(__dirname, 'fixtures/herdr-startup.cjs'), `--user-data-dir=${join(root, 'profile')}`,
    '--workspace-hidden-test-window', '--workspace-test-check-herdr'];
  const env = { ...process.env, WORKSPACE_HC_BIN: hc, WORKSPACE_TEST_HERDR_REPORT: report,
    WORKSPACE_TEST_HERDR_QUIT: '0', WORKSPACE_TEST_HERDR_INSTALL_FIXTURE: '' };
  const readReport = async () => (await readFile(report, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  return { args, env, hc, readReport };
}

test('requires Herdr Core before opening any window and can retry after installation', { timeout: 15_000 }, async t => {
  const f = await fixture(t);
  const desktop = await _electron.launch({ executablePath: electron, args: f.args,
    env: { ...f.env, WORKSPACE_TEST_HERDR_INSTALL_FIXTURE: f.hc } });
  try {
    await (await desktop.firstWindow()).getByText('The Workspace', { exact: true }).first().waitFor();
    const [first, guide, second, ...rest] = await f.readReport();
    assert.match(first.message, /requires Herdr Core/);
    assert.match(first.detail, /was not found/);
    assert.deepEqual(first.buttons, ['Installation Guide', 'Check Again', 'Quit']);
    assert.equal(first.windows, 0);
    assert.deepEqual(guide, { url: 'https://github.com/herdrdev/herdr-core#install' });
    assert.deepEqual(second, first);
    assert.deepEqual(rest, []);
  } finally { await desktop.close(); }
});

test('starts without an installation prompt when real Herdr Core is installed', { skip: !hcBinary, timeout: 15_000 }, async t => {
  const f = await fixture(t);
  const desktop = await _electron.launch({ executablePath: electron, args: f.args, env: { ...f.env, WORKSPACE_HC_BIN: hcBinary } });
  try {
    await (await desktop.firstWindow()).getByText('The Workspace', { exact: true }).first().waitFor();
    await assert.rejects(f.readReport(), { code: 'ENOENT' });
  } finally { await desktop.close(); }
});

test('quits without opening the workspace when the hc executable is unusable', { timeout: 15_000 }, async t => {
  const f = await fixture(t);
  await writeFile(f.hc, '#!/bin/sh\nprintf "not Herdr Core\\n"\n', { mode: 0o700 });
  await promisify(execFile)(electron, f.args, { env: { ...f.env, WORKSPACE_TEST_HERDR_QUIT: '1' }, timeout: 10_000 });
  const [prompt, ...rest] = await f.readReport();
  assert.match(prompt.detail, /could not report a Herdr Core version/);
  assert.equal(prompt.windows, 0);
  assert.deepEqual(rest, []);
});
