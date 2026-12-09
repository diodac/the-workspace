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

async function openInbox(t, { holdSnapshot = false, pinned = true, missChangeEvents = false } = {}) {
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
  const request = await desktop.evaluateHandle(({ BrowserWindow, dialog, ipcMain }, { root, items, holdSnapshot, missChangeEvents }) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
    // Keep the real backend's startup snapshot from racing this fixture's request.
    const view = BrowserWindow.getAllWindows()[0].webContents;
    const send = view.send.bind(view);
    view.send = (channel, ...args) => { if (channel !== 'inbox:changed') send(channel, ...args); };
    let snapshot = { root, items, revision: 1, nowLimit: 1 };
    const state = { publish(items) {
      snapshot = { ...snapshot, items, revision: snapshot.revision + 1 };
      if (!missChangeEvents) send('inbox:changed', snapshot);
    } };
    const result = holdSnapshot ? new Promise((_, reject) => { state.reject = reject; }) : undefined;
    ipcMain.removeHandler('inbox:get');
    ipcMain.handle('inbox:get', () => result ?? snapshot);
    if (missChangeEvents) {
      ipcMain.removeHandler('inbox:change');
      ipcMain.handle('inbox:change', (_event, _root, { id, version, disposition }) => {
        const item = snapshot.items.find(item => item.id === id && item.version === version);
        if (!item) throw new Error('This case changed or is no longer available.');
        state.publish(snapshot.items.map(row => row === item ? { ...item, disposition } : row));
      });
    }
    return state;
  }, { root, items, holdSnapshot, missChangeEvents });
  await desktop.evaluate(async ({ BrowserWindow, Menu }) => {
    const open = Menu.getApplicationMenu().getMenuItemById('open-workspace');
    const deadline = Date.now() + 5000;
    while (!open.enabled && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
    if (!open.enabled) throw new Error('Open Workspace menu did not become enabled.');
    open.click({}, BrowserWindow.getAllWindows()[0], {});
  });
  const shortcut = page.getByRole('button', { name: 'Pin Inbox', exact: true });
  await shortcut.waitFor();
  if (pinned) await shortcut.click();
  return { desktop, page, inbox: page.getByRole('region', { name: 'Inbox', exact: true }), request };
}

const row = (inbox, name) => inbox.getByRole('listitem').filter({ has: inbox.page().getByRole('heading', { name, exact: true }) });

async function expectFocus(locator) {
  await locator.page().waitForFunction(element => element === document.activeElement, await locator.elementHandle());
}

test('Inbox peeks over the active tab or pins beside it without navigating', { timeout: 30_000 }, async t => {
  const { page, inbox } = await openInbox(t, { pinned: false });
  const toggle = page.getByRole('button', { name: 'Pin Inbox', exact: true });
  const dashboard = page.getByRole('tab', { name: 'The Workspace', exact: true });
  await page.getByText(items[0].title, { exact: true }).waitFor({ state: 'attached' });
  assert.equal(await toggle.locator('.titlebar-shortcut-count').count(), 0, 'Existing cases do not count as new');
  const shortcutShadow = () => toggle.evaluate(el => getComputedStyle(el).boxShadow);
  await toggle.hover();
  assert.equal(await shortcutShadow(), 'none', 'The empty Inbox shortcut has no frame on hover');
  assert.ok((await toggle.boundingBox()).y < (await dashboard.boundingBox()).y, 'The Inbox shortcut stays in the title bar above the tabs');
  await inbox.waitFor({ state: 'hidden' });

  await page.getByRole('button', { name: 'New general tab', exact: true }).click();
  await page.getByRole('textbox', { name: 'Tab name' }).fill('Planning');
  await page.getByRole('button', { name: 'Create tab' }).click();
  const planning = page.getByRole('tab', { name: 'Planning', selected: true });
  const content = page.getByRole('tabpanel', { name: 'Planning', exact: true });
  await planning.waitFor();
  const sidebar = page.getByRole('complementary', { name: 'Workspace Inbox' });
  const tabBar = page.locator('.screen-tabbar');
  const before = await content.boundingBox();
  const fullTabBar = await tabBar.boundingBox();
  const edge = () => page.mouse.move(2, before.y + 20);
  const outside = () => page.mouse.move(before.x + before.width - 10, before.y + 20);

  await edge();
  await inbox.waitFor();
  assert.deepEqual(await content.boundingBox(), before);
  assert.deepEqual(await tabBar.boundingBox(), fullTabBar, 'Peeking does not shift the tab bar');
  assert.equal((await sidebar.boundingBox()).y, before.y, 'The overlay starts below the tab bar');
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
  const panel = await sidebar.boundingBox();
  const dockedTabs = await tabBar.boundingBox();
  assert.equal(dockedTabs.x, panel.x + panel.width, 'The tab bar starts at the right edge of the pinned Inbox');
  assert.equal(dockedTabs.x, docked.x, 'The tabs and the view share the same left edge');
  assert.equal(dockedTabs.y, panel.y, 'The pinned Inbox starts alongside the tab bar');
  assert.equal(dockedTabs.x + dockedTabs.width, fullTabBar.x + fullTabBar.width);
  await planning.waitFor();
  await dashboard.click();
  await inbox.waitFor();
  assert.equal(await shortcutShadow(), 'none', 'Pinning does not add a frame to the empty Inbox shortcut');
  await page.getByRole('tab', { name: 'Planning' }).click();
  assert.deepEqual(await content.boundingBox(), docked);

  await toggle.click();
  await inbox.waitFor({ state: 'hidden' });
  assert.deepEqual(await content.boundingBox(), before);
  assert.deepEqual(await tabBar.boundingBox(), fullTabBar, 'Unpinning restores the full-width tab bar');
  await edge();
  await inbox.waitFor();
  await outside();
  await inbox.waitFor({ state: 'hidden' });
  await planning.waitFor();
});

test('The Inbox badge counts hidden arrivals and clears only after a sustained peek or a click', { timeout: 30_000 }, async t => {
  const { page, inbox, request } = await openInbox(t, { pinned: false });
  const toggle = page.getByRole('button', { name: 'Pin Inbox', exact: true });
  const badge = toggle.locator('.titlebar-shortcut-count');
  const content = await page.getByRole('tabpanel', { name: 'The Workspace', exact: true }).boundingBox();
  const edge = () => page.mouse.move(2, content.y + 20);
  const outside = () => page.mouse.move(content.x + content.width - 10, content.y + 20);
  const publish = next => request.evaluate((state, items) => state.publish(items), next);
  const newCase = (id, title) => ({ id, version: '1', title, provider: 'manual', addedAt: now, disposition: { kind: 'active' } });
  const attached = title => page.getByText(title, { exact: true }).waitFor({ state: 'attached' });
  await outside();
  await inbox.waitFor({ state: 'hidden' });
  await attached(items[0].title);

  const woke = items.map(item => item.disposition.kind === 'snoozed'
    ? { ...item, title: 'Existing case returned', disposition: { kind: 'active' } } : item);
  await publish(woke);
  await attached('Existing case returned');
  assert.equal(await badge.count(), 0, 'Returning from Snoozed is not a new addition');

  const hidden = [...woke, newCase('hidden-one', 'First hidden arrival'), newCase('hidden-two', 'Second hidden arrival')];
  await publish(hidden);
  await badge.getByText('2').waitFor();
  assert.equal(await toggle.getAttribute('aria-description'), '2 new cases');
  await edge();
  await inbox.waitFor();
  const duringPeek = [...hidden, newCase('visible', 'Arrival during a peek')];
  await publish(duringPeek);
  await inbox.getByRole('heading', { name: 'Arrival during a peek' }).waitFor();
  await page.waitForTimeout(1_600);
  assert.equal(await badge.textContent(), '2', 'A short peek and a visible arrival leave the badge unchanged');
  await outside();
  await inbox.waitFor({ state: 'hidden' });
  await page.waitForTimeout(100);
  await edge();
  await inbox.waitFor();
  await page.waitForTimeout(1_600);
  assert.equal(await badge.textContent(), '2', 'Separate peeks do not share the three-second timer');
  await badge.waitFor({ state: 'detached' });

  await outside();
  await inbox.waitFor({ state: 'hidden' });
  const next = [...duringPeek, newCase('hidden-three', 'Another hidden arrival')];
  await publish(next);
  await badge.getByText('1').waitFor();
  await edge();
  await inbox.waitFor();
  await inbox.getByRole('radio', { name: /^Snoozed/ }).click();
  assert.equal(await badge.count(), 0, 'An Inbox click clears the badge immediately');
});

test('Inbox width is adjustable in both modes and survives a reload', { timeout: 30_000 }, async t => {
  const { desktop, page } = await openInbox(t, { pinned: false });
  const window = await desktop.browserWindow(page);
  await window.evaluate(view => view.setContentSize(1100, 700));
  await page.waitForFunction(() => innerWidth === 1100);
  const toggle = page.getByRole('button', { name: 'Pin Inbox', exact: true });
  const sidebar = page.getByRole('complementary', { name: 'Workspace Inbox' });
  const divider = page.getByRole('separator', { name: 'Resize Inbox' });
  const content = page.getByRole('tabpanel', { name: 'The Workspace', exact: true });
  const tabBar = page.locator('.screen-tabbar');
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
  const beforeTabs = await tabBar.boundingBox();
  await dragBy(80);
  assert.equal(await width(), defaultWidth + 80);
  assert.equal((await sidebar.boundingBox()).width, defaultWidth + 80);
  assert.equal((await content.boundingBox()).width, before.width - 80);
  assert.equal((await tabBar.boundingBox()).x, beforeTabs.x + 80);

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
  const restored = await sidebar.boundingBox();
  assert.equal(restored.width, min + 16);
  assert.equal((await tabBar.boundingBox()).x, restored.x + restored.width);
});

test('Inbox and zone resize handles share their styling in both themes without changing the focused zone accent', { timeout: 30_000 }, async t => {
  const { desktop, page } = await openInbox(t, { pinned: false });
  await page.getByRole('button', { name: 'Split side by side', exact: true }).click();
  const pin = page.getByRole('button', { name: 'Pin Inbox', exact: true });
  await pin.click();
  const sidebar = page.getByRole('complementary', { name: 'Workspace Inbox' });
  const add = sidebar.getByRole('button', { name: 'Add', exact: true });
  const inboxDivider = page.getByRole('separator', { name: 'Resize Inbox' });
  const zoneDivider = page.getByRole('separator', { name: 'Resize zones' });
  const zone = page.locator('[data-zone-id]').filter({ has: page.getByRole('tab', { name: 'Tasks', exact: true }) });
  const addModule = zone.getByRole('button', { name: 'Add module', exact: true });
  const appearance = locator => locator.evaluate(el => {
    const { backgroundColor, borderRadius, boxShadow, cursor, outlineColor, outlineStyle, outlineWidth, width } = getComputedStyle(el);
    return { backgroundColor, borderRadius, boxShadow, cursor, outlineColor, outlineStyle, outlineWidth, width };
  });

  for (const [theme, accent] of [['light', 'rgb(33, 78, 151)'], ['dark', 'rgb(185, 212, 255)']]) {
    await desktop.evaluate(({ Menu, BrowserWindow }, id) => {
      Menu.getApplicationMenu().getMenuItemById(id).click({}, BrowserWindow.getAllWindows()[0], {});
    }, `theme-${theme}`);
    await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
    await page.waitForFunction(([button, color]) => getComputedStyle(button).backgroundColor === color, [await add.elementHandle(), accent]);
    await addModule.focus();
    assert.equal(await zone.evaluate(el => getComputedStyle(el).borderTopColor), accent);
    await pin.hover();
    const idle = await appearance(zoneDivider);
    assert.deepEqual(await appearance(inboxDivider), idle);
    await zoneDivider.hover();
    const hovered = await appearance(zoneDivider);
    assert.notEqual(hovered.backgroundColor, idle.backgroundColor);
    await inboxDivider.hover();
    assert.deepEqual(await appearance(inboxDivider), hovered);
    await pin.hover();
    await page.keyboard.press('Tab');
    await zoneDivider.focus();
    const focused = await appearance(zoneDivider);
    assert.equal(focused.outlineWidth, '2px');
    await inboxDivider.focus();
    assert.deepEqual(await appearance(inboxDivider), focused);
    await addModule.focus();
  }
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
  async function expectAdded(card, item) {
    const added = card.getByText('Added 2030-01-02 09:00:00', { exact: true });
    await added.waitFor();
    assert.equal(await added.locator('time').getAttribute('datetime'), new Date(item.addedAt).toISOString());
  }
  for (const item of items.slice(0, 3)) await expectAdded(row(list, item.title), item);
  for (const [filter, label, count] of [[active, 'Needs attention', '3'], [snoozed, 'Snoozed', '1'], [done, 'Done', '1']]) {
    assert.equal(await filter.getAttribute('title'), label);
    assert.equal(await filter.locator('svg[aria-hidden="true"]').count(), 1);
    assert.equal(await filter.locator('[data-slot="badge"]').count(), 0);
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
  const snoozedCase = row(list, items[3].title);
  await snoozedCase.getByText(/^Returns /).waitFor();
  await expectAdded(snoozedCase, items[3]);
  const wake = await snoozedCase.getByRole('button', { name: 'Wake now', exact: true }).boundingBox();
  const finish = await snoozedCase.getByRole('button', { name: 'Done', exact: true }).boundingBox();
  assert.ok(finish.x >= wake.x + wake.width, 'Done is to the right of Wake now');
  assert.deepEqual(await selected(), ['Snoozed 1']);
  await page.keyboard.press('End');
  await expectFocus(done);
  await page.keyboard.press('Enter');
  await row(list, items[4].title).waitFor();
  assert.deepEqual(await selected(), ['Done 1']);
  await page.keyboard.press('Enter');
  assert.deepEqual(await selected(), ['Done 1']);
  await page.keyboard.press('Tab');
  await expectFocus(inbox.getByRole('button', { name: 'Add', exact: true }));
  assert.equal(await inbox.getByRole('combobox', { name: 'Source filter' }).count(), 0);
  const card = row(list, items[4].title);
  await expectAdded(card, items[4]);
  await card.getByRole('heading').locator('svg').waitFor();
  assert.equal(await card.getByText('Web link', { exact: true }).count(), 0);
});

test('Inbox actions stay visible inside each card and remain reachable by keyboard', { timeout: 30_000 }, async t => {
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
  assert.equal(await opacity(footer), '1');
  const expectEditOpacity = async value => page.waitForFunction(([el, opacity]) => getComputedStyle(el).opacity === opacity,
    [await edit.elementHandle(), value]);
  await expectEditOpacity('0');
  const border = () => move.evaluate(el => getComputedStyle(el).borderTopColor);
  assert.equal(await border(), 'rgba(0, 0, 0, 0)');
  const cardBox = await current.boundingBox();
  const nextBox = await next.boundingBox();
  await current.getByRole('heading').hover();
  await expectEditOpacity('1');
  assert.notEqual(await border(), 'rgba(0, 0, 0, 0)');
  assert.deepEqual(await current.boundingBox(), cardBox);
  assert.deepEqual(await next.boundingBox(), nextBox);
  const actions = await footer.boundingBox();
  const deadline = await current.locator('[data-tone="info"]').boundingBox();
  const contentBottom = await current.locator('[data-slot="card"]').evaluate(el =>
    el.getBoundingClientRect().bottom - parseFloat(getComputedStyle(el).borderBottomWidth));
  assert.ok(Math.abs((actions.y - deadline.y - deadline.height) - (contentBottom - actions.y - actions.height)) < 1,
    'The action row has equal space below the deadline and above the inner card edge');
  assert.ok(actions.y + actions.height < nextBox.y, 'Actions do not overlap the next case');
  await edit.click();
  const editor = page.getByRole('dialog', { name: 'Edit case', exact: true });
  await editor.waitFor();
  await page.mouse.move(0, 0);
  await expectEditOpacity('1');
  await page.keyboard.press('Escape');
  await expectFocus(edit);
  assert.equal(await opacity(footer), '1');
  await page.keyboard.press('Shift+Tab');
  await expectFocus(current.getByRole('link'));
  await page.keyboard.press('Shift+Tab');
  await expectEditOpacity('0');
  await page.keyboard.press('Tab');
  await expectFocus(current.getByRole('link'));
  await page.keyboard.press('Tab');
  await expectFocus(edit);
  await expectEditOpacity('1');
  await page.keyboard.press('Shift+Tab');

  await inbox.evaluate(el => {
    el.style.maxWidth = '150px';
    el.style.maxHeight = '280px';
    el.scrollTop = el.scrollHeight;
  });
  const lastFooter = next.getByRole('group');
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

test('Done refreshes a Pi case after missed Inbox updates without closing a newer question', { timeout: 30_000 }, async t => {
  const { inbox, request } = await openInbox(t, { missChangeEvents: true });
  const [piCase, ...otherCases] = items;
  const oldCard = row(inbox, piCase.title);
  await oldCard.waitFor();
  const newer = { ...piCase, version: '2', stale: false };
  await request.evaluate((state, items) => state.publish(items), [newer, ...otherCases]);
  await oldCard.getByRole('button', { name: 'Done', exact: true }).click();
  await oldCard.getByText('Source offline').waitFor({ state: 'detached' });
  assert.equal(await oldCard.getByRole('alert').count(), 0, 'The error from the old version does not attach to the new question');
  assert.equal(await inbox.getByRole('button', { name: 'Undo', exact: true }).count(), 0);

  await oldCard.getByRole('button', { name: 'Done', exact: true }).click();
  await oldCard.waitFor({ state: 'detached' });
  await inbox.getByRole('radio', { name: 'Done 2', exact: true }).click();
  await oldCard.getByRole('button', { name: 'Reopen', exact: true }).waitFor();
  await inbox.getByRole('button', { name: 'Undo', exact: true }).click();
  await inbox.getByRole('radio', { name: 'Needs attention 3', exact: true }).click();
  await oldCard.getByRole('button', { name: 'Done', exact: true }).waitFor();
});

test('Done clears a resolved Pi case after a missed Inbox update', { timeout: 30_000 }, async t => {
  const { inbox, request } = await openInbox(t, { missChangeEvents: true });
  const [piCase, ...otherCases] = items;
  const card = row(inbox, piCase.title);
  await card.waitFor();
  await request.evaluate((state, items) => state.publish(items), otherCases);
  await card.getByRole('button', { name: 'Done', exact: true }).click();
  await card.waitFor({ state: 'detached' });
  assert.equal(await inbox.getByRole('button', { name: 'Undo', exact: true }).count(), 0);
});

const screenshots = process.env.WORKSPACE_TEST_INBOX_SURFACES_SCREENSHOTS;
test('Capture active and completed Inbox cards in both themes and widths', { timeout: 30_000, skip: !screenshots }, async t => {
  const { desktop, page, inbox } = await openInbox(t);
  const status = inbox.getByRole('radiogroup', { name: 'Inbox status' });
  const window = await desktop.browserWindow(page);
  await mkdir(screenshots, { recursive: true });
  for (const [width, height] of [[1100, 750], [720, 600]]) {
    await window.evaluate((view, size) => view.setContentSize(...size), [width, height]);
    await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
    for (const theme of ['light', 'dark']) {
      await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
      const capture = name => page.screenshot({ path: path.join(screenshots, `${name}-${theme}-${width}x${height}.png`), animations: 'disabled', scale: 'css' });
      await status.getByRole('radio', { name: /^Needs attention/ }).click();
      const github = row(inbox, items[1].title);
      await github.getByRole('heading').hover();
      assert.ok(await github.evaluate(li => [...li.querySelectorAll('button')].every(button => button.getBoundingClientRect().right <= li.getBoundingClientRect().right)));
      await capture('cards');
      await status.getByRole('radio', { name: /^Done/ }).click();
      await page.mouse.move(0, 0);
      await row(inbox, items[4].title).waitFor();
      await capture('done');
    }
  }
});
