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

async function openInbox(t, { holdSnapshot = false } = {}) {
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
  await page.getByRole('button', { name: 'Open Inbox', exact: true }).click();
  return { desktop, page, inbox: page.getByRole('region', { name: 'Inbox', exact: true }), request };
}

const row = (inbox, name) => inbox.getByRole('listitem').filter({ has: inbox.page().getByRole('heading', { name, exact: true }) });

async function expectFocus(locator) {
  await locator.page().waitForFunction(element => element === document.activeElement, await locator.elementHandle());
}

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
  assert.equal(await status.locator('[data-slot="badge"]').count(), 3);

  const selected = () => status.getByRole('radio', { checked: true }).allTextContents();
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

test('Inbox surfaces announce loading as status and failures as alerts', { timeout: 30_000 }, async t => {
  const { inbox, request } = await openInbox(t, { holdSnapshot: true });
  const empty = inbox.locator('[data-slot="empty"]');
  await empty.getByRole('status').filter({ hasText: 'Loading Inbox…' }).waitFor();
  assert.equal(await inbox.getByRole('alert').count(), 0);
  await request.evaluate(state => { state.reject(new Error('Cannot load cases.')); });
  await empty.getByRole('alert').filter({ hasText: 'Cannot load cases.' }).waitFor();
  assert.equal(await inbox.getByRole('status').count(), 0);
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
