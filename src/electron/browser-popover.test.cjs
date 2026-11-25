const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { createServer } = require('node:http');
const { mkdir, mkdtemp, realpath, rm, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { test } = require('node:test');
const { promisify } = require('node:util');
const { _electron } = require('playwright');
const electron = require('electron');

const appDir = path.resolve(__dirname, '../..');
const hcBinary = process.env.WORKSPACE_TEST_HC_BIN;
const screenshots = process.env.WORKSPACE_TEST_BROWSER_POPOVER_SCREENSHOTS;
const exec = promisify(execFile);

async function createWorkspace(root, piFixture) {
  const scripts = path.join(root, '.agents/skills/the-workspace/scripts');
  const task = path.join(root, 'tasks/share-preview');
  await Promise.all([scripts, task, path.join(root, 'tools')].map(dir => mkdir(dir, { recursive: true })));
  await writeFile(path.join(root, 'tools/run-with-node.sh'), 'exec "$@"\n');
  await writeFile(path.join(scripts, 'task.mjs'), `
    const task = ${JSON.stringify({ id: 'share-preview', title: 'Share preview', path: task, tags: [], archived: false, error: null })};
    if (process.argv[2] === 'list') console.log(JSON.stringify({ tasks: [task] }));
    else if (process.argv[2] === 'show') console.log(JSON.stringify({ ...task, markdown: '# Share preview' }));
    else throw new Error('Unexpected task command');
  `);
  // A local terminal stand-in keeps both Pi tabs attached without starting a model or agent.
  await writeFile(piFixture, '#!/bin/sh\nprintf "Local Pi terminal fixture\\n"\nwhile IFS= read -r line; do :; done\n', { mode: 0o700 });
}

async function waitForNativeVisibility(native, expected) {
  const visible = await native.evaluate(async (view, expected) => {
    const deadline = Date.now() + 3000;
    while (view.getVisible() !== expected && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    return view.getVisible();
  }, expected);
  assert.equal(visible, expected, `Native Browser visibility should be ${expected}`);
}

const isFocused = (locator) => locator.evaluate(node => node === document.activeElement);

async function clickAppMenu(desktop, id) {
  const deadline = Date.now() + 6000;
  do {
    const clicked = await desktop.evaluate(({ Menu, BrowserWindow }, id) => {
      const item = Menu.getApplicationMenu().getMenuItemById(id);
      if (!item?.enabled) return false;
      item.click({}, BrowserWindow.getAllWindows()[0], {});
      return true;
    }, id);
    if (clicked) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  } while (Date.now() < deadline);
  assert.fail(`Application menu item ${id} is not enabled`);
}

test('Browser share picker preserves keyboard, dismissal, placement and the native page', { timeout: 40_000, skip: !hcBinary }, async () => {
  const scratch = await realpath(await mkdtemp('/tmp/ws-browser-picker-'));
  const root = path.join(scratch, 'workspace');
  const piFixture = path.join(scratch, 'pi-fixture');
  const env = { ...process.env, HC_SESSION: path.basename(scratch), XDG_RUNTIME_DIR: path.join(scratch, 'run') };
  for (const key of ['HC_SOCKET', 'HC_TERMINAL_ID']) delete env[key];
  for (const key of ['CONFIG', 'DATA', 'STATE', 'CACHE']) env[`XDG_${key}_HOME`] = path.join(scratch, key.toLowerCase());
  const hc = async (...args) => JSON.parse((await exec(hcBinary, args, { env, timeout: 8000 })).stdout);
  let desktop;
  let coreStarted = false;
  let requests = 0;
  const site = createServer((request, response) => {
    if (request.url !== '/preview') { response.writeHead(404).end(); return; }
    requests++;
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><title>Local preview</title><label>Draft <input id="draft"></label>');
  });
  try {
    await createWorkspace(root, piFixture);
    await mkdir(env.XDG_RUNTIME_DIR, { mode: 0o700 });
    await new Promise((resolve, reject) => site.listen(0, '127.0.0.1', resolve).once('error', reject));
    const url = `http://127.0.0.1:${site.address().port}/preview`;
    const core = await hc('server', 'start', '--json');
    coreStarted = true;
    assert.equal(core.live, 0, 'Use only the isolated Herdr fixture');
    desktop = await _electron.launch({
      executablePath: electron,
      args: [appDir, `--user-data-dir=${path.join(scratch, 'profile')}`, '--workspace-hidden-test-window'],
      env: { ...env, WORKSPACE_HC_BIN: hcBinary, WORKSPACE_PI_BIN: piFixture },
    });
    const page = await desktop.firstWindow();
    page.setDefaultTimeout(6000);
    const window = await desktop.browserWindow(page);
    assert.deepEqual(await window.evaluate(view => ({ visible: view.isVisible(), focused: view.isFocused() })), { visible: false, focused: false });
    await desktop.evaluate(({ dialog }, root) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
    }, root);
    await clickAppMenu(desktop, 'open-workspace');
    await page.getByRole('button', { name: /^Share preview/ }).click();
    const zones = page.getByRole('region', { name: 'Zone', exact: true });
    const terminal = zones.first();
    await terminal.getByRole('button', { name: 'Add module' }).click();
    await page.getByRole('button', { name: 'Open Pi terminal', exact: true }).click();
    await terminal.getByRole('button', { name: 'Split side by side' }).click();
    const right = zones.nth(1);
    await right.getByRole('button', { name: 'Open Browser' }).click();
    const address = right.getByRole('textbox', { name: 'Browser address' });
    await address.fill(url);
    await address.press('Enter');
    await right.getByRole('tab', { name: 'Local preview', exact: true }).waitFor();
    const native = await window.evaluateHandle((view, url) => view.contentView.children.find(child => child.webContents?.getURL() === url), url);
    await native.evaluate(view => view.webContents.executeJavaScript('document.querySelector("#draft").value = "Unsaved draft"'));

    const trigger = right.getByRole('button', { name: 'Share with Pi' });
    const picker = page.getByRole('dialog', { name: 'Choose Pi terminal' });
    const choices = picker.getByRole('button', { name: 'share-preview', exact: true });
    await page.locator('button[aria-haspopup="dialog"]').and(trigger).waitFor();
    if (screenshots) await mkdir(screenshots, { recursive: true });
    for (const [size, width] of [['narrow', 664], ['wide', 1324]]) {
      await window.evaluate((view, width) => view.setContentSize(width, 650), width);
      await page.waitForFunction(width => innerWidth === width, width);
      for (const theme of ['light', 'dark']) {
        await clickAppMenu(desktop, `theme-${theme}`);
        await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
        await waitForNativeVisibility(native, true);
        const bounds = await native.evaluate(view => view.getBounds());
        await trigger.press('Enter');
        await picker.waitFor();
        assert.equal(await choices.count(), 2);
        assert.equal(await isFocused(choices.first()), true);
        await waitForNativeVisibility(native, false);

        const panel = await picker.boundingBox();
        const anchor = await trigger.boundingBox();
        assert.ok(Math.abs(panel.y - (anchor.y + anchor.height + 4)) < 1, 'Picker opens 4px below the trigger');
        assert.ok(Math.abs(panel.x + panel.width - (anchor.x + anchor.width)) < 1, 'Picker aligns to the end of the trigger');
        assert.ok(panel.x >= 8 && panel.x + panel.width <= width - 8, 'Picker stays within the viewport');
        if (screenshots) await page.screenshot({ path: path.join(screenshots, `${size}-${theme}-open.png`), animations: 'disabled', scale: 'css' });

        await page.keyboard.press('Tab');
        assert.equal(await isFocused(choices.last()), true);
        await page.keyboard.press('Escape');
        await picker.waitFor({ state: 'detached' });
        await page.waitForFunction(() => document.activeElement?.textContent.trim() === 'Share with Pi');
        await waitForNativeVisibility(native, true);
        assert.deepEqual(await native.evaluate(view => view.getBounds()), bounds);

        await trigger.click();
        await picker.waitFor();
        await waitForNativeVisibility(native, false);
        await address.click();
        await picker.waitFor({ state: 'detached' });
        assert.equal(await isFocused(address), true, 'Outside click keeps focus on the clicked field');
        await waitForNativeVisibility(native, true);
        assert.deepEqual(await native.evaluate(view => view.getBounds()), bounds);
        assert.equal(await native.evaluate(view => view.webContents.executeJavaScript('document.querySelector("#draft").value')), 'Unsaved draft');
        assert.equal(requests, 1, 'Dismissing the picker does not reload the page');
      }
    }
  } finally {
    try { await desktop?.close(); }
    finally {
      try { if (coreStarted) await hc('server', 'stop', '--json'); }
      finally {
        if (site.listening) await new Promise(resolve => site.close(resolve));
        await rm(scratch, { recursive: true, force: true });
      }
    }
  }
});
