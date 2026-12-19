const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { mkdir, mkdtemp, realpath, rm, writeFile } = require('node:fs/promises');
const { createServer } = require('node:http');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const electron = require('electron');
const { _electron } = require('playwright');

const appDir = path.resolve(__dirname, '../..');
const screenshots = process.env.WORKSPACE_TEST_ZONE_TABS_SCREENSHOTS;
const taskId = 'zone-fixture';
const fixturePage = '<!doctype html><title>Local Browser fixture</title><label>Draft <input id="draft"></label>';

async function clickAppMenu(desktop, id) {
  await desktop.evaluate(async ({ Menu, BrowserWindow }, id) => {
    const deadline = Date.now() + 5000;
    do {
      const item = Menu.getApplicationMenu()?.getMenuItemById(id);
      if (item?.enabled) {
        item.click({}, BrowserWindow.getAllWindows()[0], {});
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    } while (Date.now() < deadline);
    throw new Error(`Menu item ${id} did not become enabled`);
  }, id);
}

async function openFixture(t, { browser = false, iframe = false } = {}) {
  const scratch = await realpath(await mkdtemp(path.join(tmpdir(), 'ws-zone-tabs-')));
  const root = path.join(scratch, 'workspace');
  const taskPath = path.join(root, 'tasks', taskId);
  const scripts = path.join(root, '.agents/skills/the-workspace/scripts');
  const visits = { '/browser': 0, '/iframe': 0 };
  const server = createServer((request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if (!Object.hasOwn(visits, pathname)) { response.writeHead(404).end(); return; }
    visits[pathname]++;
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(fixturePage);
  });
  let desktop;
  t.after(async () => {
    try { await desktop?.close(); }
    finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
      await rm(scratch, { recursive: true, force: true });
    }
  });
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
  const browserUrl = `http://127.0.0.1:${server.address().port}/browser`;
  const iframeUrl = `http://localhost:${server.address().port}/iframe?fixture=1`;
  await Promise.all([taskPath, scripts, path.join(root, 'tools')].map(dir => mkdir(dir, { recursive: true })));
  await writeFile(path.join(root, 'tools/run-with-node.sh'), 'exec "$@"\n');
  await writeFile(path.join(taskPath, 'draft.md'), '# Fixture file content\n');
  await writeFile(path.join(scripts, 'task.mjs'), `
    const task = ${JSON.stringify({ id: taskId, title: 'Zone fixture', path: taskPath, tags: [], archived: false, error: null })};
    if (process.argv[2] === 'list') console.log(JSON.stringify({ tasks: [task] }));
    else if (process.argv[2] === 'show') console.log(JSON.stringify({ ...task, markdown: '# Fixture briefing' }));
    else throw new Error('Unexpected task command');
  `);
  desktop = await _electron.launch({
    executablePath: electron,
    args: [appDir, `--user-data-dir=${path.join(scratch, 'profile')}`, '--workspace-hidden-test-window'],
    env: { ...process.env, WORKSPACE_HC_BIN: path.join(scratch, 'missing-hc') },
  });
  const page = await desktop.firstWindow();
  page.setDefaultTimeout(5000);
  if (iframe) {
    await page.evaluate(() => {
      document.addEventListener('load', ({ target }) => {
        if (target instanceof HTMLIFrameElement && target.title === 'fixture · Widget') {
          target.dataset.fixtureLoads = String(Number(target.dataset.fixtureLoads ?? 0) + 1);
        }
      }, true);
    });
  }
  const attachments = await desktop.evaluateHandle(({ dialog, ipcMain, Menu }, { root, iframeUrl }) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
    const attachments = [];
    const mock = (channel, reply) => {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, reply);
    };
    mock('terminal:attach', () => {
      attachments.push('attach');
      return { attachment: '12345678-0000-4000-8000-000000000002', browserAvailable: false };
    });
    mock('terminal:read', () => new Promise(() => {}));
    for (const channel of ['terminal:resize', 'terminal:colors', 'terminal:detach']) mock(channel, () => {});
    mock('pi:view-state', () => ({ historySessionId: null, apps: iframeUrl ? [
      { id: '12345678-0000-4000-8000-000000000001', server: 'fixture', tool: 'Widget', url: iframeUrl },
    ] : [] }));
    // Exercise tab-menu routing without opening an OS popup in the hidden window.
    Menu.prototype.popup = function ({ x, y, callback }) {
      globalThis.lastZoneMenu = { x, y, labels: this.items.map(item => item.label) };
      if (globalThis.pickZoneColor) this.items.find(item => item.label === 'Set Tab Color…').click();
      callback();
    };
    return attachments;
  }, { root, iframeUrl: iframe ? iframeUrl : null });
  await clickAppMenu(desktop, 'open-workspace');
  const task = page.getByRole('button', { name: /^Zone fixture/ });
  await task.waitFor();

  const module = value => ({ id: randomUUID(), value });
  const pi = module('pi');
  const files = module('files');
  const preview = module('browser');
  const briefing = module('briefing');
  const left = { kind: 'zone', id: randomUUID(), modules: [pi, files], activeId: files.id };
  const right = { kind: 'zone', id: randomUUID(), modules: browser ? [briefing, preview] : [briefing], activeId: briefing.id };
  const tree = { kind: 'split', id: randomUUID(), direction: 'side-by-side', ratio: 0.56, first: left, second: right };
  const layout = {
    tree,
    browserUrls: browser ? { [preview.id]: browserUrl } : {},
    filePreviews: { [files.id]: `tasks/${taskId}/draft.md` },
  };
  await page.evaluate(({ root, taskId, layout }) => {
    localStorage.setItem(`workspace-task-layout:v1:${JSON.stringify([root, taskId, false])}`, JSON.stringify(layout));
  }, { root, taskId, layout });
  await task.click();
  const window = await desktop.browserWindow(page);
  const resize = async (width, height) => {
    await window.evaluate((view, size) => view.setContentSize(...size), [width, height]);
    await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
  };
  const zone = id => page.locator(`[data-zone-id="${id}"]`);
  return { desktop, page, window, resize, visits, browserUrl, attachments, taskPath, left: zone(left.id), right: zone(right.id) };
}

const tab = (zone, name, selected) => zone.getByRole('tab', { name, exact: true, selected });
const button = (zone, name) => zone.getByRole('button', { name, exact: true });
const panel = (zone, name) => zone.getByRole('tabpanel', { name, exact: true });
const focused = locator => locator.and(locator.page().locator(':focus')).waitFor();

async function sameNode(locator, original) {
  assert.equal(await locator.evaluate((element, previous) => element === previous && element.isConnected, original), true);
}

test('zone controls keep 24px density, focus, close and reverse split behavior', { timeout: 30_000 }, async t => {
  const { desktop, page, resize, left, right } = await openFixture(t);
  const split = button(left, 'Split side by side');
  const maximize = button(left, 'Maximize zone');
  const restore = button(left, 'Restore layout');
  const close = button(left, 'Close Files');
  await panel(left, 'Files').getByText('Fixture file content').waitFor();
  if (screenshots) await mkdir(screenshots, { recursive: true });

  for (const [width, height] of [[1100, 750], [664, 600]]) {
    await resize(width, height);
    for (const theme of ['light', 'dark']) {
      await clickAppMenu(desktop, `theme-${theme}`);
      await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
      for (const control of [close, split, maximize]) {
        const { width, height } = await control.boundingBox();
        const icon = await control.locator('svg').boundingBox();
        assert.deepEqual([width, height, icon.width, icon.height], [24, 24, 14, 14]);
      }
      await maximize.press('Tab');
      await focused(split);
      assert.deepEqual(await split.evaluate(el => {
        const style = getComputedStyle(el);
        return [el.matches(':focus-visible'), style.outlineStyle, style.outlineWidth, style.outlineOffset];
      }), [true, 'solid', '2px', '-2px']);
      if (screenshots) {
        await page.screenshot({ path: path.join(screenshots, `${theme}-${width}x${height}.png`), scale: 'css', animations: 'disabled' });
      }
    }
  }

  const originalMaximize = await maximize.elementHandle();
  await maximize.press('Enter');
  await focused(restore);
  await sameNode(restore, originalMaximize);
  assert.equal(await split.isDisabled(), true);
  assert.equal(await right.evaluate(el => el.inert), true);
  await restore.press('Space');
  await focused(maximize);
  assert.equal(await right.evaluate(el => el.inert), false);

  const empty = page.getByRole('region', { name: 'Zone', exact: true }).filter({ has: page.getByRole('heading', { name: 'Empty zone' }) });
  await split.click({ button: 'right', modifiers: ['Control'] });
  assert.equal(await empty.count(), 0);
  for (const [name, axis] of [['Split side by side', 'x'], ['Split top and bottom', 'y']]) {
    await button(left, name).click({ modifiers: ['Control'] });
    await empty.waitFor();
    assert.equal(await empty.count(), 1);
    assert.ok((await empty.boundingBox())[axis] < (await left.boundingBox())[axis]);
    await button(empty, 'Close zone').press('Enter');
    await empty.waitFor({ state: 'detached' });
  }
  await close.press('Enter');
  await tab(left, 'Files').waitFor({ state: 'detached' });
  await tab(left, taskId, true).waitFor();
});

test('Journal opens independently, refreshes on disk changes and restores its tab', { timeout: 25_000 }, async t => {
  const { page, left, right, taskPath } = await openFixture(t);
  await button(left, 'Split top and bottom').click();
  await button(page, 'Journal').click();
  const journal = panel(page, 'Journal');
  await journal.getByText(/No journal entries yet/).waitFor();
  const file = path.join(taskPath, 'journal.md');
  await writeFile(file, '# Journal\n\n- First event.\n');
  await journal.getByText('First event.').waitFor();
  await writeFile(file, '# Journal\n\n- First event.\n- Later event.\n');
  await journal.getByText('Later event.').waitFor();
  await panel(right, 'Briefing').getByText('Fixture briefing').waitFor();
  await button(page, 'Close tab: Zone fixture').click();
  await page.getByRole('button', { name: /^Zone fixture/ }).click();
  await journal.getByText('Later event.').waitFor();
});

test('a manually split zone stays open after closing its last module in a restored layout', { timeout: 25_000 }, async t => {
  const { page, left, right } = await openFixture(t);
  const zones = page.getByRole('region', { name: 'Zone', exact: true });
  await button(left, 'Split top and bottom').click();
  const empty = zones.filter({ has: page.getByRole('heading', { name: 'Empty zone' }) });
  const id = await empty.getAttribute('data-zone-id');
  const target = page.locator(`[data-zone-id="${id}"]`);
  await button(target, 'Briefing').click();
  await tab(target, 'Briefing', true).waitFor();

  await button(page, 'Close tab: Zone fixture').click();
  await page.getByRole('button', { name: /^Zone fixture/ }).click();
  await tab(target, 'Briefing', true).waitFor();
  await button(target, 'Maximize zone').click();
  await button(target, 'Close Briefing').click();
  await target.getByRole('heading', { name: 'Empty zone' }).waitFor();
  await right.getByRole('tab', { name: 'Briefing' }).waitFor();
  assert.equal(await zones.count(), 3);
  await button(target, 'Close zone').click();
  await target.waitFor({ state: 'detached' });
  assert.equal(await zones.count(), 2);
});

test('zone roving activates without entering the terminal until Enter or Space', { timeout: 25_000 }, async t => {
  const { page, left } = await openFixture(t);
  const pi = tab(left, taskId);
  const files = tab(left, 'Files');
  const terminal = panel(left, taskId).locator('.xterm-helper-textarea');
  await tab(left, 'Files', true).waitFor();
  assert.equal(await pi.getAttribute('tabindex'), '-1');
  assert.equal(await files.getAttribute('tabindex'), '0');
  const steps = [['Home', pi, taskId], ['End', files, 'Files'], ['ArrowRight', pi, taskId], ['ArrowLeft', files, 'Files'], ['ArrowRight', pi, taskId]];
  await files.focus();
  for (const [key, focus, selected] of steps) {
    await page.keyboard.press(key);
    await tab(left, selected, true).waitFor();
    await focused(focus);
    assert.equal(await focus.getAttribute('tabindex'), '0');
    assert.equal(await panel(left, selected).getAttribute('id'), await focus.getAttribute('aria-controls'));
  }
  await page.keyboard.press('Enter');
  await focused(terminal);
  await files.click();
  await tab(left, 'Files', true).waitFor();
  await files.press('ArrowLeft');
  await focused(pi);
  await page.keyboard.press('Space');
  await focused(terminal);
});

test('zone pointer activation waits for click and context menus leave selection alone', { timeout: 25_000 }, async t => {
  const { desktop, page, left } = await openFixture(t);
  const pi = tab(left, taskId);
  const files = tab(left, 'Files');
  const terminal = panel(left, taskId).locator('.xterm-helper-textarea');
  await tab(left, 'Files', true).waitFor();
  await pi.hover();
  await page.mouse.down();
  assert.equal(await files.getAttribute('aria-selected'), 'true', 'Pressing an inactive draggable tab does not select it');
  await page.mouse.up();
  await tab(left, taskId, true).waitFor();
  await focused(terminal);

  const menu = () => desktop.evaluate(async () => {
    const deadline = Date.now() + 3000;
    while (!globalThis.lastZoneMenu && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    const result = globalThis.lastZoneMenu;
    delete globalThis.lastZoneMenu;
    return result;
  });
  await files.click();
  await pi.press('Shift+F10');
  const keyboardMenu = await menu();
  assert.ok(keyboardMenu?.labels.includes('Rename Tab…'));
  await pi.click({ button: 'right' });
  const pointerMenu = await menu();
  assert.ok(pointerMenu);
  assert.deepEqual(pointerMenu.labels, keyboardMenu.labels);
  assert.ok(pointerMenu.y < keyboardMenu.y);
  await tab(left, 'Files', true).waitFor();
});

test('module colors are solid and use contrasting text without selecting the tab', { timeout: 25_000 }, async t => {
  const { desktop, page, left } = await openFixture(t);
  const pi = tab(left, taskId);
  await desktop.evaluate(() => { globalThis.pickZoneColor = true; });
  await pi.click({ button: 'right' });
  const picker = page.getByRole('dialog', { name: /^Set tab color:/ });
  await picker.getByRole('button', { name: 'Yellow', exact: true }).click();
  const files = tab(left, 'Files', true);
  await files.waitFor();
  const active = await files.locator('..').evaluate(element => {
    const css = getComputedStyle(element);
    return { border: css.borderTopColor, text: css.color, shadow: css.boxShadow };
  });
  assert.equal(active.border, active.text);
  assert.match(active.shadow, /inset/);
  assert.equal(await pi.locator('..').evaluate(element => getComputedStyle(element).boxShadow), 'none');
  for (const scheme of ['light', 'dark']) {
    const style = await pi.evaluate((label, scheme) => {
      const tab = label.parentElement;
      tab.style.colorScheme = scheme;
      const css = getComputedStyle(tab);
      return [css.backgroundImage, css.backgroundColor, getComputedStyle(label).color];
    }, scheme);
    assert.equal(style[0], 'none');
    assert.notEqual(style[1], 'rgba(0, 0, 0, 0)');
    assert.equal(style[2], scheme === 'light' ? 'rgb(0, 0, 0)' : 'rgb(255, 255, 255)');
  }
  await focused(pi);
  await pi.evaluate(label => { label.parentElement.style.colorScheme = ''; });
  await page.addStyleTag({ content: 'div:has(> .zone-tabs) { max-width: 180px } .zone-tab { min-width: 150px }' });
  const overflow = left.getByRole('button', { name: /show zone tabs/ });
  await overflow.click();
  const choices = page.getByRole('dialog', { name: 'Zone tabs' });
  const choice = button(choices, taskId);
  await choice.hover();
  const colors = element => [getComputedStyle(element).backgroundColor, getComputedStyle(element).color];
  assert.deepEqual(await choice.evaluate(colors), await pi.locator('..').evaluate(colors));
  assert.equal(await button(choices, 'Files').getAttribute('data-tab-color'), null);
  await page.keyboard.press('Escape');
  await focused(overflow);
  await pi.press('Shift+F10');
  await picker.getByRole('button', { name: 'No color' }).click();
  assert.equal(await pi.evaluate(label => label.parentElement.hasAttribute('data-tab-color')), false);
});

test('dragging on the zone strip and in its overflow menu shares a saved order', { timeout: 25_000 }, async t => {
  const { page, left, right, resize } = await openFixture(t);
  await resize(1100, 750);
  await tab(right, 'Briefing').dragTo(tab(left, 'Files'));
  await tab(left, 'Briefing', true).waitFor();
  await tab(left, 'Files').click();
  const fileHeading = panel(left, 'Files').getByText('Fixture file content');
  await fileHeading.waitFor();
  const originalHeading = await fileHeading.elementHandle();
  const stripOrder = () => left.getByRole('tab').evaluateAll(tabs => tabs.map(tab => tab.getAttribute('aria-label')));

  const { width } = await tab(left, 'Files').boundingBox();
  await tab(left, taskId).dragTo(tab(left, 'Files'), { targetPosition: { x: width - 4, y: 12 } });
  assert.deepEqual(await stripOrder(), ['Files', taskId, 'Briefing']);
  await tab(left, 'Files', true).waitFor();

  await page.addStyleTag({ content: 'div:has(> .zone-tabs) { max-width: 180px } .zone-tab { min-width: 150px }' });
  await left.getByRole('button', { name: /show zone tabs/ }).click();
  const menu = page.getByRole('dialog', { name: 'Zone tabs' });
  const menuOrder = () => menu.locator('[data-zone-tab-choice]').evaluateAll(rows => rows.map(row => row.getAttribute('aria-label')));
  assert.deepEqual(await menuOrder(), ['Files', taskId, 'Briefing']);
  await button(menu, 'Briefing').dragTo(button(menu, 'Files'), { targetPosition: { x: 10, y: 4 } });
  assert.deepEqual(await menuOrder(), ['Briefing', 'Files', taskId]);
  assert.deepEqual(await stripOrder(), ['Briefing', 'Files', taskId]);
  await tab(left, 'Files', true).waitFor();
  await sameNode(fileHeading, originalHeading);

  await page.keyboard.press('Escape');
  await button(page, 'Close tab: Zone fixture').click();
  await page.getByRole('button', { name: /^Zone fixture/ }).click();
  await tab(left, 'Files', true).waitFor();
  assert.deepEqual(await stripOrder(), ['Briefing', 'Files', taskId]);
});

test('zone switches and cross-zone drags preserve xterm, the file view and the native Browser', { timeout: 35_000 }, async t => {
  const { page, window, resize, visits, browserUrl, attachments, left, right } = await openFixture(t, { browser: true });
  await resize(1100, 750);
  const filePanel = panel(left, 'Files');
  const fileHeading = filePanel.getByText('Fixture file content');
  await fileHeading.waitFor();
  await button(filePanel, 'Hide file list').click();
  const originalHeading = await fileHeading.elementHandle();

  await tab(left, taskId).click();
  const terminal = page.locator('.xterm-helper-textarea');
  await focused(terminal);
  const originalTerminal = await terminal.elementHandle();
  const originalEndSession = await button(left, 'End session').elementHandle();
  await tab(left, 'Files').click();
  assert.equal(await terminal.isVisible(), false);
  await tab(left, 'Files').dragTo(tab(right, 'Briefing'));
  await tab(right, 'Files', true).waitFor();
  await sameNode(panel(right, 'Files').getByText('Fixture file content'), originalHeading);
  assert.equal(await button(panel(right, 'Files'), 'Show file list').getAttribute('aria-expanded'), 'false');
  await tab(left, taskId, true).waitFor();
  await sameNode(terminal, originalTerminal);
  await tab(left, taskId).dragTo(tab(right, 'Files'));
  await tab(right, taskId, true).waitFor();
  await sameNode(panel(right, taskId).locator('.xterm-helper-textarea'), originalTerminal);
  await sameNode(button(right, 'End session'), originalEndSession);
  await left.getByRole('heading', { name: 'Empty zone' }).waitFor();
  assert.deepEqual(await attachments.jsonValue(), ['attach']);

  await tab(right, 'Browser').click();
  await tab(right, 'Local Browser fixture', true).waitFor();
  const native = await window.evaluateHandle((view, url) => view.contentView.children.find(child => child.webContents?.getURL() === url), browserUrl);
  const expectNativeVisibility = visible => native.evaluate(async (view, visible) => {
    const deadline = Date.now() + 3000;
    while (view.getVisible() !== visible && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    if (view.getVisible() !== visible) throw new Error(`Expected native Browser visibility ${visible}`);
  }, visible);
  await expectNativeVisibility(true);
  await native.evaluate(view => view.webContents.executeJavaScript('document.querySelector("#draft").value = "Keep this draft"'));
  await tab(right, 'Briefing').click();
  await expectNativeVisibility(false);
  await tab(right, 'Local Browser fixture').dragTo(left.getByRole('heading', { name: 'Empty zone' }));
  await tab(left, 'Local Browser fixture', true).waitFor();
  await expectNativeVisibility(true);
  assert.equal(await native.evaluate(view => view.webContents.executeJavaScript('document.querySelector("#draft").value')), 'Keep this draft');
  assert.equal(visits['/browser'], 1);
});

test('switching zone tabs retains the MCP iframe and its document', { timeout: 25_000 }, async t => {
  const { page, visits, right } = await openFixture(t, { iframe: true });
  const host = page.locator('iframe[title="fixture · Widget"]');
  const input = host.contentFrame().getByRole('textbox', { name: 'Draft' });
  await tab(right, 'MCP Apps', true).waitFor();
  await input.fill('Keep this draft');
  const original = await host.elementHandle();
  await tab(right, 'Briefing').click();
  await host.waitFor({ state: 'hidden' });
  await tab(right, 'MCP Apps').click();
  await sameNode(host, original);
  assert.equal(await input.inputValue(), 'Keep this draft');
  assert.equal(visits['/iframe'], 1);
});

test('cross-zone drags keep the MCP iframe document, draft and destination visibility', { timeout: 30_000 }, async t => {
  const { page, resize, visits, left, right } = await openFixture(t, { iframe: true });
  await resize(1100, 750);
  const selector = 'iframe[title="fixture · Widget"]';
  const original = await panel(right, 'MCP Apps').locator(`${selector}[data-fixture-loads="1"]`).elementHandle();
  const draft = 'Keep this draft across zones';
  const marker = randomUUID();
  const input = page.frameLocator(selector).getByRole('textbox', { name: 'Draft' });
  await input.fill(draft);
  await input.evaluate((element, marker) => { element.ownerDocument.fixtureIdentity = marker; }, marker);

  async function move(source, destination, destinationTab) {
    await tab(source, 'MCP Apps').dragTo(tab(destination, destinationTab));
    await tab(destination, 'MCP Apps', true).waitFor();
    assert.equal(await source.locator(selector).count(), 0);
    const host = panel(destination, 'MCP Apps').locator(selector);
    await host.waitFor({ state: 'visible' });
    await sameNode(host, original);
    const placement = await host.evaluate(frame => {
      const rect = frame.getBoundingClientRect();
      const zone = frame.closest('[data-zone-id]').getBoundingClientRect();
      return {
        insideZone: rect.left >= zone.left && rect.right <= zone.right && rect.top >= zone.top && rect.bottom <= zone.bottom,
        receivesPointer: document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === frame,
      };
    });
    assert.deepEqual(placement, { insideZone: true, receivesPointer: true });
    await (await original.contentFrame()).waitForLoadState('load');
    const documentState = await input.evaluate(element => ({
      identity: element.ownerDocument.fixtureIdentity,
      draft: element.value,
    }));
    assert.deepEqual({ ...documentState, loads: Number(await host.getAttribute('data-fixture-loads')), requests: visits['/iframe'] },
      { identity: marker, draft, loads: 1, requests: 1 });
  }

  await move(right, left, 'Files');
  await tab(left, 'Files').click();
  await page.locator(selector).waitFor({ state: 'hidden' });
  await move(left, right, 'Briefing');
});
