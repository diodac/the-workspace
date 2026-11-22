const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { mkdir, mkdtemp, realpath, rename, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const electron = require('electron');
const { _electron } = require('playwright');

const appDir = path.resolve(__dirname, '../..');
const exec = promisify(execFile);
const hcBinary = process.env.WORKSPACE_TEST_HC_BIN;
const piBinary = process.env.WORKSPACE_TEST_PI_BIN;

async function createFixture(root) {
  const scripts = path.join(root, '.agents/skills/the-workspace/scripts');
  const tools = path.join(root, 'tools');
  await Promise.all([scripts, tools, path.join(root, 'tasks/first'), path.join(root, 'tasks/second')].map((dir) => mkdir(dir, { recursive: true })));
  await writeFile(path.join(tools, 'run-with-node.sh'), 'printf "Fixture Node version notice\\n"; exec "$@"\n');
  await writeFile(path.join(scripts, 'task.mjs'), `
    import { resolve } from 'node:path';
    const tasks = [
      { id: 'first', title: 'First task', archived: false, tags: ['frontend'], error: null },
      { id: 'second', title: 'Second task', archived: false, error: null },
    ].map((task) => ({ ...task, path: resolve('../../../../tasks', task.id) }));
    const args = process.argv.slice(2);
    if (args.join(' ') === 'list --all --json') console.log(JSON.stringify({ tasks }));
    else if (args[0] === 'show' && args.length === 3 && args[2] === '--json') {
      const task = tasks.find(({ id }) => id === args[1]);
      if (!task) throw new Error('Missing task');
      console.log(JSON.stringify({ ...task, markdown: '# Briefing for ' + task.id + '\\n\\n**Read only.**' }));
    } else throw new Error('Unexpected CLI arguments');
  `);
}

test('the built app reads a workspace and keeps each task layout independent', { timeout: 30_000 }, async () => {
  const scratch = await mkdtemp(path.join(tmpdir(), 'workspace-desktop-'));
  const root = path.join(scratch, 'fixture workspace');
  const launch = () => _electron.launch({
    executablePath: electron,
    args: [appDir, `--user-data-dir=${path.join(scratch, 'profile')}`],
    env: { ...process.env, WORKSPACE_HC_BIN: path.join(scratch, 'missing-hc') },
  });
  let desktop;
  try {
    await createFixture(root);
    desktop = await launch();
    await desktop.evaluate(({ dialog }, fixture) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [fixture] });
    }, root);
    const page = await desktop.firstWindow();
    await page.getByRole('status').filter({ hasText: 'Backend ready' }).waitFor();
    assert.deepEqual(await page.evaluate(() => ({
      nodeRequire: typeof window.require,
      bridge: Object.keys(window.workspace).sort(),
    })), { nodeRequire: 'undefined', bridge: ['attachTerminal', 'chooseWorkspace', 'detachTerminal', 'endTerminal', 'getAgentActivity', 'getBackendStatus', 'onAgentActivityChanged', 'readTask', 'readTerminal', 'resizeTerminal', 'restoreWorkspace', 'writeTerminal'] });
    await assert.rejects(page.evaluate(() => window.workspace.readTask('/other', 'first')), /Invalid task or workspace selection/);

    const windowHandle = await desktop.browserWindow(page);
    const dashboard = page.getByRole('tab', { name: 'The Workspace' });
    const titleBar = page.locator('header').filter({ has: page.getByRole('tablist', { name: 'Workspace screens' }) });
    const openWorkspace = page.getByRole('button', { name: 'Open Workspace' });
    const theme = page.getByRole('combobox', { name: 'Theme' });
    const background = () => page.locator('#root > div').evaluate((element) => getComputedStyle(element).backgroundColor);
    assert.equal(await theme.inputValue(), 'system');
    await page.emulateMedia({ colorScheme: 'dark' });
    assert.equal(await background(), 'oklch(0.145 0 0)');
    await theme.selectOption('light');
    assert.equal(await background(), 'oklch(1 0 0)');
    await page.emulateMedia({ colorScheme: 'light' });
    await theme.selectOption('dark');
    assert.equal(await background(), 'oklch(0.145 0 0)');
    await page.reload();
    assert.equal(await theme.inputValue(), 'dark');
    await theme.selectOption('system');
    assert.equal(await background(), 'oklch(1 0 0)');
    assert.equal(await dashboard.getAttribute('aria-selected'), 'true');
    await openWorkspace.waitFor();
    const bar = await titleBar.boundingBox();
    const tab = await dashboard.boundingBox();
    const open = await openWorkspace.boundingBox();
    assert.equal(bar.y, 0);
    assert.ok(tab.y >= 0 && tab.y + tab.height <= bar.height);
    assert.ok(open.y >= bar.height);
    if (process.platform === 'darwin') {
      const { outer, content } = await windowHandle.evaluate((window) => ({ outer: window.getBounds(), content: window.getContentBounds() }));
      assert.equal(content.y, outer.y, 'Renderer should extend into the native title bar');
      assert.ok(tab.x >= 80, 'Dashboard tab should leave room for native window controls');
    }
    await openWorkspace.click();
    const tasks = page.getByRole('list', { name: 'Workspace tasks' });
    const first = tasks.getByRole('button', { name: /First task/ });
    await first.getByText('frontend', { exact: true }).waitFor();
    async function checkDashboardColumns(width, expected) {
      await windowHandle.evaluate((window, nextWidth) => window.setContentSize(nextWidth, 750), width);
      await page.waitForFunction(({ nextWidth, columns }) => {
        const grid = document.querySelector('ul[aria-label="Workspace tasks"]');
        return window.innerWidth === nextWidth && grid && getComputedStyle(grid).gridTemplateColumns.split(' ').length === columns;
      }, { nextWidth: width, columns: expected });
    }
    await checkDashboardColumns(820, 2);
    await checkDashboardColumns(1100, 3);
    await assert.rejects(page.evaluate((workspaceRoot) => window.workspace.readTask(workspaceRoot, '../first'), await realpath(root)), /Invalid task ID/);
    await first.click();
    const zones = page.getByRole('tabpanel').getByRole('region', { name: 'Zone', exact: true });
    await page.getByRole('heading', { name: 'Terminal', exact: true }).waitFor();
    assert.equal(await zones.count(), 1);
    await zones.first().getByRole('button', { name: 'Split side by side' }).click();
    assert.equal(await zones.count(), 2);
    await zones.nth(1).getByRole('button', { name: 'Add Briefing' }).click();
    await page.getByRole('heading', { name: 'Briefing for first' }).waitFor();
    await zones.nth(1).getByRole('button', { name: 'Split top and bottom' }).click();
    assert.equal(await zones.count(), 3);

    await dashboard.click();
    await tasks.getByRole('button', { name: /Second task/ }).click();
    await page.getByRole('heading', { name: 'Terminal', exact: true }).waitFor();
    assert.equal(await zones.count(), 1);
    await dashboard.click();
    await first.click();
    assert.equal(await page.getByRole('tab', { name: 'First task' }).count(), 1);
    await page.getByRole('heading', { name: 'Briefing for first' }).waitFor();
    assert.equal(await zones.count(), 3);

    await page.getByRole('button', { name: 'Close tab: Second task', exact: true }).click();
    assert.equal(await page.getByRole('tab', { name: 'Second task' }).count(), 0);
    assert.equal(await page.getByRole('tab', { name: 'First task' }).getAttribute('aria-selected'), 'true');
    await page.getByRole('tab', { name: 'First task' }).press('Delete');
    assert.equal(await dashboard.getAttribute('aria-selected'), 'true');
    assert.equal(await dashboard.evaluate((tab) => tab === document.activeElement), true);
    assert.equal(await page.getByRole('tablist').getByRole('button', { name: /^Close tab:/ }).count(), 0);
    await first.click();
    assert.equal(await zones.count(), 1);
    await page.getByRole('button', { name: 'Close tab: First task' }).click();
    assert.equal(await dashboard.getAttribute('aria-selected'), 'true');

    await first.click();
    await desktop.close();
    desktop = await launch();
    const restarted = await desktop.firstWindow();
    await restarted.getByRole('list', { name: 'Workspace tasks' }).getByRole('button', { name: /First task/ }).waitFor();
    assert.equal(await restarted.getByRole('tab').count(), 1, 'Task tabs should not be restored');

    await desktop.close();
    await rename(root, path.join(scratch, 'moved workspace'));
    desktop = await launch();
    const missing = await desktop.firstWindow();
    await missing.getByRole('alert').filter({ hasText: 'Could not reopen the last workspace' }).waitFor();
    assert.equal(await missing.getByRole('button', { name: 'Open Workspace' }).isEnabled(), true);
  } finally {
    try { await desktop?.close(); }
    finally { await rm(scratch, { recursive: true, force: true }); }
  }
});

test('Pi survives pane closure and Electron restart without losing its draft', { timeout: 40_000, skip: !hcBinary || !piBinary }, async () => {
  const scratch = await mkdtemp(path.join('/tmp', 'ws-hc-'));
  const root = path.join(scratch, 'workspace');
  const wrapper = path.join(scratch, 'pi-fixture');
  const stimulus = path.join(scratch, 'activity.txt');
  const extension = path.join(scratch, 'test-activity.ts');
  const env = { ...process.env, HC_SESSION: path.basename(scratch) };
  for (const key of ['HC_SOCKET', 'HC_TERMINAL_ID']) delete env[key];
  for (const key of ['CONFIG', 'DATA', 'STATE', 'CACHE']) env[`XDG_${key}_HOME`] = path.join(scratch, key.toLowerCase());
  env.XDG_RUNTIME_DIR = path.join(scratch, 'run');
  let desktop;
  let coreStarted = false;
  async function hc(...args) {
    return (await exec(hcBinary, args, { env, timeout: 8000 })).stdout;
  }
  const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
  try {
    await mkdir(env.XDG_RUNTIME_DIR, { mode: 0o700 });
    await createFixture(root);
    await writeFile(stimulus, '');
    await writeFile(extension, `
      import { readFileSync, watchFile } from 'node:fs';
      export default function(pi) {
        watchFile(${JSON.stringify(stimulus)}, { interval: 50, persistent: false }, () => {
          const [state, question, id] = readFileSync(${JSON.stringify(stimulus)}, 'utf8').split(' ');
          if (state !== '-') process.stdout.write('\\x1b]7501;state=' + state + '\\x1b\\\\');
          if (question !== '-') pi.events.emit('rpiv:ask-user:blocked', { active: question === 'open', toolCallId: id });
        });
      }
    `);
    await writeFile(wrapper, `#!/bin/sh\nexport PI_CODING_AGENT_DIR=${quote(path.join(scratch, 'pi-home'))}\nexec ${quote(piBinary)} --offline --no-approve --no-session --no-extensions --no-skills --no-themes --no-prompt-templates -e ${quote(extension)} "$@"\n`, { mode: 0o700 });
    const core = JSON.parse(await hc('server', 'start', '--json'));
    coreStarted = true;
    assert.equal(core.live, 0, 'The test must never run against a user core');
    const launch = () => _electron.launch({
      executablePath: electron,
      args: [appDir, `--user-data-dir=${path.join(scratch, 'profile')}`],
      env: { ...env, WORKSPACE_HC_BIN: hcBinary, WORKSPACE_PI_BIN: wrapper, SHELL: '/bin/sh' },
    });
    desktop = await launch();
    await desktop.evaluate(({ dialog }, fixture) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [fixture] });
    }, root);
    const page = await desktop.firstWindow();
    await page.getByRole('button', { name: 'Open Workspace' }).click();
    await page.getByRole('button', { name: /First task/ }).click();
    const zones = page.getByRole('tabpanel').getByRole('region', { name: 'Zone', exact: true });
    const pi = zones.filter({ has: page.getByRole('heading', { name: 'Terminal', exact: true }) });
    await pi.getByText('Attached', { exact: true }).waitFor();
    const inputs = page.getByRole('tabpanel').locator('[data-terminal-input]');
    const border = (zone) => zone.evaluate((element) => getComputedStyle(element).borderTopColor);
    async function expectTerminalFocus(input) {
      await page.waitForFunction((element) => document.activeElement === element, await input.elementHandle(), { timeout: 5_000 });
    }
    await expectTerminalFocus(inputs.first());
    const focusedBorder = await border(pi);
    await pi.getByRole('button', { name: 'Split side by side' }).click();
    await zones.nth(1).getByRole('button', { name: 'Open Shell' }).click();
    const shell = zones.filter({ has: page.getByRole('heading', { name: 'Shell', exact: true }) });
    await shell.getByText('Attached', { exact: true }).waitFor();
    const dashboard = page.getByRole('tab', { name: 'The Workspace' });
    const taskTab = page.getByRole('tab', { name: /^First task/ });
    await dashboard.click();
    await taskTab.click();
    await expectTerminalFocus(inputs.first());
    assert.equal(await border(pi), focusedBorder);
    assert.notEqual(await border(shell), focusedBorder);
    await inputs.nth(1).focus();
    assert.equal(await border(shell), focusedBorder);
    assert.notEqual(await border(pi), focusedBorder);
    await page.keyboard.type('n=42; printf "shell-test-%s\\n" "$n"');
    await page.keyboard.press('Enter');
    await shell.locator('.xterm-rows').getByText('shell-test-42', { exact: true }).waitFor();

    const cwd = await realpath(path.join(root, 'tasks/first'));
    async function activePi() {
      const { terminals } = JSON.parse(await hc('ls', '--json'));
      const details = await Promise.all(terminals.map(async ({ address }) => JSON.parse(await hc('get', address, '--json'))));
      const matches = details.filter(({ argv }) => argv[0] === wrapper);
      assert.equal(matches.length, 1);
      assert.ok(matches[0].pid);
      assert.equal(matches[0].cwd, cwd);
      return matches[0];
    }
    const piText = () => pi.locator('.xterm-rows').textContent({ timeout: 5000 });
    try { await pi.locator('.xterm-rows').getByText(/v\d+\.\d+\.\d+/).first().waitFor({ timeout: 5000 }); }
    catch (error) { throw new Error(`Pi screen: ${await piText()}`, { cause: error }); }
    const before = await activePi();
    await writeFile(stimulus, 'working open one');
    await taskTab.getByText('Agent working', { exact: true }).waitFor();
    await taskTab.getByText('Question awaiting an answer', { exact: true }).waitFor({ state: 'attached' });
    await pi.locator('.xterm-helper-textarea').focus();
    await page.keyboard.type('unsent draft for reattach');
    await pi.locator('.xterm-rows').getByText(/unsent draft for reattach/).waitFor();
    await pi.getByRole('button', { name: 'Close zone' }).click();
    assert.equal((await activePi()).pid, before.pid);
    await writeFile(stimulus, 'done - -');
    await dashboard.click();
    const taskCard = page.getByRole('list', { name: 'Workspace tasks' }).getByRole('button', { name: /^First task/ });
    await taskCard.getByText('Turn complete', { exact: true }).waitFor();
    await taskCard.getByText('Question awaiting an answer', { exact: true }).waitFor();
    await taskCard.click();
    await taskTab.getByText('Question awaiting an answer', { exact: true }).waitFor({ state: 'attached' });
    await writeFile(stimulus, '- close one');
    await taskTab.getByText('Question awaiting an answer', { exact: true }).waitFor({ state: 'detached' });
    await shell.getByRole('button', { name: 'Split top and bottom' }).click();
    await zones.nth(1).getByRole('button', { name: 'Open Pi terminal' }).click();
    await pi.getByText('Attached', { exact: true }).waitFor();
    await pi.locator('.xterm-rows').getByText(/unsent draft for reattach/).waitFor();
    const after = await activePi();
    assert.equal(after.address, before.address);
    assert.equal(after.pid, before.pid);
    assert.ok(after.cols > before.cols && after.rows < before.rows, 'Reattached Pi should adopt the new pane dimensions');
    page.once('dialog', (dialog) => dialog.accept());
    await shell.getByRole('button', { name: 'End session' }).click();
    await shell.getByText('Disconnected', { exact: true }).waitFor();
    assert.equal(JSON.parse(await hc('ls', '--json')).terminals.length, 1);
    await writeFile(stimulus, 'working open restart');
    await taskTab.getByText('Agent working', { exact: true }).waitFor({ state: 'attached' });
    await taskTab.getByText('Question awaiting an answer', { exact: true }).waitFor({ state: 'attached' });
    await desktop.close();
    desktop = undefined;
    assert.equal((await activePi()).pid, before.pid, 'Quitting Electron must not stop a herdr session');

    desktop = await launch();
    const reopened = await desktop.firstWindow();
    const restoredCard = reopened.getByRole('button', { name: /^First task/ });
    await restoredCard.getByText('Agent working', { exact: true }).waitFor();
    await restoredCard.getByText('Question awaiting an answer', { exact: true }).waitFor();
    assert.deepEqual(await reopened.getByRole('tab').allTextContents(), ['The Workspace']);
    assert.equal((await activePi()).pid, before.pid);
    await writeFile(stimulus, 'done - -');
    await restoredCard.getByText('Turn complete', { exact: true }).waitFor();
    assert.equal(await restoredCard.getByText('Question awaiting an answer', { exact: true }).isVisible(), true);
    await writeFile(stimulus, '- close restart');
    await restoredCard.getByText('Question awaiting an answer', { exact: true }).waitFor({ state: 'detached' });
    await restoredCard.click();
    const restoredPi = reopened.getByRole('region', { name: 'Zone', exact: true });
    await restoredPi.getByText('Attached', { exact: true }).waitFor();
    await restoredPi.locator('.xterm-rows').getByText(/unsent draft for reattach/).waitFor();
    const restored = await activePi();
    assert.equal(restored.address, before.address);
    assert.equal(restored.pid, before.pid);
    await reopened.getByRole('tab', { name: /^First task/ }).getByText('Turn complete', { exact: true }).waitFor({ state: 'attached' });

    reopened.once('dialog', (dialog) => dialog.accept());
    await restoredPi.getByRole('button', { name: 'End session' }).click();
    await restoredPi.getByText('Disconnected', { exact: true }).waitFor();
    const foreign = JSON.parse(await hc('run', '--bg', '--no-parent', '--cwd', cwd, '--json', '/bin/sh'));
    await restoredPi.getByRole('button', { name: 'Reconnect' }).click();
    await restoredPi.getByText('Attached', { exact: true }).waitFor();
    const replacement = await activePi();
    assert.notEqual(replacement.address, before.address);
    assert.notEqual(replacement.address, foreign.address);
  } finally {
    try { await desktop?.close(); }
    finally {
      try { if (coreStarted) await hc('server', 'stop', '--json'); }
      finally { await rm(scratch, { recursive: true, force: true }); }
    }
  }
});
