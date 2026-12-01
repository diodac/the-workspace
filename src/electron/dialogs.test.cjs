const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { mkdir, mkdtemp, realpath, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { _electron } = require('playwright');
const electron = require('electron');

const appDir = path.resolve(__dirname, '../..');
const screenshots = process.env.WORKSPACE_TEST_DIALOG_SCREENSHOTS;
const settings = { site: 'https://demo.atlassian.net', email: 'demo@example.test', tokenType: 'scoped' };

async function clickAppMenu(desktop, id) {
  await desktop.evaluate(async ({ Menu, BrowserWindow }, id) => {
    const deadline = Date.now() + 6000;
    do {
      const item = Menu.getApplicationMenu().getMenuItemById(id);
      if (item?.enabled) { item.click({}, BrowserWindow.getAllWindows()[0], {}); return; }
      await new Promise(resolve => setTimeout(resolve, 20));
    } while (Date.now() < deadline);
    throw new Error(`Application menu item ${id} is not enabled`);
  }, id);
}

async function renameFromMenu(desktop, tab, keyboard = false) {
  await desktop.evaluate(({ Menu }) => {
    // Select the real native menu item without showing an OS popup in a hidden window.
    const popup = Menu.prototype.popup;
    Menu.prototype.popup = function ({ window, callback }) {
      Menu.prototype.popup = popup;
      this.items.find(item => item.label === 'Rename Tab…').click({}, window, {});
      callback();
    };
  });
  if (keyboard) await tab.press('Shift+F10');
  else await tab.click({ button: 'right' });
}

async function withFixture(run) {
  const scratch = await realpath(await mkdtemp(path.join(tmpdir(), 'workspace-dialogs-')));
  const root = path.join(scratch, 'workspace');
  const scripts = path.join(root, '.agents/skills/the-workspace/scripts');
  const tools = path.join(root, 'tools');
  const taskPath = path.join(root, 'tasks/dialogs');
  let desktop;
  let requests = 0;
  const site = createServer((request, response) => {
    if (request.url !== '/preview') { response.writeHead(404).end(); return; }
    requests++;
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><title>Local preview</title><label>Draft <input id="draft"></label>');
  });
  try {
    await Promise.all([scripts, tools, taskPath].map(dir => mkdir(dir, { recursive: true })));
    await writeFile(path.join(tools, 'run-with-node.sh'), 'exec "$@"\n');
    await writeFile(path.join(scripts, 'task.mjs'), `
      const task = ${JSON.stringify({ id: 'dialogs', title: 'Dialog fixture', path: taskPath, tags: [], archived: false, error: null })};
      if (process.argv[2] === 'list') console.log(JSON.stringify({ tasks: [task] }));
      else if (process.argv[2] === 'show') console.log(JSON.stringify({ ...task, markdown: '# Dialog fixture' }));
      else throw new Error('Unexpected task command');
    `);
    await new Promise((resolve, reject) => site.listen(0, '127.0.0.1', resolve).once('error', reject));
    const url = `http://127.0.0.1:${site.address().port}/preview`;
    desktop = await _electron.launch({
      executablePath: electron,
      args: [appDir, `--user-data-dir=${path.join(scratch, 'profile')}`, '--workspace-hidden-test-window'],
      env: { ...process.env, WORKSPACE_HC_BIN: path.join(scratch, 'missing-hc') },
    });
    const page = await desktop.firstWindow();
    page.setDefaultTimeout(6000);
    const window = await desktop.browserWindow(page);
    assert.equal(await window.evaluate(view => view.isVisible()), false);
    await desktop.evaluate(({ dialog, ipcMain }, { root, settings }) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
      // Stub only settings requests: never access a real Keychain, Jira account or server.
      for (const channel of ['jira:settings', 'jira:save-settings', 'jira:remove-settings']) ipcMain.removeHandler(channel);
      ipcMain.handle('jira:settings', () => settings);
      ipcMain.handle('jira:save-settings', (_, credentials) => new Promise((resolve, reject) => {
        globalThis.lastDialogSave = credentials;
        globalThis.finishDialogSave = error => error ? reject(new Error(error)) : resolve(settings);
      }));
      ipcMain.handle('jira:remove-settings', () => new Promise(resolve => { globalThis.finishDialogRemove = resolve; }));
    }, { root, settings });
    await clickAppMenu(desktop, 'open-workspace');
    await page.getByRole('button', { name: /^Dialog fixture/ }).click();
    const left = page.getByRole('region', { name: 'Zone', exact: true }).first();
    await left.getByRole('button', { name: 'Split side by side' }).click();
    const right = page.getByRole('region', { name: 'Zone', exact: true }).nth(1);
    // A hidden test window exercises ordinary placement, not foreground-only popup placement.
    await right.getByRole('button', { name: 'Open Browser for Pi', exact: true }).click();
    const address = right.getByRole('combobox', { name: 'Browser address' });
    await address.fill(url);
    await address.press('Enter');
    const tab = right.getByRole('tab', { name: 'Local preview', exact: true });
    await tab.waitFor();
    const native = await window.evaluateHandle((view, url) => view.contentView.children.find(child => child.webContents?.getURL() === url), url);
    await native.evaluate(view => view.webContents.executeJavaScript('document.querySelector("#draft").value = "Unsaved draft"'));
    const expectNative = async visible => {
      const bounds = visible ? await right.locator('[data-browser-surface]').evaluate(node => {
        const { left, top, right, bottom } = node.getBoundingClientRect();
        const x = Math.round(left), y = Math.round(top);
        return { x, y, width: Math.round(right) - x, height: Math.round(bottom) - y };
      }) : null;
      const actual = await native.evaluate(async (view, { visible, bounds }) => {
        const deadline = Date.now() + 3000;
        const read = () => ({ visible: view.getVisible(), bounds: bounds && view.getBounds() });
        let actual = read();
        while ((actual.visible !== visible || (bounds && Object.keys(bounds).some(key => bounds[key] !== actual.bounds[key]))) && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 20));
          actual = read();
        }
        return actual;
      }, { visible, bounds });
      assert.deepEqual(actual, { visible, bounds }, 'The native view is hidden or back in its renderer slot');
      if (visible) {
        assert.equal(await native.evaluate(view => view.webContents.executeJavaScript('document.querySelector("#draft").value')), 'Unsaved draft');
        assert.equal(requests, 1, 'The native page is not reloaded');
      }
    };
    await expectNative(true);
    await run({ desktop, page, window, right, address, tab, expectNative });
  } finally {
    try { await desktop?.close(); }
    finally {
      if (site.listening) await new Promise(resolve => site.close(resolve));
      await rm(scratch, { recursive: true, force: true });
    }
  }
}

const focused = locator => locator.and(locator.page().locator(':focus')).waitFor();

test('dialog geometry and native Browser visibility in both themes and widths', { timeout: 40_000 }, () => withFixture(async ({ desktop, page, window, tab, expectNative }) => {
  if (screenshots) await mkdir(screenshots, { recursive: true });
  const rename = page.getByRole('dialog', { name: 'Rename tab' });
  const jira = page.getByRole('dialog', { name: 'Jira Cloud' });
  for (const [size, width] of [['narrow', 664], ['wide', 1324]]) {
    await window.evaluate((view, width) => view.setContentSize(width, 650), width);
    await page.waitForFunction(width => innerWidth === width, width);
    for (const theme of ['light', 'dark']) {
      await clickAppMenu(desktop, `theme-${theme}`);
      await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
      for (const [name, dialog, expectedWidth, expectedHeight, open] of [
        ['rename', rename, 384, 166, () => renameFromMenu(desktop, tab, true)],
        ['jira', jira, 480, 470, () => clickAppMenu(desktop, 'open-settings')],
      ]) {
        await expectNative(true);
        await open();
        await dialog.waitFor();
        await expectNative(false);
        if (name === 'jira') await dialog.getByRole('button', { name: 'Disconnect Jira' }).waitFor();
        const box = await dialog.boundingBox();
        assert.ok(Math.abs(box.width - expectedWidth) < 1, `${name} dialog keeps its width`);
        assert.ok(Math.abs(box.height - expectedHeight) < 1, `${name} dialog keeps its height (got ${box.height}px)`);
        assert.ok(Math.abs(box.x + box.width / 2 - width / 2) < 1, `${name} dialog stays centered`);
        assert.ok(Math.abs(box.y + box.height / 2 - 325) < 1, `${name} dialog stays centered vertically`);
        if (screenshots) await page.screenshot({ path: path.join(screenshots, `${size}-${theme}-${name}.png`), animations: 'disabled', scale: 'css' });
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
        await expectNative(true);
      }
    }
  }
}));

test('dialogs preserve validation, focus and dismissal, including a pending Jira action', { timeout: 35_000 }, () => withFixture(async ({ desktop, page, right, address, tab, expectNative }) => {
  const rename = page.getByRole('dialog', { name: 'Rename tab' });
  const name = rename.getByRole('textbox', { name: 'Tab name' });
  await address.focus();
  await renameFromMenu(desktop, tab);
  await focused(name);
  assert.deepEqual(await name.evaluate(input => [input.selectionStart, input.selectionEnd]), [0, 'Local preview'.length]);
  await name.fill('   ');
  assert.equal(await rename.getByRole('button', { name: 'Save name' }).isDisabled(), true);
  await page.mouse.click(30, 200);
  await rename.waitFor();
  await page.keyboard.press('Escape');
  await rename.waitFor({ state: 'hidden' });
  await focused(tab);
  await renameFromMenu(desktop, tab, true);
  await name.fill('  Local research  ');
  await name.press('Enter');
  const renamed = right.getByRole('tab', { name: 'Local research', exact: true });
  await focused(renamed);
  await renameFromMenu(desktop, renamed, true);
  await rename.getByRole('button', { name: 'Use default name' }).click();
  await focused(tab);
  await expectNative(true);

  const jira = page.getByRole('dialog', { name: 'Jira Cloud' });
  const cancel = jira.getByRole('button', { name: 'Cancel' });
  const save = jira.getByRole('button', { name: 'Save Jira settings' });
  const token = jira.getByLabel('API token', { exact: true });
  const site = jira.getByLabel('Jira site URL');
  await address.focus();
  await clickAppMenu(desktop, 'open-settings');
  await focused(cancel);
  const inboxSettings = jira.getByRole('button', { name: 'Inbox', exact: true });
  await page.keyboard.press('Tab');
  await focused(inboxSettings);
  await page.keyboard.press('Tab');
  await focused(site);
  await page.keyboard.press('Shift+Tab');
  await focused(inboxSettings);
  await page.keyboard.press('Shift+Tab');
  await focused(cancel);
  assert.equal(await save.isDisabled(), true);
  await site.fill('not a url');
  await token.fill('fake-token');
  await save.click();
  assert.equal(await site.evaluate(input => input.validity.typeMismatch), true);
  assert.equal(await desktop.evaluate(() => globalThis.lastDialogSave), undefined);
  await site.fill(settings.site);
  await save.click();
  const working = jira.getByRole('button', { name: 'Working…' });
  await working.waitFor();
  assert.equal(await cancel.isDisabled(), true);
  assert.equal(await site.isDisabled(), true);
  await expectNative(false);
  await page.keyboard.press('Escape');
  await page.mouse.click(30, 200);
  await jira.waitFor();
  assert.deepEqual(await desktop.evaluate(() => globalThis.lastDialogSave), { ...settings, apiToken: 'fake-token' });
  await desktop.evaluate(() => globalThis.finishDialogSave('Fixture failure'));
  await jira.getByRole('alert').filter({ hasText: 'Fixture failure' }).waitFor();
  assert.equal(await token.inputValue(), '');
  await token.fill('retry-token');
  await save.click();
  await working.waitFor();
  await desktop.evaluate(() => globalThis.finishDialogSave());
  await jira.waitFor({ state: 'hidden' });
  await focused(address);
  await expectNative(true);

  await clickAppMenu(desktop, 'open-settings');
  await focused(cancel);
  await page.keyboard.press('Escape');
  await jira.waitFor({ state: 'hidden' });
  await focused(address);
  await clickAppMenu(desktop, 'open-settings');
  await cancel.click();
  await jira.waitFor({ state: 'hidden' });
  await focused(address);
  await clickAppMenu(desktop, 'open-settings');
  await jira.getByRole('button', { name: 'Disconnect Jira' }).click();
  await working.waitFor();
  await page.keyboard.press('Escape');
  await jira.waitFor();
  await desktop.evaluate(() => globalThis.finishDialogRemove());
  await jira.waitFor({ state: 'hidden' });
  await focused(address);
  await expectNative(true);
}));
