const assert = require('node:assert/strict');
const { mkdir, mkdtemp, realpath, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const electron = require('electron');
const { _electron } = require('playwright');

const now = new Date(2030, 0, 2, 10).getTime();
const hour = 3_600_000;
const items = [
  { provider: 'pi', title: 'Confirm how to handle missing workspace tags', context: 'Onboarding cleanup', stale: true },
  { provider: 'github', title: 'Review the onboarding checklist', editable: { url: 'https://github.com/example/workspace/pull/42' }, deadlineAt: now + 2 * hour },
  { provider: 'slack', title: 'Reply in the rollout thread', editable: { url: 'https://example.slack.com/archives/CHANNEL/p123' }, deadlineAt: now + hour / 2 },
  { provider: 'manual', title: 'Check next week’s rollout', editable: {}, disposition: { kind: 'snoozed', until: now + hour } },
  { provider: 'link', title: 'Read the release notes', editable: { url: 'https://example.invalid/notes' }, disposition: { kind: 'done' } },
].map((item, index) => ({ id: `case-${index}`, version: '1', addedAt: now - hour, disposition: { kind: 'active' }, ...item }));

async function openInbox(t, { holdSnapshot = false, addModule = true } = {}) {
  const scratch = await realpath(await mkdtemp(path.join(tmpdir(), 'workspace-inbox-surfaces-')));
  const root = path.join(scratch, 'workspace');
  let desktop;
  t.after(async () => {
    try { await desktop?.close(); }
    finally { await rm(scratch, { recursive: true, force: true }); }
  });
  const scripts = path.join(root, '.agents/skills/the-workspace/scripts');
  await mkdir(scripts, { recursive: true });
  await mkdir(path.join(root, 'tools'));
  await mkdir(path.join(root, 'tasks'));
  await writeFile(path.join(root, 'tools/run-with-node.sh'), 'exec "$@"\n');
  await writeFile(path.join(scripts, 'task.mjs'), 'console.log(JSON.stringify({ tasks: [] }));\n');
  desktop = await _electron.launch({
    executablePath: electron,
    args: [path.resolve(__dirname, '../..'), `--user-data-dir=${path.join(scratch, 'profile')}`, '--workspace-hidden-test-window'],
    env: { ...process.env, WORKSPACE_HC_BIN: path.join(scratch, 'missing-hc') },
  });
  const page = await desktop.firstWindow();
  page.setDefaultTimeout(5000);
  await page.clock.setFixedTime(now);
  const request = await desktop.evaluateHandle(({ BrowserWindow, dialog, ipcMain }, { root, items, holdSnapshot }) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
    // Keep the real backend's startup snapshot from racing this fixture's request.
    const view = BrowserWindow.getAllWindows()[0].webContents;
    const send = view.send.bind(view);
    view.send = (channel, ...args) => { if (channel !== 'inbox:changed') send(channel, ...args); };
    const snapshot = { root, items, revision: 1 };
    const state = {};
    const result = holdSnapshot ? new Promise((_, reject) => { state.reject = reject; }) : snapshot;
    ipcMain.removeHandler('inbox:get');
    ipcMain.handle('inbox:get', () => result);
    return state;
  }, { root, items, holdSnapshot });
  await desktop.evaluate(async ({ BrowserWindow, Menu }) => {
    const open = Menu.getApplicationMenu().getMenuItemById('open-workspace');
    const deadline = Date.now() + 5000;
    while (!open.enabled && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
    if (!open.enabled) throw new Error('Open Workspace menu did not become enabled.');
    open.click({}, BrowserWindow.getAllWindows()[0], {});
  });
  const shortcut = page.getByRole('button', { name: 'Pin Inbox', exact: true });
  await shortcut.waitFor();
  if (addModule) {
    await page.getByRole('button', { name: 'Add module', exact: true }).click();
    await page.getByRole('button', { name: 'Show Inbox', exact: true }).click();
  }
  return { desktop, page, inbox: page.getByRole('region', { name: 'Inbox', exact: true }), request };
}

const row = (inbox, name) => inbox.getByRole('listitem').filter({ has: inbox.page().getByRole('heading', { name, exact: true }) });

async function expectFocus(locator) {
  await locator.page().waitForFunction(element => element === document.activeElement, await locator.elementHandle());
}

test('Inbox peeks over the active tab or pins beside it without navigating', { timeout: 30_000 }, async t => {
  const { page, inbox } = await openInbox(t, { addModule: false });
  const toggle = page.getByRole('button', { name: 'Pin Inbox', exact: true });
  const dashboard = page.getByRole('tab', { name: 'The Workspace', exact: true });
  await toggle.locator('.titlebar-shortcut-count').getByText('3').waitFor();
  assert.ok((await toggle.boundingBox()).x < (await dashboard.boundingBox()).x, 'Inbox is to the left of the tabs');
  await inbox.waitFor({ state: 'hidden' });

  await page.getByRole('button', { name: 'New general tab', exact: true }).click();
  await page.getByRole('textbox', { name: 'Tab name' }).fill('Planning');
  await page.getByRole('button', { name: 'Create tab' }).click();
  const planning = page.getByRole('tab', { name: 'Planning', selected: true });
  const content = page.getByRole('tabpanel', { name: 'Planning', exact: true });
  await planning.waitFor();
  const before = await content.boundingBox();
  const edge = () => page.mouse.move(2, before.y + 20);
  const outside = () => page.mouse.move(before.x + before.width - 10, before.y + 20);

  await edge();
  await inbox.waitFor();
  assert.deepEqual(await content.boundingBox(), before);
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  await inbox.getByRole('button', { name: 'Add', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Add case' });
  await form.waitFor();
  await outside();
  await inbox.waitFor();
  await form.getByRole('textbox', { name: 'Title', exact: true }).fill('Draft from the edge');
  await page.keyboard.press('Escape');
  await form.waitFor({ state: 'hidden' });
  await content.click({ position: { x: before.width - 10, y: 20 } });
  await inbox.waitFor({ state: 'hidden' });

  await edge();
  await inbox.waitFor();
  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
  const docked = await content.boundingBox();
  assert.ok(docked.x > before.x && docked.width < before.width);
  await planning.waitFor();
  await dashboard.click();
  await inbox.waitFor();
  await page.getByRole('tab', { name: 'Planning' }).click();
  assert.deepEqual(await content.boundingBox(), docked);

  await toggle.click();
  await inbox.waitFor({ state: 'hidden' });
  assert.deepEqual(await content.boundingBox(), before);
  await edge();
  await inbox.waitFor();
  await outside();
  await inbox.waitFor({ state: 'hidden' });
  await planning.waitFor();
});

test('Inbox width is adjustable in both modes and survives a reload', { timeout: 30_000 }, async t => {
  const { desktop, page } = await openInbox(t, { addModule: false });
  const window = await desktop.browserWindow(page);
  await window.evaluate(view => view.setContentSize(1100, 700));
  await page.waitForFunction(() => innerWidth === 1100);
  const toggle = page.getByRole('button', { name: 'Pin Inbox', exact: true });
  const sidebar = page.getByRole('complementary', { name: 'Workspace Inbox' });
  const divider = page.getByRole('separator', { name: 'Resize Inbox' });
  const content = page.getByRole('tabpanel', { name: 'The Workspace', exact: true });
  const width = async () => Number(await divider.getAttribute('aria-valuenow'));
  async function dragBy(delta) {
    const handle = await divider.boundingBox();
    const x = handle.x + handle.width / 2;
    const y = handle.y + handle.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + delta, y, { steps: 6 });
    await page.mouse.up();
  }

  await divider.waitFor({ state: 'hidden' });
  await toggle.click();
  const defaultWidth = await width();
  const before = await content.boundingBox();
  await dragBy(80);
  assert.equal(await width(), defaultWidth + 80);
  assert.equal((await sidebar.boundingBox()).width, defaultWidth + 80);
  assert.equal((await content.boundingBox()).width, before.width - 80);

  await toggle.click();
  const full = await content.boundingBox();
  await page.mouse.move(2, full.y + 20);
  await divider.waitFor();
  assert.equal(await width(), defaultWidth + 80);
  await dragBy(-48);
  assert.equal((await sidebar.boundingBox()).width, defaultWidth + 32);
  assert.deepEqual(await content.boundingBox(), full);
  await page.mouse.move(full.x + full.width - 10, full.y + 20);
  await sidebar.waitFor({ state: 'hidden' });

  await toggle.click();
  assert.equal(await width(), defaultWidth + 32);
  await divider.press('End');
  assert.equal(await width(), Number(await divider.getAttribute('aria-valuemax')));
  await divider.press('Home');
  const min = Number(await divider.getAttribute('aria-valuemin'));
  assert.equal(await width(), min);
  await divider.press('ArrowRight');
  assert.equal(await width(), min + 16);
  await page.reload();
  await divider.waitFor();
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
  assert.equal((await sidebar.boundingBox()).width, min + 16);
});

test('Inbox uses semantic cards and keeps a single keyboard-accessible status with scoped counts', { timeout: 30_000 }, async t => {
  const { page, inbox } = await openInbox(t);
  const list = inbox.getByRole('list', { name: 'Cases' });
  const status = inbox.getByRole('radiogroup', { name: 'Inbox status' });
  const active = status.getByRole('radio', { name: 'Needs attention 3', exact: true });
  const snoozed = status.getByRole('radio', { name: 'Snoozed 1', exact: true });
  const done = status.getByRole('radio', { name: 'Done 1', exact: true });
  await row(list, items[0].title).waitFor();
  assert.deepEqual(await list.evaluate(element => [...element.children].map(li => [li.tagName, li.firstElementChild.dataset.slot, li.querySelectorAll('button button').length])),
    [['LI', 'card', 0], ['LI', 'card', 0], ['LI', 'card', 0]]);
  await row(list, items[0].title).locator('[data-slot="badge"]').getByText('Source offline').waitFor();
  await row(list, items[1].title).locator('[data-slot="badge"][data-tone="info"] time').waitFor();
  for (const [filter, label, count] of [[active, 'Needs attention', '3'], [snoozed, 'Snoozed', '1'], [done, 'Done', '1']]) {
    assert.equal(await filter.getAttribute('title'), label);
    assert.equal(await filter.locator('svg[aria-hidden="true"]').count(), 1);
    assert.equal(await filter.textContent(), count);
  }

  const selected = () => status.getByRole('radio', { checked: true }).evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')));
  assert.deepEqual(await selected(), ['Needs attention 3']);
  await active.click();
  assert.deepEqual(await selected(), ['Needs attention 3']);
  await page.keyboard.press('ArrowRight');
  await expectFocus(snoozed);
  assert.deepEqual(await selected(), ['Needs attention 3']);
  await page.keyboard.press('Space');
  await row(list, items[3].title).getByText(/^Returns /).waitFor();
  assert.deepEqual(await selected(), ['Snoozed 1']);
  await page.keyboard.press('End');
  await expectFocus(done);
  await page.keyboard.press('Enter');
  await row(list, items[4].title).waitFor();
  assert.deepEqual(await selected(), ['Done 1']);
  await page.keyboard.press('Enter');
  assert.deepEqual(await selected(), ['Done 1']);
  await page.keyboard.press('Tab');
  const source = inbox.getByRole('combobox', { name: 'Source filter' });
  await expectFocus(source);
  await source.selectOption('manual');
  await status.getByRole('radio', { name: 'Done 0', checked: true }).waitFor();
  await inbox.locator('[data-slot="empty"]').getByRole('heading', { name: 'Nothing marked done' }).waitFor();
  await status.getByRole('radio', { name: 'Needs attention 0' }).click();
  await inbox.locator('[data-slot="empty"]').getByRole('heading', { name: 'No matching cases' }).waitFor();
  assert.equal(await source.inputValue(), 'manual');
});

test('Inbox actions overlay the next case without shifting it and stay reachable by keyboard', { timeout: 30_000 }, async t => {
  const { page, inbox } = await openInbox(t);
  const current = row(inbox, items[1].title);
  const next = row(inbox, items[2].title);
  const footer = current.getByRole('group');
  const edit = footer.getByRole('button', { name: 'Edit', exact: true });
  const move = footer.getByRole('button', { name: 'Move to end', exact: true });
  assert.deepEqual(await footer.getByRole('button').evaluateAll(buttons => buttons.slice(-3).map(button => button.getAttribute('aria-label'))),
    ['Move to end', `Snooze: ${items[1].title}`, 'Done']);
  assert.equal(await move.getAttribute('data-size'), 'icon-xs');
  assert.equal(await move.textContent(), '');
  assert.equal(await move.locator('svg').count(), 1);
  const opacity = locator => locator.evaluate(el => getComputedStyle(el).opacity);
  await page.mouse.move(0, 0);
  assert.equal(await opacity(footer), '0');
  assert.equal(await opacity(edit), '1');
  const corners = () => current.locator('[data-slot="card"]').evaluate(el => {
    const style = getComputedStyle(el);
    return [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomLeftRadius, style.borderBottomRightRadius];
  });
  const restingCorners = await corners();
  assert.ok(restingCorners.every(radius => parseFloat(radius) > 0));
  const cardBox = await current.boundingBox();
  const nextBox = await next.boundingBox();
  await current.getByRole('heading').hover();
  assert.equal(await opacity(footer), '1');
  assert.deepEqual(await corners(), [...restingCorners.slice(0, 2), '0px', '0px']);
  assert.deepEqual(await current.boundingBox(), cardBox);
  assert.deepEqual(await next.boundingBox(), nextBox);
  const actions = await footer.boundingBox();
  assert.ok(actions.y >= cardBox.y + cardBox.height - 1 && actions.y < nextBox.y);
  assert.ok(actions.y + actions.height > nextBox.y, 'The footer overlaps the next card');
  await edit.hover();
  assert.equal(await opacity(footer), '1', 'The footer stays visible when the pointer enters it');
  await edit.click();
  const editor = page.getByRole('dialog', { name: 'Edit case', exact: true });
  await editor.waitFor();
  await page.mouse.move(0, 0);
  assert.equal(await opacity(footer), '1', 'An open popover keeps its trigger visible');
  await page.keyboard.press('Escape');
  await expectFocus(edit);
  assert.equal(await opacity(footer), '1');
  await page.keyboard.press('Shift+Tab');
  assert.equal(await opacity(footer), '0');
  assert.deepEqual(await corners(), restingCorners);
  await page.keyboard.press('Tab');
  await expectFocus(edit);
  assert.equal(await opacity(footer), '1');
  await page.keyboard.press('Shift+Tab');

  await inbox.evaluate(el => {
    el.style.maxWidth = '190px';
    el.style.maxHeight = '280px';
    el.scrollTop = el.scrollHeight;
  });
  const lastFooter = next.getByRole('group');
  await next.getByRole('heading').hover();
  assert.equal(await opacity(lastFooter), '1');
  const narrow = await lastFooter.boundingBox();
  const view = await inbox.boundingBox();
  assert.ok(narrow.height > actions.height, 'Actions wrap in a narrow zone');
  assert.ok(narrow.y + narrow.height < view.y + view.height, 'The last footer fits with space below');
  const snooze = await lastFooter.getByRole('button', { name: /^Snooze:/ }).boundingBox();
  const done = lastFooter.getByRole('button', { name: 'Done', exact: true });
  const doneBox = await done.boundingBox();
  assert.ok(snooze.x < doneBox.x && snooze.y === doneBox.y, 'Snooze and Done stay together in a narrow zone');
  await done.hover();
});

test('Inbox surfaces announce loading as status and failures as alerts', { timeout: 30_000 }, async t => {
  const { inbox, request } = await openInbox(t, { holdSnapshot: true });
  const empty = inbox.locator('[data-slot="empty"]');
  await empty.getByRole('status').filter({ hasText: 'Loading Inbox…' }).waitFor();
  assert.equal(await inbox.getByRole('alert').count(), 0);
  await request.evaluate(state => { state.reject(new Error('Cannot load cases.')); });
  await empty.getByRole('alert').filter({ hasText: 'Cannot load cases.' }).waitFor();
  assert.equal(await inbox.getByRole('status').count(), 0);
});

test('Inbox action errors appear on the affected case, not in a banner', { timeout: 30_000 }, async t => {
  const { desktop, inbox } = await openInbox(t);
  await desktop.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('inbox:move-to-end');
    ipcMain.handle('inbox:move-to-end', () => { throw new Error('Cannot reorder case.'); });
  });
  const current = row(inbox, items[1].title);
  await current.getByRole('button', { name: 'Move to end', exact: true }).press('Enter');
  await current.getByRole('alert').filter({ hasText: 'Cannot reorder case.' }).waitFor();
  assert.equal(await inbox.getByRole('alert').count(), 1);
  assert.equal(await inbox.getByRole('status').count(), 0);
  assert.equal(await inbox.getByRole('button', { name: 'Undo', exact: true }).count(), 0);
});

const screenshots = process.env.WORKSPACE_TEST_INBOX_SURFACES_SCREENSHOTS;
test('Capture Inbox cards and filtered empty state in both themes and widths', { timeout: 30_000, skip: !screenshots }, async t => {
  const { desktop, page, inbox } = await openInbox(t);
  const source = inbox.getByRole('combobox', { name: 'Source filter' });
  const window = await desktop.browserWindow(page);
  await mkdir(screenshots, { recursive: true });
  for (const [width, height] of [[1100, 750], [720, 600]]) {
    await window.evaluate((view, size) => view.setContentSize(...size), [width, height]);
    await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
    for (const theme of ['light', 'dark']) {
      await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
      const capture = name => page.screenshot({ path: path.join(screenshots, `${name}-${theme}-${width}x${height}.png`), animations: 'disabled', scale: 'css' });
      await source.selectOption('all');
      const github = row(inbox, items[1].title);
      await github.getByRole('heading').hover();
      assert.ok(await github.evaluate(li => [...li.querySelectorAll('button')].every(button => button.getBoundingClientRect().right <= li.getBoundingClientRect().right)));
      await capture('cards');
      await source.selectOption('manual');
      await page.mouse.move(0, 0);
      await inbox.getByRole('heading', { name: 'No matching cases' }).waitFor();
      await capture('empty');
    }
  }
});
