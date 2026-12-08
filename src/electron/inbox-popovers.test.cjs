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
  await page.getByRole('button', { name: 'Pin Inbox', exact: true }).click();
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
  if (fields.note) await addPanel.getByRole('textbox', { name: 'Note (optional)' }).fill(fields.note);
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
  const trigger = await add.boundingBox();
  const popover = await addPanel.boundingBox();
  assert.ok(Math.abs(popover.x - trigger.x) < 1, 'Add case aligns with the left edge of its trigger');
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
  await row.getByRole('link', { name: 'example.invalid' }).waitFor();
  const dueTime = row.locator('[data-slot="badge"][data-tone] time');
  await dueTime.waitFor();
  const addedTime = row.getByText(/^Added /).locator('time');
  const addedAt = await addedTime.getAttribute('datetime');
  assert.ok(addedAt);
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
  await row.getByRole('link').waitFor({ state: 'hidden' });
  await dueTime.waitFor({ state: 'hidden' });
  assert.equal(await addedTime.getAttribute('datetime'), addedAt);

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

test('Inbox notes appear below the title and brighten on pointer or keyboard focus', { timeout: 30_000 }, async t => {
  const fixture = await openInbox(t);
  const { page, editPanel } = fixture;
  const note = 'Compare with Tuesday.';
  const row = await addCase(fixture, 'Review the rollout', { note });
  const body = row.getByText(note, { exact: true });
  const heading = row.getByRole('heading');
  const color = locator => locator.evaluate(el => getComputedStyle(el).color);
  await page.mouse.move(0, 0);
  const muted = await color(body);
  const foreground = await color(heading);
  assert.notEqual(muted, foreground);
  const bounds = await body.boundingBox();
  const titleBounds = await heading.boundingBox();
  assert.ok(bounds.y >= titleBounds.y + titleBounds.height);
  const noteElement = await body.elementHandle();
  const editButton = row.getByRole('button', { name: 'Edit', exact: true });
  const timing = locator => locator.evaluate(el => {
    const { transitionDuration, transitionTimingFunction } = getComputedStyle(el);
    return [transitionDuration.split(',')[0], transitionTimingFunction.split(',')[0]];
  });
  assert.deepEqual(await timing(body), await timing(editButton));
  const expectColor = expected => page.waitForFunction(([el, value]) => getComputedStyle(el).color === value, [noteElement, expected]);
  await heading.hover();
  await expectColor(foreground);
  assert.deepEqual(await body.boundingBox(), bounds);
  await page.mouse.move(0, 0);
  await expectColor(muted);
  await editButton.focus();
  await expectColor(foreground);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await body.evaluate(el => getComputedStyle(el).transitionDuration), '0s');
  await openEdit(row);
  const editNote = editPanel.getByRole('textbox', { name: 'Note (optional)' });
  assert.equal(await editNote.inputValue(), note);
  await editNote.fill('');
  await save(editPanel).click();
  await body.waitFor({ state: 'detached' });
});

test('Now pins stay above incoming cases and follow the workspace limit in Settings', { timeout: 30_000 }, async t => {
  const fixture = await openInbox(t);
  const { desktop, inbox, page } = fixture;
  const now = inbox.getByRole('region', { name: 'Now', exact: true });
  const queue = inbox.getByRole('list', { name: 'Cases', exact: true });
  const pin = row => row.getByRole('button', { name: 'Pin to Now', exact: true });
  const first = await addCase(fixture, 'First task to focus on');
  await pin(first).click();
  await now.getByRole('heading', { name: 'First task to focus on' }).waitFor();
  const second = await addCase(fixture, 'New case');
  await pin(second).waitFor({ state: 'detached' });
  assert.equal(await now.getByRole('listitem').count(), 1);
  await now.getByRole('button', { name: 'Unpin from Now', exact: true }).click();
  await pin(second).waitFor();
  await pin(first).click();
  await pin(second).waitFor({ state: 'detached' });

  async function changeLimit(old, next) {
    await desktop.evaluate(({ BrowserWindow, Menu }) => {
      Menu.getApplicationMenu().getMenuItemById('open-settings').click({}, BrowserWindow.getAllWindows()[0], {});
    });
    await page.getByRole('dialog', { name: 'Jira Cloud' }).getByRole('button', { name: 'Inbox', exact: true }).click();
    const settings = page.getByRole('dialog', { name: 'Inbox settings' });
    const input = settings.getByRole('spinbutton', { name: 'Now limit' });
    await input.waitFor();
    await page.waitForFunction(([el, value]) => el.value === value, [await input.elementHandle(), String(old)]);
    await input.fill(String(next));
    await settings.getByRole('button', { name: 'Save Inbox settings' }).click();
    await settings.waitFor({ state: 'hidden' });
  }
  await changeLimit(1, 2);
  await pin(second).click();
  await now.getByRole('heading', { name: 'New case', exact: true }).waitFor();
  const third = await addCase(fixture, 'Another arrival');
  await queue.getByRole('heading', { name: 'Another arrival' }).waitFor();
  assert.deepEqual(await now.getByRole('heading', { level: 3 }).allTextContents(), ['First task to focus on', 'New case']);
  await changeLimit(2, 0);
  await now.waitFor({ state: 'hidden' });
  await queue.getByRole('heading', { name: 'First task to focus on' }).waitFor();
  assert.equal(await pin(third).count(), 0);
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
