const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { mkdir, mkdtemp, realpath, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { test } = require('node:test');
const { promisify } = require('node:util');
const { _electron } = require('playwright');

const exec = promisify(execFile);
const bundle = process.env.WORKSPACE_TEST_MAC_APP;
const hc = process.env.WORKSPACE_TEST_HC_BIN;
const checkout = resolve(__dirname, '../..');

test('the signed macOS bundle is named The Workspace and reopens an existing profile', {
  skip: process.platform !== 'darwin' || !bundle || !hc, timeout: 30_000,
}, async t => {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), 'workspace-packaged-smoke-')));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const profile = join(scratch, 'existing-profile');
  const root = join(scratch, 'workspace');
  const cli = '.agents/skills/the-workspace/scripts/task.mjs';
  const env = { ...process.env, WORKSPACE_HC_BIN: hc };
  for (const key of ['THE_WORKSPACE_TASKS_DIR', 'WORK_SPACE_WORK_DIR', 'THE_WORKSPACE_REPOS_DIR', 'WORK_SPACE_REPOS_DIR']) delete env[key];
  const bundlePath = resolve(bundle);
  const plist = join(bundlePath, 'Contents/Info.plist');
  const plistValue = async key => (await exec('/usr/libexec/PlistBuddy', ['-c', `Print :${key}`, plist])).stdout.trim();
  assert.equal(await plistValue('CFBundleName'), 'The Workspace');
  assert.equal(await plistValue('CFBundleDisplayName'), 'The Workspace');
  assert.equal(await plistValue('CFBundleIdentifier'), 'io.github.diodac.the-workspace');
  await exec('codesign', ['--verify', '--deep', '--strict', bundlePath]);

  await exec(process.execPath, [join(checkout, 'tools/init-workspace.mjs'), root], { cwd: scratch, env });
  await exec(process.execPath, [cli, 'create', 'first-task', '--title', 'First task', '--goal', 'Verify packaged startup.'], { cwd: root, env });
  await mkdir(profile);
  await writeFile(join(profile, 'last-workspace.json'), JSON.stringify(root));
  const desktop = await _electron.launch({ executablePath: join(bundlePath, 'Contents/MacOS', await plistValue('CFBundleExecutable')),
    args: [`--user-data-dir=${profile}`], env });
  try {
    const page = await desktop.firstWindow();
    await page.getByText('First task', { exact: true }).waitFor({ timeout: 5000 });
    const runtime = await desktop.evaluate(({ app, Menu }) => ({
      packaged: app.isPackaged, name: app.getName(), profile: app.getPath('userData'),
      menu: Menu.getApplicationMenu().items[0].label,
    }));
    assert.deepEqual(runtime, { packaged: true, name: 'the-workspace-app', profile, menu: 'The Workspace' });
  } finally { await desktop.close(); }
});
