const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const { mkdir, mkdtemp, readFile, realpath, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { promisify } = require('node:util');
const { _electron } = require('playwright');
const electron = require('electron');

const exec = promisify(execFile);
const appDir = path.resolve(__dirname, '../..');
const hcBinary = process.env.WORKSPACE_TEST_HC_BIN;
const screenshots = process.env.WORKSPACE_TEST_SCREEN_TABS_SCREENSHOTS;
const taskId = 'screen-fixture';
const taskTitle = 'Screen fixture';
const general = (...titles) => titles.map(title => ({ kind: 'general', id: randomUUID(), title }));

async function clickAppMenu(desktop, id) {
  await desktop.evaluate(async ({ Menu, BrowserWindow }, id) => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const item = Menu.getApplicationMenu().getMenuItemById(id);
      if (item?.enabled) {
        item.click({}, BrowserWindow.getAllWindows()[0], {});
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error(`Application menu item ${id} is not enabled`);
  }, id);
}

async function openFixture(t, tabs, { terminal = false } = {}) {
  // Keep the opt-in Herdr socket path short on Unix.
  const scratch = await realpath(await mkdtemp(path.join(terminal && process.platform !== 'win32' ? '/tmp' : tmpdir(), 'ws-screen-tabs-')));
  const root = path.join(scratch, 'workspace');
  const scripts = path.join(root, '.agents/skills/the-workspace/scripts');
  const stateDir = path.join(root, '.the-workspace/app');
  const taskPath = path.join(root, 'tasks', taskId);
  const piFixture = path.join(scratch, 'pi-fixture');
  const env = { ...process.env, HC_SESSION: path.basename(scratch), XDG_RUNTIME_DIR: path.join(scratch, 'run') };
  for (const key of ['HC_SOCKET', 'HC_TERMINAL_ID', 'HC_TERMINAL_SOCKET']) delete env[key];
  for (const key of ['CONFIG', 'DATA', 'STATE', 'CACHE']) env[`XDG_${key}_HOME`] = path.join(scratch, key.toLowerCase());
  const hc = async (...args) => JSON.parse((await exec(hcBinary, args, { env, timeout: 8000 })).stdout);
  let desktop;
  let coreStarted = false;
  t.after(async () => {
    try { await desktop?.close(); }
    finally {
      try { if (coreStarted) await hc('server', 'stop', '--json'); }
      finally { await rm(scratch, { recursive: true, force: true }); }
    }
  });
  await Promise.all([scripts, taskPath, stateDir, path.join(root, 'tools')].map(dir => mkdir(dir, { recursive: true })));
  await writeFile(path.join(root, 'tools/run-with-node.sh'), 'exec "$@"\n');
  await writeFile(path.join(scripts, 'task.mjs'), `
    const task = ${JSON.stringify({ id: taskId, title: taskTitle, path: taskPath, tags: [], archived: false, error: null })};
    if (process.argv[2] === 'list') console.log(JSON.stringify({ tasks: [task] }));
    else if (process.argv[2] === 'show') console.log(JSON.stringify({ ...task, markdown: '# ${taskTitle}' }));
    else throw new Error('Unexpected task command');
  `);
  await writeFile(path.join(stateDir, 'open-tabs.json'), JSON.stringify({ version: 2, tabs, selectedTab: null }));
  if (terminal) {
    await mkdir(env.XDG_RUNTIME_DIR, { mode: 0o700 });
    await writeFile(piFixture, '#!/bin/sh\nprintf "Local terminal PID %s\\n" "$$"\nwhile IFS= read -r line; do :; done\n', { mode: 0o700 });
    const core = await hc('server', 'start', '--json');
    coreStarted = true;
    assert.equal(core.live, 0, 'Use only the isolated Herdr fixture');
  }
  desktop = await _electron.launch({
    executablePath: electron,
    args: [appDir, `--user-data-dir=${path.join(scratch, 'profile')}`, '--workspace-hidden-test-window'],
    env: { ...env, WORKSPACE_HC_BIN: terminal ? hcBinary : path.join(scratch, 'missing-hc'), WORKSPACE_PI_BIN: piFixture },
  });
  const page = await desktop.firstWindow();
  page.setDefaultTimeout(6000);
  await desktop.evaluate(({ dialog, Menu }, root) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
    // The window stays hidden: record the native menu without showing an OS popup.
    Menu.prototype.popup = function ({ x, y, callback }) {
      globalThis.screenTabMenu = { x, y, labels: this.items.map(item => item.label) };
      const choice = globalThis.screenTabMenuChoice;
      globalThis.screenTabMenuChoice = undefined;
      this.items.find(item => item.label === choice)?.click();
      callback();
    };
  }, root);
  await clickAppMenu(desktop, 'open-workspace');
  const list = page.getByRole('tablist', { name: 'Workspace screens' });
  await page.getByRole('searchbox', { name: 'Find tasks' }).waitFor();
  const window = await desktop.browserWindow(page);
  const resize = async (width, height) => {
    await window.evaluate((view, size) => view.setContentSize(...size), [width, height]);
    await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
  };
  return { desktop, page, root, list, window, resize, hc, tab: name => list.getByRole('tab', { name, exact: true }) };
}

async function expectFocus(locator) {
  await locator.and(locator.page().locator(':focus')).waitFor();
}

async function panelFor(tab) {
  const id = await tab.getAttribute('aria-controls');
  return tab.page().locator(`[id="${id}"]`);
}

test('screen tabs occupy a separate row below the draggable title bar in both themes and widths', { timeout: 30_000 }, async t => {
  const { desktop, page, list, resize, tab } = await openFixture(t, general('Planning', 'Release checklist', 'Notes'));
  const bar = page.locator('.window-titlebar');
  const row = page.locator('.screen-tabbar');
  const dashboard = tab('The Workspace');
  const panel = await panelFor(dashboard);
  const planning = tab('Planning');
  const close = list.getByRole('button', { name: 'Close tab: Release checklist', exact: true });
  const create = row.getByRole('button', { name: 'New general tab', exact: true });
  const inbox = bar.getByRole('button', { name: 'Pin Inbox', exact: true });
  const alerts = bar.getByRole('button', { name: 'Agent alerts', exact: true });
  assert.equal(await inbox.count(), 1);
  assert.equal(await alerts.count(), 1);
  assert.equal(await bar.getByRole('tablist').count(), 0);
  assert.equal(await list.getByRole('button', { name: 'New general tab', exact: true }).count(), 0);
  assert.equal(await bar.locator('..').getAttribute('data-slot'), 'tabs');
  assert.equal(await list.getAttribute('data-slot'), 'tabs-list');
  assert.equal(await dashboard.getAttribute('data-slot'), 'tabs-trigger');
  assert.equal(await panel.getAttribute('data-slot'), 'tabs-content');
  assert.equal(await create.getAttribute('data-slot'), 'button');
  assert.equal(await close.getAttribute('data-slot'), 'button');
  if (screenshots) await mkdir(screenshots, { recursive: true });
  for (const [width, height] of [[1100, 750], [664, 600]]) {
    await resize(width, height);
    for (const theme of ['light', 'dark']) {
      await clickAppMenu(desktop, `theme-${theme}`);
      await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
      const header = await bar.boundingBox();
      const tabs = await row.boundingBox();
      const active = await dashboard.boundingBox();
      const add = await create.boundingBox();
      assert.equal(header.height, 40);
      const inboxButton = await inbox.boundingBox();
      const alertButton = await alerts.boundingBox();
      assert.equal(alertButton.x, inboxButton.x + inboxButton.width, 'The notification bell sits beside Inbox on the left');
      assert.equal(alertButton.y + alertButton.height / 2, header.y + header.height / 2, 'The bell is centered in the title bar');
      assert.equal(tabs.y, header.y + header.height);
      assert.equal(tabs.y + tabs.height, (await panel.boundingBox()).y);
      assert.equal(active.x, tabs.x + 8, 'Dashboard starts the row at its left inset');
      assert.equal(active.y, tabs.y, 'The active tab reaches the title bar separator');
      assert.equal(active.height, tabs.height, 'The active tab fills the row and meets its view');
      const next = await planning.boundingBox();
      const third = await tab('Release checklist').boundingBox();
      assert.equal(next.x, active.x + active.width, 'The dashboard and the next tab share an edge');
      assert.equal(third.x, next.x + next.width, 'Adjacent closable tabs have no gap');
      assert.equal(add.x + add.width, tabs.x + tabs.width - 8, 'Add stays at the right inset');
      assert.equal(add.width, 42);
      assert.equal(add.height, tabs.height);
      for (const element of [dashboard.locator('svg'), planning.getByText('Planning'), close, create.locator('svg')]) {
        const { y, height } = await element.boundingBox();
        assert.equal(y + height / 2, tabs.y + tabs.height / 2, 'Tab bar items are centered vertically');
      }
      const appearance = el => {
        const { backgroundColor, borderTopWidth, borderBottomWidth, boxShadow } = getComputedStyle(el);
        return { backgroundColor, borderTopWidth, borderBottomWidth, boxShadow };
      };
      const titlebarStyle = await bar.evaluate(appearance);
      const rowStyle = await row.evaluate(appearance);
      const activeStyle = await dashboard.evaluate(appearance);
      const viewBackground = await page.locator('.h-screen.bg-background').evaluate(el => getComputedStyle(el).backgroundColor);
      assert.notEqual(titlebarStyle.boxShadow, 'none');
      assert.equal(rowStyle.boxShadow, titlebarStyle.boxShadow, 'Both separators use the same color');
      assert.equal(rowStyle.backgroundColor, titlebarStyle.backgroundColor);
      assert.notEqual(rowStyle.backgroundColor, viewBackground);
      assert.equal(activeStyle.backgroundColor, viewBackground);
      assert.equal(activeStyle.borderTopWidth, '0px', 'Only the title bar draws the upper divider');
      assert.equal(activeStyle.borderBottomWidth, '0px', 'No divider between the active tab and its view');
      assert.equal(await dashboard.getAttribute('draggable'), 'false');
      assert.equal(await planning.getAttribute('draggable'), 'true');
      if (process.platform === 'darwin') {
        assert.equal(await bar.evaluate(el => getComputedStyle(el).webkitAppRegion), 'drag');
        assert.equal(await list.evaluate(el => getComputedStyle(el).webkitAppRegion), 'no-drag');
      }
      if (screenshots) await page.screenshot({ path: path.join(screenshots, `${theme}-${width}x${height}.png`),
        clip: { x: tabs.x, y: header.y, width: tabs.width, height: tabs.y + tabs.height - header.y + 16 }, animations: 'disabled', scale: 'css' });
    }
  }
  await alerts.click();
  const alertsMenu = page.getByRole('dialog', { name: 'Agent alerts', exact: true });
  assert.equal(await alertsMenu.getAttribute('data-align'), 'start');
});

test('screen tabs keep manual activation, close focus, context menu, overflow and drag reorder', { timeout: 30_000 }, async t => {
  const titles = ['Planning draft', 'Release checklist', 'Notes and scratchpad', 'Architecture decisions', 'Integration checklist',
    'Local development notes', 'Production rollout checklist', 'End of the tab list'];
  const { desktop, page, list, resize, tab } = await openFixture(t, general(...titles));
  const dashboard = tab('The Workspace');
  const first = tab(titles[0]);
  const second = tab(titles[1]);
  const last = tab(titles.at(-1));
  const close = name => list.getByRole('button', { name: `Close tab: ${name}`, exact: true });
  const selected = name => list.getByRole('tab', { name, exact: true, selected: true });
  const order = () => list.getByRole('tab').allTextContents();
  assert.equal(await close('The Workspace').count(), 0);
  await dashboard.press('Delete');
  await selected('The Workspace').waitFor();
  await dashboard.press('ArrowRight');
  await expectFocus(first);
  await selected('The Workspace').waitFor();
  await page.keyboard.press('Enter');
  await selected(titles[0]).waitFor();
  await page.keyboard.press('ArrowRight');
  await expectFocus(second);
  await selected(titles[0]).waitFor();
  await page.keyboard.press('Space');
  await selected(titles[1]).waitFor();

  await second.press('Shift+F10');
  const keyboardMenu = await desktop.evaluate(() => globalThis.screenTabMenu);
  assert.ok(keyboardMenu.labels.includes('Rename Tab…'));
  await second.click({ button: 'right' });
  const mouseMenu = await desktop.evaluate(() => globalThis.screenTabMenu);
  assert.deepEqual(mouseMenu.labels, keyboardMenu.labels);
  assert.ok(mouseMenu.y < keyboardMenu.y, 'Keyboard opens the menu below the trigger, mouse opens it at the pointer');

  await second.press('Alt+ArrowLeft');
  assert.deepEqual((await order()).slice(0, 3), ['The Workspace', titles[1], titles[0]]);
  await second.press('Alt+ArrowLeft');
  assert.deepEqual((await order()).slice(0, 3), ['The Workspace', titles[1], titles[0]]);
  // Send a real Chromium drag; assert the insertion marker before releasing the mouse.
  const from = await second.boundingBox();
  const to = await first.boundingBox();
  await page.mouse.move(from.x + 15, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width * 0.65, to.y + to.height / 2, { steps: 8 });
  await page.mouse.move(to.x + to.width * 0.7, to.y + to.height / 2);
  await first.locator('..').and(page.locator('[data-drop="after"]')).waitFor();
  await page.mouse.up();
  assert.deepEqual((await order()).slice(0, 3), ['The Workspace', titles[0], titles[1]]);
  assert.equal(await list.locator('[data-drop]').count(), 0);

  assert.equal(await close(titles[0]).evaluate(el => el.previousElementSibling.getAttribute('role')), 'tab');
  await close(titles[0]).click();
  await expectFocus(second);
  await second.press('Delete');
  await selected('The Workspace').waitFor();
  await expectFocus(dashboard);

  const create = page.getByRole('button', { name: 'New general tab', exact: true });
  for (const action of [close(titles[2]), create]) {
    await action.focus();
    assert.equal(await action.evaluate(el => {
      const style = getComputedStyle(el);
      return el.matches(':focus-visible') && style.outlineStyle === 'solid' && style.outlineWidth === '2px';
    }), true);
  }
  await create.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'New general tab' });
  await expectFocus(dialog.getByLabel('Tab name'));
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  await resize(664, 600);
  await list.evaluate(el => { el.scrollLeft = 0; });
  const addBeforeScroll = await create.boundingBox();
  await dashboard.press('End');
  await expectFocus(last);
  await page.waitForFunction(el => el.scrollLeft > 0, await list.elementHandle());
  assert.deepEqual(await create.boundingBox(), addBeforeScroll, 'Add stays fixed while the tabs scroll');
  await create.click({ trial: true });
  await selected('The Workspace').waitFor();
  await page.keyboard.press('Home');
  await expectFocus(dashboard);
  await page.waitForFunction(el => el.scrollLeft === 0, await list.elementHandle());
});

test('screen tab color picker stays near its tab, follows the theme and persists per workspace', { timeout: 30_000 }, async t => {
  const [planning, ...others] = general('Planning', 'Release checklist', 'Notes and scratchpad', 'End of the tab list');
  const { desktop, page, root, list, resize, tab } = await openFixture(t, [{ kind: 'task', id: taskId }, planning, ...others]);
  const dashboard = tab('The Workspace');
  const task = list.getByRole('tab').and(page.getByTitle(taskId, { exact: true }));
  const plan = tab(planning.title);
  const last = tab(others.at(-1).title);
  const picker = title => page.getByRole('dialog', { name: `Set tab color: ${title}`, exact: true });
  const chooseColorMenu = () => desktop.evaluate(() => { globalThis.screenTabMenuChoice = 'Set Tab Color…'; });
  const openPicker = async (target, title, keyboard = false) => {
    await chooseColorMenu();
    if (keyboard) await target.press('Shift+F10');
    else await target.click({ button: 'right' });
    const popover = picker(title);
    await popover.waitFor();
    await popover.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
    return popover;
  };
  const changeTheme = async theme => {
    await clickAppMenu(desktop, `theme-${theme}`);
    await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
  };
  const gradient = tab => tab.evaluate(el => getComputedStyle(el).backgroundImage);
  const stableColors = async expected => {
    const file = path.join(root, '.the-workspace/app/open-tabs.json');
    const deadline = Date.now() + 3000;
    for (;;) {
      const saved = JSON.parse(await readFile(file, 'utf8'));
      if (JSON.stringify(saved.colors ?? {}) === JSON.stringify(expected)) return;
      if (Date.now() >= deadline) assert.deepEqual(saved.colors, expected);
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  };

  await resize(664, 600);
  const edgePicker = await openPicker(last, others.at(-1).title);
  const edgeBounds = await edgePicker.boundingBox();
  const lastBounds = await last.boundingBox();
  assert.ok(edgeBounds.x + edgeBounds.width <= 664 - 7, 'The palette stays inside the window');
  assert.ok(Math.abs(edgeBounds.y - lastBounds.y - lastBounds.height) < 10, 'The palette opens just below the tab');
  assert.ok(edgeBounds.x + edgeBounds.width > lastBounds.x && edgeBounds.x < lastBounds.x + lastBounds.width);
  await page.keyboard.press('Escape');
  await edgePicker.waitFor({ state: 'hidden' });
  await expectFocus(last);
  assert.equal(await gradient(last), 'none');

  await changeTheme('light');
  const planPicker = await openPicker(plan, planning.title, true);
  assert.equal(await dashboard.getAttribute('aria-selected'), 'true', 'Opening a palette does not activate its tab');
  const swatches = planPicker.getByRole('group', { name: 'Tailwind colors' }).getByRole('button');
  assert.equal(await swatches.count(), 26);
  const swatchColors = await swatches.evaluateAll(els => els.map(el => getComputedStyle(el).backgroundColor));
  assert.equal(new Set(swatchColors).size, 26, 'Every palette color resolves to a distinct nontransparent token');
  assert.ok(swatchColors.every(color => color !== 'rgba(0, 0, 0, 0)'));
  await planPicker.getByRole('button', { name: 'Sky', exact: true }).click();
  await planPicker.waitFor({ state: 'hidden' });
  await expectFocus(plan);
  const light = await gradient(plan);
  assert.match(light, /linear-gradient\(.*4px, .* 80%\)/);
  await changeTheme('dark');
  assert.notEqual(await gradient(plan), light);
  assert.equal(await plan.getAttribute('data-tab-color'), 'sky');

  const taskPicker = await openPicker(task, taskTitle);
  assert.deepEqual((await desktop.evaluate(() => globalThis.screenTabMenu)).labels, ['Set Tab Color…']);
  await taskPicker.getByRole('button', { name: 'Amber', exact: true }).click();
  await taskPicker.waitFor({ state: 'hidden' });
  await list.getByRole('button', { name: `Close tab: ${taskTitle}`, exact: true }).click();
  await task.waitFor({ state: 'detached' });
  const dashPicker = await openPicker(dashboard, 'The Workspace');
  await dashPicker.getByRole('button', { name: 'Emerald', exact: true }).click();
  await stableColors({ [`general:${planning.id}`]: 'sky', [`task:${taskId}`]: 'amber', dashboard: 'emerald' });

  await page.reload();
  await page.getByRole('searchbox', { name: 'Find tasks' }).waitFor();
  assert.equal(await dashboard.getAttribute('data-tab-color'), 'emerald');
  assert.equal(await plan.getAttribute('data-tab-color'), 'sky');
  await page.getByRole('button', { name: taskTitle, exact: true }).click();
  assert.equal(await task.getAttribute('data-tab-color'), 'amber', 'The color remains when a task is reopened');
  const restored = await openPicker(plan, planning.title);
  await expectFocus(restored.getByRole('button', { name: 'Sky', pressed: true }));
  await restored.getByRole('button', { name: 'No color' }).click();
  await restored.waitFor({ state: 'hidden' });
  assert.equal(await gradient(plan), 'none');
  await stableColors({ [`task:${taskId}`]: 'amber', dashboard: 'emerald' });
});

test('switching screen tabs retains the xterm and native Browser page', { timeout: 30_000, skip: !hcBinary }, async t => {
  let visits = 0;
  const site = createServer((request, response) => {
    if (request.url !== '/preview') { response.writeHead(404).end(); return; }
    visits++;
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><title>Screen preview</title><label>Draft <input id="draft"></label>');
  });
  await new Promise((resolve, reject) => site.listen(0, '127.0.0.1', resolve).once('error', reject));
  t.after(() => { site.close(); });
  const url = `http://127.0.0.1:${site.address().port}/preview`;
  const { page, window, root, list, tab, hc } = await openFixture(t, [{ kind: 'task', id: taskId }], { terminal: true });
  await page.evaluate(({ root, taskId, url }) => {
    const zone = value => {
      const id = crypto.randomUUID();
      return { kind: 'zone', id: crypto.randomUUID(), modules: [{ id, value }], activeId: id };
    };
    const first = zone('pi');
    const second = zone('browser');
    const key = `workspace-task-layout:v1:${JSON.stringify([root, taskId, false])}`;
    localStorage.setItem(key, JSON.stringify({
      tree: { kind: 'split', id: crypto.randomUUID(), direction: 'side-by-side', ratio: 0.5, first, second },
      browserUrls: { [second.activeId]: url },
    }));
  }, { root, taskId, url });
  const dashboard = tab('The Workspace');
  const task = list.getByRole('tab').and(page.getByTitle(taskId, { exact: true }));
  const taskPanel = await panelFor(task);
  assert.equal(await taskPanel.locator('.xterm').count(), 0, 'Unvisited screens do not launch terminals');
  await task.click();
  const input = taskPanel.locator('.xterm-helper-textarea');
  await expectFocus(input);
  const terminal = taskPanel.locator('.xterm-rows').getByText(/^Local terminal PID \d+$/);
  await terminal.waitFor();
  const pid = await terminal.innerText();
  const originalInput = await input.elementHandle();
  const terminalAddresses = async () => (await hc('ls', '--json')).terminals.map(({ address }) => address);
  const originalAddresses = await terminalAddresses();
  assert.equal(originalAddresses.length, 1);

  await taskPanel.getByRole('tab', { name: 'Screen preview', exact: true }).waitFor();
  const native = await window.evaluateHandle((view, url) => view.contentView.children.find(child => child.webContents?.getURL() === url), url);
  await native.evaluate(view => view.webContents.executeJavaScript('document.querySelector("#draft").value = "Keep this draft"'));
  const expectNativeVisibility = visible => native.evaluate(async (view, visible) => {
    const deadline = Date.now() + 3000;
    while (view.getVisible() !== visible && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    if (view.getVisible() !== visible) throw new Error(`Expected native Browser visibility ${visible}`);
  }, visible);
  await expectNativeVisibility(true);
  await dashboard.click();
  await taskPanel.waitFor({ state: 'hidden' });
  await expectNativeVisibility(false);
  assert.equal(await taskPanel.getAttribute('data-state'), 'inactive');
  assert.ok(await originalInput.evaluate(el => el.isConnected));
  await task.click();
  await expectFocus(input);
  await expectNativeVisibility(true);
  assert.ok(await input.evaluate((el, original) => el === original, originalInput));
  assert.equal(await terminal.innerText(), pid);
  assert.deepEqual(await terminalAddresses(), originalAddresses);
  assert.equal(await native.evaluate(view => view.webContents.executeJavaScript('document.querySelector("#draft").value')), 'Keep this draft');
  assert.equal(visits, 1);
});
