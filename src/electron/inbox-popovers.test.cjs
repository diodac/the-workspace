const assert = require('node:assert/strict');
const { mkdir, mkdtemp, realpath, rm, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { test } = require('node:test');
const electron = require('electron');
const { _electron } = require('playwright');

const appDir = path.resolve(__dirname, '../..');
const outDir = path.join(appDir, 'out');

async function openInbox(t, { mockWallClock = false } = {}) {
  await mkdir(outDir, { recursive: true });
  const scratch = await realpath(await mkdtemp(path.join(outDir, 'inbox-fixture-')));
  const root = path.join(scratch, 'workspace');
  let desktop;
  t.after(async () => {
    try { await desktop?.close(); }
    finally { await rm(scratch, { recursive: true, force: true }); }
  });

  const scripts = path.join(root, '.agents/skills/the-workspace/scripts');
  await mkdir(scripts, { recursive: true });
  await mkdir(path.join(root, 'tools'), { recursive: true });
  await mkdir(path.join(root, 'tasks'), { recursive: true });
  await writeFile(path.join(root, 'tools/run-with-node.sh'), 'exec "$@"\n');
  await writeFile(path.join(scripts, 'task.mjs'), 'console.log(JSON.stringify({ tasks: [] }));\n');
  desktop = await _electron.launch({
    executablePath: electron,
    args: [appDir, `--user-data-dir=${path.join(scratch, 'profile')}`, '--workspace-hidden-test-window'],
    env: { ...process.env, WORKSPACE_HC_BIN: path.join(scratch, 'missing-hc') },
  });
  const page = await desktop.firstWindow();
  page.setDefaultTimeout(5000);
  const clock = mockWallClock ? await desktop.evaluateHandle(() => {
    const realNow = Date.now;
    const clock = { offset: 0 };
    Date.now = () => realNow() + clock.offset;
    return clock;
  }) : undefined;
  await desktop.evaluate(({ dialog }, root) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
  }, root);
  await desktop.evaluate(async ({ BrowserWindow, Menu }) => {
    const deadline = Date.now() + 5000;
    do {
      const item = Menu.getApplicationMenu().getMenuItemById('open-workspace');
      if (item.enabled) {
        const window = BrowserWindow.getAllWindows()[0];
        Menu.getApplicationMenu().getMenuItemById('show-performance').click({}, window, {});
        item.click({}, window, {});
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    } while (Date.now() < deadline);
    throw new Error('Open Workspace menu did not become enabled.');
  });
  await page.getByRole('button', { name: 'Add module', exact: true }).click();
  await page.getByRole('button', { name: 'Show Inbox', exact: true }).click();
  const inbox = page.getByRole('region', { name: 'Inbox', exact: true });
  const add = inbox.getByRole('button', { name: 'Add', exact: true });
  const addPanel = page.getByRole('dialog', { name: 'Add case', exact: true });
  const editPanel = page.getByRole('dialog', { name: 'Edit case', exact: true });
  const snoozePanel = page.getByRole('dialog', { name: 'Snooze until', exact: true });
  return { desktop, page, inbox, add, addPanel, editPanel, snoozePanel, clock };
}

const title = panel => panel.getByRole('textbox', { name: 'Title', exact: true });
const link = panel => panel.getByLabel('Link (optional)', { exact: true });
const deadline = panel => panel.getByLabel('Deadline (optional)', { exact: true });
const save = panel => panel.getByRole('button', { name: 'Save', exact: true });
const cancel = panel => panel.getByRole('button', { name: 'Cancel', exact: true });
const preset = panel => panel.getByRole('button', { name: 'In 30 mins', exact: true });
const custom = panel => panel.getByRole('button', { name: 'Custom…', exact: true });
const date = panel => panel.getByLabel('Date', { exact: true });
const caseRow = (inbox, name) => inbox.getByRole('listitem').filter({ has: inbox.page().getByRole('heading', { name, exact: true }) });
async function openEdit(row) {
  await row.hover();
  await row.getByRole('button', { name: 'Edit', exact: true }).click();
}
const snooze = row => row.getByRole('button', { name: /^Snooze:/ });

async function assertFocus(locator) {
  await locator.page().waitForFunction(element => element === document.activeElement, await locator.elementHandle());
}

async function addCase({ inbox, add, addPanel }, name, fields = {}) {
  await add.click();
  await title(addPanel).fill(name);
  if (fields.url) await link(addPanel).fill(fields.url);
  if (fields.due) await deadline(addPanel).fill(fields.due);
  await save(addPanel).click();
  await addPanel.waitFor({ state: 'hidden' });
  const row = caseRow(inbox, name);
  await row.waitFor();
  return row;
}

test('Inbox popovers keep focus, dismissal and validation', { timeout: 30_000 }, async t => {
  const fixture = await openInbox(t);
  const { page, inbox, add, addPanel, editPanel, snoozePanel } = fixture;
  await add.click();
  await assertFocus(title(addPanel));
  await save(addPanel).click();
  assert.ok(await title(addPanel).evaluate(input => input.validity.valueMissing));
  await title(addPanel).fill('Never saved');
  await link(addPanel).fill('not a URL');
  await save(addPanel).click();
  assert.ok(await link(addPanel).evaluate(input => input.validity.typeMismatch));
  await link(addPanel).fill('ftp://example.invalid/checklist');
  await save(addPanel).click();
  await addPanel.getByRole('alert').filter({ hasText: 'Enter a valid HTTP(S) link or leave it blank.' }).waitFor();
  await cancel(addPanel).click();
  await addPanel.waitFor({ state: 'hidden' });
  await assertFocus(add);
  await add.press('Enter');
  await assertFocus(title(addPanel));
  assert.equal(await title(addPanel).inputValue(), '');
  assert.equal(await addPanel.getByRole('alert').count(), 0);
  await page.keyboard.press('Escape');
  await addPanel.waitFor({ state: 'hidden' });
  await assertFocus(add);

  const due = '2030-01-02T12:30';
  const url = 'https://example.invalid/checklist';
  const row = await addCase(fixture, 'Review checklist', { url, due });
  await assertFocus(add);
  await row.getByRole('button', { name: 'Open link' }).waitFor();
  await row.locator('time').waitFor();
  await openEdit(row);
  await assertFocus(title(editPanel));
  assert.equal(await title(editPanel).inputValue(), 'Review checklist');
  assert.equal(await link(editPanel).inputValue(), url);
  assert.equal(await deadline(editPanel).inputValue(), due);
  await inbox.getByRole('heading', { name: 'Review checklist' }).click();
  await editPanel.waitFor({ state: 'hidden' });
  await openEdit(row);
  await link(editPanel).fill('');
  await deadline(editPanel).fill('');
  await save(editPanel).click();
  await editPanel.waitFor({ state: 'hidden' });
  await row.getByRole('button', { name: 'Open link' }).waitFor({ state: 'hidden' });
  await row.locator('time').waitFor({ state: 'hidden' });

  await row.hover();
  await snooze(row).click();
  await assertFocus(preset(snoozePanel));
  await custom(snoozePanel).click();
  await assertFocus(date(snoozePanel));
  await snoozePanel.getByRole('button', { name: 'Back', exact: true }).click();
  await assertFocus(preset(snoozePanel));
  await custom(snoozePanel).click();
  await page.keyboard.press('Escape');
  await snoozePanel.waitFor({ state: 'hidden' });
  await assertFocus(snooze(row));
  await snooze(row).press('Enter');
  await assertFocus(preset(snoozePanel));
  await custom(snoozePanel).click();
  const future = await date(snoozePanel).inputValue();
  await date(snoozePanel).fill(await date(snoozePanel).getAttribute('min'));
  const time = snoozePanel.getByLabel('Time', { exact: true });
  await time.fill('00:00');
  const submit = snoozePanel.getByRole('button', { name: 'Snooze', exact: true });
  await submit.click();
  const error = snoozePanel.getByRole('alert').filter({ hasText: 'Choose a future time within the next 30 days.' });
  await error.waitFor();
  await date(snoozePanel).fill(future);
  await error.waitFor({ state: 'hidden' });
  await time.fill('16:35');
  await submit.click();
  await row.waitFor({ state: 'hidden' });
  await inbox.getByRole('radio', { name: /^Snoozed/ }).click();
  await row.getByText(`Returns ${future} 16:35:00`).waitFor();
});

test('Inbox restores expired snoozes on system resume without waiting for the timer', { timeout: 30_000 }, async t => {
  const fixture = await openInbox(t, { mockWallClock: true });
  const { desktop, inbox, snoozePanel, clock } = fixture;
  const expired = await addCase(fixture, 'Review after 30 minutes');
  const future = await addCase(fixture, 'Review after an hour');
  for (const [row, option] of [[expired, 'In 30 mins'], [future, 'In 1 hour']]) {
    await row.hover();
    await snooze(row).click();
    await snoozePanel.getByRole('button', { name: option, exact: true }).click();
    await row.waitFor({ state: 'hidden' });
  }
  await inbox.getByRole('radio', { name: 'Snoozed 2', exact: true }).waitFor();
  // Advance wall time in the main process without firing its timers.
  await clock.evaluate(clock => { clock.offset = 31 * 60_000; });
  await desktop.evaluate(({ powerMonitor }) => powerMonitor.emit('resume'));
  await expired.waitFor();
  await inbox.getByRole('radio', { name: 'Snoozed 1', exact: true }).click();
  await future.waitFor();
});

const screenshots = process.env.WORKSPACE_TEST_INBOX_POPOVER_SCREENSHOTS;
test('Capture Inbox popovers in both themes and window sizes', { timeout: 30_000, skip: !screenshots }, async t => {
  const fixture = await openInbox(t);
  const { desktop, page, add, addPanel, editPanel, snoozePanel } = fixture;
  const row = await addCase(fixture, 'Review onboarding checklist', {
    url: 'https://example.invalid/onboarding', due: '2030-01-02T12:30',
  });
  await page.clock.setFixedTime(new Date(2029, 10, 15, 10));
  await mkdir(screenshots, { recursive: true });
  const window = await desktop.browserWindow(page);
  const capture = async (panel, name, width, height) => {
    const box = await panel.boundingBox();
    assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height,
      `${name} must fit in ${width}x${height}: ${JSON.stringify(box)}`);
    await page.screenshot({ path: path.join(screenshots, `${name}.png`), animations: 'disabled', scale: 'css' });
  };
  for (const [width, height] of [[1100, 750], [720, 600]]) {
    await window.evaluate((view, [width, height]) => view.setContentSize(width, height), [width, height]);
    await page.waitForFunction(([width, height]) => innerWidth === width && innerHeight === height, [width, height]);
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      const suffix = `${theme}-${width}x${height}`;
      await add.click();
      await assertFocus(title(addPanel));
      await capture(addPanel, `add-${suffix}`, width, height);
      await cancel(addPanel).click();
      await openEdit(row);
      await assertFocus(title(editPanel));
      await capture(editPanel, `edit-${suffix}`, width, height);
      await cancel(editPanel).click();
      await row.hover();
      await snooze(row).click();
      await assertFocus(preset(snoozePanel));
      await capture(snoozePanel, `snooze-${suffix}`, width, height);
      await custom(snoozePanel).click();
      await assertFocus(date(snoozePanel));
      await capture(snoozePanel, `snooze-custom-${suffix}`, width, height);
      await page.keyboard.press('Escape');
      await snoozePanel.waitFor({ state: 'hidden' });
    }
  }
});
