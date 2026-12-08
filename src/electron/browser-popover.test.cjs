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
const taskId = 'share-preview';

async function createWorkspace(root, piFixture) {
  const scripts = path.join(root, '.agents/skills/the-workspace/scripts');
  const task = path.join(root, 'tasks', taskId);
  await Promise.all([scripts, task, path.join(root, 'tools')].map(dir => mkdir(dir, { recursive: true })));
  await writeFile(path.join(root, 'tools/run-with-node.sh'), 'exec "$@"\n');
  await writeFile(path.join(scripts, 'task.mjs'), `
    const task = ${JSON.stringify({ id: taskId, title: 'Share preview', path: task, tags: [], archived: false, error: null })};
    if (process.argv[2] === 'list') console.log(JSON.stringify({ tasks: [task] }));
    else if (process.argv[2] === 'show') console.log(JSON.stringify({ ...task, markdown: '# Share preview' }));
    else throw new Error('Unexpected task command');
  `);
  // A local terminal stand-in keeps both Pi tabs attached without starting a model or agent.
  await writeFile(piFixture, '#!/bin/sh\nprintf "Local Pi terminal fixture\\n"\nwhile IFS= read -r line; do :; done\n', { mode: 0o700 });
}

async function seedTaskLayout(page, root, url) {
  await page.evaluate(({ root, taskId, url }) => {
    const firstPi = { id: crypto.randomUUID(), value: 'pi' };
    const secondPi = { id: crypto.randomUUID(), value: 'pi' };
    const browser = { id: crypto.randomUUID(), value: 'browser' };
    const key = `workspace-task-layout:v1:${JSON.stringify([root, taskId, false])}`;
    localStorage.setItem(key, JSON.stringify({
      tree: {
        kind: 'split', id: crypto.randomUUID(), direction: 'side-by-side', ratio: 0.5,
        first: { kind: 'zone', id: crypto.randomUUID(), modules: [firstPi, secondPi], activeId: firstPi.id },
        second: { kind: 'zone', id: crypto.randomUUID(), modules: [browser], activeId: browser.id },
      },
      browserUrls: { [browser.id]: url },
    }));
  }, { root, taskId, url });
}

async function waitForNativeSurface(native, visible, bounds) {
  const actual = await native.evaluate(async (view, { visible, bounds }) => {
    const deadline = Date.now() + 3000;
    const read = () => ({ visible: view.getVisible(), ...(bounds && { bounds: view.getBounds() }) });
    let actual = read();
    while (Date.now() < deadline && (actual.visible !== visible || (bounds && Object.keys(bounds).some(key => actual.bounds[key] !== bounds[key])))) {
      await new Promise(resolve => setTimeout(resolve, 20));
      actual = read();
    }
    return actual;
  }, { visible, bounds });
  assert.deepEqual(actual, { visible, ...(bounds && { bounds }) }, 'Native Browser surface should match the expected placement');
}

function surfaceBounds(surface) {
  return surface.evaluate(node => {
    const rect = node.getBoundingClientRect();
    const x = Math.round(rect.left);
    const y = Math.round(rect.top);
    return { x, y, width: Math.round(rect.right) - x, height: Math.round(rect.bottom) - y };
  });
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
    const task = page.getByRole('button', { name: /^Share preview/ });
    await task.waitFor();
    // Restoring the fixture avoids dismissing the unrelated Add module menu when Pi attaches and takes focus.
    await seedTaskLayout(page, root, url);
    await task.click();
    await page.locator('.xterm-helper-textarea:focus').waitFor({ state: 'attached' });
    const right = page.getByRole('region', { name: 'Zone', exact: true }).nth(1);
    const address = right.getByRole('combobox', { name: 'Browser address' });
    const surface = right.locator('[data-browser-surface]');
    await right.getByRole('tab', { name: 'Local preview', exact: true }).waitFor();
    const native = await window.evaluateHandle((view, url) => view.contentView.children.find(child => child.webContents?.getURL() === url), url);
    await native.evaluate(view => view.webContents.executeJavaScript('document.querySelector("#draft").value = "Unsaved draft"'));

    const trigger = right.getByRole('button', { name: 'Share with Pi' });
    const picker = page.getByRole('dialog', { name: 'Choose Pi terminal' });
    const choices = picker.getByRole('button', { name: taskId, exact: true });
    const piTabs = page.getByRole('tab', { name: taskId, exact: true });
    const highlighted = page.locator('[data-referenced]');
    await page.locator('button[aria-haspopup="dialog"]:enabled').and(trigger).waitFor();
    if (screenshots) await mkdir(screenshots, { recursive: true });
    for (const [size, width] of [['narrow', 664], ['wide', 1324]]) {
      await window.evaluate((view, width) => view.setContentSize(width, 650), width);
      await page.waitForFunction(width => innerWidth === width, width);
      const beforePeek = await surfaceBounds(surface);
      await waitForNativeSurface(native, true, beforePeek);
      await page.mouse.move(2, beforePeek.y + 8);
      const sidebar = page.getByRole('complementary', { name: 'Workspace Inbox' });
      await sidebar.waitFor();
      assert.deepEqual(await surfaceBounds(surface), beforePeek);
      if (size === 'narrow') await waitForNativeSurface(native, false);
      else await waitForNativeSurface(native, true, beforePeek);
      await page.mouse.move(width - 10, beforePeek.y + 8);
      await sidebar.waitFor({ state: 'hidden' });
      await waitForNativeSurface(native, true, beforePeek);
      for (const theme of ['light', 'dark']) {
        await clickAppMenu(desktop, `theme-${theme}`);
        await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
        // Wait for the resized renderer bounds to reach the native view over IPC.
        const bounds = await surfaceBounds(surface);
        await waitForNativeSurface(native, true, bounds);
        await trigger.press('Enter');
        await picker.waitFor();
        assert.equal(await trigger.getAttribute('aria-controls'), await picker.getAttribute('id'));
        assert.deepEqual(await choices.allTextContents(), [taskId, taskId]);
        await choices.first().and(page.locator(':focus')).waitFor();
        await piTabs.first().and(highlighted).waitFor();
        await waitForNativeSurface(native, false);

        const panel = await picker.boundingBox();
        const anchor = await trigger.boundingBox();
        assert.ok(Math.abs(panel.y - (anchor.y + anchor.height + 4)) < 1, 'Picker opens 4px below the trigger');
        assert.ok(Math.abs(panel.x + panel.width - (anchor.x + anchor.width)) < 1, 'Picker aligns to the end of the trigger');
        assert.ok(panel.x >= 8 && panel.x + panel.width <= width - 8, 'Picker stays within the viewport');
        if (screenshots) await page.screenshot({ path: path.join(screenshots, `${size}-${theme}-open.png`), animations: 'disabled', scale: 'css' });

        await page.keyboard.press('Tab');
        assert.equal(await isFocused(choices.last()), true);
        await piTabs.last().and(highlighted).waitFor();
        await page.keyboard.press('Escape');
        await picker.waitFor({ state: 'detached' });
        await trigger.and(page.locator(':focus')).waitFor();
        await waitForNativeSurface(native, true, bounds);

        await trigger.click();
        await picker.waitFor();
        await waitForNativeSurface(native, false);
        await address.click();
        await picker.waitFor({ state: 'detached' });
        assert.equal(await isFocused(address), true, 'Outside click keeps focus on the clicked field');
        await waitForNativeSurface(native, true, bounds);
        assert.equal(await native.evaluate(view => view.webContents.executeJavaScript('document.querySelector("#draft").value')), 'Unsaved draft');
        assert.equal(requests, 1, 'Dismissing the picker does not reload the page');
      }
    }
    await trigger.click();
    await picker.waitFor();
    await waitForNativeSurface(native, false);
    await choices.last().click();
    const stop = right.getByRole('button', { name: 'Stop sharing', exact: true });
    await stop.waitFor();
    await waitForNativeSurface(native, true, await surfaceBounds(surface));
    await stop.click();
    await trigger.and(page.locator(':enabled')).waitFor();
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

test('Browser toolbar restores stalled pages, recovers and navigates history with accessible icons', { timeout: 65_000 }, async () => {
  const scratch = await realpath(await mkdtemp('/tmp/ws-browser-navigation-'));
  const root = path.join(scratch, 'workspace');
  let desktop;
  let requests = 0;
  const site = createServer((request, response) => {
    if (request.url === '/favicon.ico') { response.writeHead(204).end(); return; }
    if (request.url === '/slow') return;
    requests++;
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><title>Page ${request.url}</title><a href="/second">Next</a>`);
  });
  try {
    await createWorkspace(root, path.join(scratch, 'pi-fixture'));
    await new Promise((resolve, reject) => site.listen(0, '127.0.0.1', resolve).once('error', reject));
    const origin = `http://127.0.0.1:${site.address().port}`;
    desktop = await _electron.launch({
      executablePath: electron,
      args: [appDir, `--user-data-dir=${path.join(scratch, 'profile')}`, '--workspace-hidden-test-window'],
      env: { ...process.env, WORKSPACE_HC_BIN: path.join(scratch, 'missing-hc') },
    });
    const page = await desktop.firstWindow();
    page.setDefaultTimeout(6000);
    await desktop.evaluate(({ dialog }, root) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
    }, root);
    await clickAppMenu(desktop, 'open-workspace');
    await page.getByRole('button', { name: /^Share preview/ }).waitFor();
    await page.evaluate(({ root, taskId, url }) => {
      const browser = { id: crypto.randomUUID(), value: 'browser' };
      localStorage.setItem(`workspace-task-layout:v1:${JSON.stringify([root, taskId, false])}`, JSON.stringify({
        tree: { kind: 'zone', id: crypto.randomUUID(), modules: [browser], activeId: browser.id },
        browserUrls: { [browser.id]: url },
      }));
    }, { root, taskId, url: `${origin}/slow` });
    await page.getByRole('button', { name: /^Share preview/ }).click();
    const right = page.getByRole('region', { name: 'Zone', exact: true });
    await right.getByRole('button', { name: 'Stop loading', exact: true }).waitFor();
    await right.getByRole('alert').waitFor({ timeout: 35_000 });
    assert.match(await right.getByRole('alert').textContent(), /too long to load/);
    const address = right.getByRole('combobox', { name: 'Browser address' });
    const back = right.getByRole('button', { name: 'Back', exact: true });
    const forward = right.getByRole('button', { name: 'Forward', exact: true });
    const go = right.getByRole('button', { name: 'Go', exact: true });
    const reload = right.getByRole('button', { name: 'Reload', exact: true });
    for (const button of [back, forward, go, reload]) {
      assert.equal(await button.textContent(), '');
      assert.equal(await button.locator('svg').count(), 1);
    }
    assert.equal(await back.isDisabled(), true);
    assert.equal(await forward.isDisabled(), true);
    assert.equal(await reload.isEnabled(), true, 'A failed initial load can be retried');
    await reload.click();
    await right.getByRole('button', { name: 'Stop loading', exact: true }).click();
    await address.fill(`${origin}/first`);
    await go.click();
    await right.getByRole('tab', { name: 'Page /first', exact: true }).waitFor();
    assert.equal(await back.isDisabled(), true);
    const window = await desktop.browserWindow(page);
    const native = await window.evaluateHandle((window, url) => window.contentView.children.find(view => view.webContents?.getURL() === url), `${origin}/first`);
    // Link navigation and same-document history must update the toolbar too.
    await page.waitForFunction(() => document.querySelector('[aria-label="Reload"]:enabled'));
    await native.evaluate(view => view.webContents.executeJavaScript('document.querySelector("a").click()', true));
    await right.getByRole('tab', { name: 'Page /second', exact: true }).waitFor();
    await back.click();
    await right.getByRole('tab', { name: 'Page /first', exact: true }).waitFor();
    assert.equal(await address.inputValue(), `${origin}/first`);
    assert.equal(await back.isDisabled(), true);
    await forward.click();
    await right.getByRole('tab', { name: 'Page /second', exact: true }).waitFor();
    assert.equal(await forward.isDisabled(), true);
    await native.evaluate(view => view.webContents.executeJavaScript('history.pushState({}, "", "#section")', true));
    await page.waitForFunction(url => document.querySelector('[aria-label="Browser address"]').value === url, `${origin}/second#section`);
    await back.click();
    await page.waitForFunction(url => document.querySelector('[aria-label="Browser address"]').value === url, `${origin}/second`);
    await address.fill(`${origin}/third`);
    await address.press('Enter');
    await right.getByRole('tab', { name: 'Page /third', exact: true }).waitFor();
    assert.equal(await forward.isDisabled(), true, 'New navigation discards forward history');
    const beforeReload = requests;
    await reload.click();
    await page.waitForFunction(() => document.querySelector('[aria-label="Reload"]:enabled'));
    assert.ok(requests > beforeReload);
    assert.equal(await address.inputValue(), `${origin}/third`);

    await address.fill(`${origin}/slow`);
    await go.click();
    const stop = right.getByRole('button', { name: 'Stop loading', exact: true });
    await stop.waitFor();
    assert.equal(await go.isEnabled(), true, 'Loading must not block submitting another address');
    await stop.click();
    await reload.waitFor();
    await address.fill(`${origin}/slow`);
    await go.click();
    await stop.waitFor();
    await address.fill(`${origin}/recovered`);
    await go.click();
    await right.getByRole('tab', { name: 'Page /recovered', exact: true }).waitFor();
    assert.equal(await right.getByRole('alert').count(), 0, 'Cancelled requests must not overwrite the new navigation');
  } finally {
    try { await desktop?.close(); }
    finally {
      if (site.listening) await new Promise(resolve => site.close(resolve));
      await rm(scratch, { recursive: true, force: true });
    }
  }
});
