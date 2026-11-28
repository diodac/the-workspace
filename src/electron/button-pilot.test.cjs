const assert = require('node:assert/strict');
const { mkdir, mkdtemp, realpath, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const electron = require('electron');
const { _electron } = require('playwright');

async function openPilot(t) {
  const scratch = await realpath(await mkdtemp(path.join(tmpdir(), 'workspace-button-')));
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
  await desktop.evaluate(async ({ BrowserWindow, dialog, Menu }, root) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
    const menu = Menu.getApplicationMenu();
    const open = menu.getMenuItemById('open-workspace');
    const deadline = Date.now() + 5000;
    while (!open.enabled && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
    if (!open.enabled) throw new Error('Open Workspace menu did not become enabled.');
    open.click({}, BrowserWindow.getAllWindows()[0], {});
  }, root);
  await page.getByRole('button', { name: 'Pin Inbox', exact: true }).click();
  const inbox = page.getByRole('region', { name: 'Inbox', exact: true });
  const footer = page.getByRole('contentinfo', { name: 'Application status' });
  return { desktop, page, inbox, footer, add: button(inbox, 'Add'), addPanel: dialog(page, 'Add case') };
}

const button = (within, name) => within.getByRole('button', { name, exact: true });
const dialog = (page, name) => page.getByRole('dialog', { name, exact: true });
const title = panel => panel.getByRole('textbox', { name: 'Title', exact: true });
const caseRow = (inbox, name) => inbox.getByRole('listitem').filter({ has: inbox.page().getByRole('heading', { name, exact: true }) });

async function expectFocus(locator) {
  await locator.page().waitForFunction(element => element === document.activeElement, await locator.elementHandle());
}

async function expectButton(locator, variant, size, height) {
  assert.deepEqual(await locator.evaluate(element => ({
    tag: element.tagName, variant: element.dataset.variant, size: element.dataset.size,
    height: element.getBoundingClientRect().height,
  })), { tag: 'BUTTON', variant, size, height });
}

async function expectIconButton(locator, variant) {
  await expectButton(locator, variant, 'icon-xs', 24);
  assert.deepEqual(await locator.evaluate(element => ({
    width: element.getBoundingClientRect().width, text: element.textContent.trim(), icons: element.querySelectorAll('svg').length,
  })), { width: 24, text: '', icons: 1 });
}

test('Inbox Button pilot preserves keyboard activation, selection, and focus', { timeout: 30_000 }, async t => {
  const { page, inbox, add, addPanel } = await openPilot(t);
  await expectButton(add, 'inbox-primary', 'compact', 32);
  await add.focus();
  await page.keyboard.press('Space');
  const input = title(addPanel);
  await expectFocus(input);
  await input.fill('Replace this title');
  await page.keyboard.press('ControlOrMeta+a');
  assert.deepEqual(await input.evaluate(el => [el.selectionStart, el.selectionEnd]), [0, 18]);
  await page.keyboard.insertText('Keyboard fixture');
  await expectButton(button(addPanel, 'Cancel'), 'compact-outline', 'compact', 32);
  await button(addPanel, 'Cancel').focus();
  await page.keyboard.press('Tab');
  const save = button(addPanel, 'Save');
  await expectFocus(save);
  await expectButton(save, 'inbox-primary', 'compact', 32);
  assert.ok(await save.evaluate(el => el.matches(':focus-visible')));
  await page.waitForFunction(el => getComputedStyle(el).boxShadow !== 'none', await save.elementHandle());
  await page.keyboard.press('Enter');
  await addPanel.waitFor({ state: 'hidden' });
  await expectFocus(add);

  const row = caseRow(inbox, 'Keyboard fixture');
  const edit = button(row, 'Edit');
  await expectButton(edit, 'compact-outline', 'xs', 24);
  await expectIconButton(button(row, 'Snooze: Keyboard fixture'), 'compact-outline');
  await edit.focus();
  await page.keyboard.press('Enter');
  const editPanel = dialog(page, 'Edit case');
  await expectFocus(title(editPanel));
  await page.keyboard.press('Escape');
  await editPanel.waitFor({ state: 'hidden' });
  await expectFocus(edit);

  const remove = button(row, 'Delete');
  assert.equal(await remove.count(), 0, 'Only completed cases can be deleted');
  const done = button(row, 'Done');
  await expectIconButton(done, 'inbox-done');
  await done.press('Enter');
  await row.waitFor({ state: 'hidden' });
  const filter = inbox.getByRole('radiogroup', { name: 'Inbox status' }).getByRole('radio', { name: /^Done/ });
  await filter.press('Space');
  await row.waitFor();
  assert.equal(await filter.getAttribute('aria-checked'), 'true');
  await expectButton(button(row, 'Reopen'), 'compact-outline', 'xs', 24);
  await expectIconButton(remove, 'destructive');
  const undoDelete = button(inbox, 'Undo deletion: Keyboard fixture');
  const placeholder = inbox.getByRole('status').filter({ hasText: 'Removing “Keyboard fixture”…' });
  await remove.press('Enter');
  await placeholder.waitFor();
  await row.waitFor({ state: 'detached' });
  await expectFocus(undoDelete);
  await page.waitForFunction(el => !el.hasAttribute('aria-disabled'), await undoDelete.elementHandle());
  await page.keyboard.press('Enter');
  await row.waitFor();
  await expectFocus(remove);
  await page.waitForFunction(el => !el.hasAttribute('aria-disabled'), await remove.elementHandle());
  await page.keyboard.press('Enter');
  await placeholder.waitFor();
  await placeholder.waitFor({ state: 'detached', timeout: 8_000 });
  await inbox.getByRole('heading', { name: 'Nothing marked done' }).waitFor();
  await page.reload();
  await inbox.getByRole('heading', { name: 'Nothing marked done' }).waitFor();
});

test('Status Button pilot preserves popover keyboard behavior and disabled refresh', { timeout: 30_000 }, async t => {
  const { page, desktop, footer } = await openPilot(t);
  const window = await desktop.browserWindow(page);
  await window.evaluate(view => view.setContentSize(720, 600));
  await page.waitForFunction(() => innerWidth === 720);
  for (const [name, panelName] of [
    ['Repositories', 'Repository synchronization'], ['Pi sessions', 'Pi session details'], ['Performance monitor', 'Performance details'],
  ]) {
    const trigger = button(footer, name);
    const panel = dialog(page, panelName);
    await expectButton(trigger, 'compact-ghost', 'status', 24);
    assert.ok(await trigger.evaluate(el => el.getBoundingClientRect().right <= innerWidth), `${name} fits the narrow footer`);
    const rest = await trigger.evaluate(el => getComputedStyle(el).backgroundColor);
    await trigger.hover();
    await page.waitForFunction(([el, rest]) => getComputedStyle(el).backgroundColor !== rest, [await trigger.elementHandle(), rest]);
    await trigger.press('Space');
    await panel.waitFor();
    assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'hidden' });
    await expectFocus(trigger);
    assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
  }

  // Hold the busy state deterministically in this isolated Electron process.
  const calls = await desktop.evaluateHandle(({ ipcMain }) => {
    const state = { count: 0 };
    ipcMain.removeHandler('repositories:refresh');
    ipcMain.handle('repositories:refresh', (event, root) => {
      state.count++;
      event.sender.send('repositories:changed', { root, running: true, entries: [] });
    });
    return state;
  });
  await button(footer, 'Repositories').press('Enter');
  const refresh = button(dialog(page, 'Repository synchronization'), 'Refresh now');
  await expectButton(refresh, 'compact-outline', 'status', 24);
  await refresh.press('Enter');
  await refresh.page().waitForFunction(el => el.disabled && Number(getComputedStyle(el).opacity) === 0.5, await refresh.elementHandle());
  await refresh.evaluate(el => { el.focus(); el.click(); });
  assert.equal(await calls.evaluate(state => state.count), 1);
});

// The original Inbox palette from 1063594, including the action-specific hover colors.
const palettes = {
  light: { primary: ['214e97', 'ffffff'], primaryHover: '193f80', link: 'rgb(32, 92, 166)', doneHover: ['e8f6ef', '18593b'] },
  dark: { primary: ['b9d4ff', '132a4d'], primaryHover: 'd4e5ff', link: 'rgb(148, 198, 255)', doneHover: ['20392e', 'b7eed1'] },
};

async function expectColors(locator, ...colors) {
  const expected = colors.map(hex => `rgb(${hex.match(/../g).map(pair => parseInt(pair, 16)).join(', ')})`);
  await locator.page().waitForFunction(([element, expected]) => {
    const { backgroundColor, color, borderTopColor } = getComputedStyle(element);
    return [backgroundColor, color, borderTopColor].slice(0, expected.length).every((actual, index) => actual === expected[index]);
  }, [await locator.elementHandle(), expected]);
}

const screenshots = process.env.WORKSPACE_TEST_BUTTON_SCREENSHOTS;
test('Preserve the Inbox palette in both themes and widths', { timeout: 30_000 }, async t => {
  const { desktop, page, inbox, footer, add, addPanel } = await openPilot(t);
  await add.click();
  await title(addPanel).fill('Review onboarding checklist');
  await addPanel.getByLabel('Link (optional)', { exact: true }).fill('https://example.invalid/onboarding');
  await button(addPanel, 'Save').click();
  const row = caseRow(inbox, 'Review onboarding checklist');
  await row.waitFor();
  const link = row.getByRole('link', { name: 'example.invalid' });
  assert.equal(await link.getAttribute('href'), 'https://example.invalid/onboarding');
  assert.equal(await button(row, 'Open link').count(), 0);
  const done = button(row, 'Done');
  const save = button(addPanel, 'Save');
  const repositories = button(footer, 'Repositories');
  const repoPanel = dialog(page, 'Repository synchronization');
  const window = await desktop.browserWindow(page);
  if (screenshots) await mkdir(screenshots, { recursive: true });
  for (const [width, height] of [[1100, 750], [720, 600]]) {
    await window.evaluate((view, dimensions) => view.setContentSize(...dimensions), [width, height]);
    await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
    for (const [theme, palette] of Object.entries(palettes)) {
      await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
      const capture = async (name, target) => {
        const box = await target.boundingBox();
        assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height,
          `${name} must fit in ${width}x${height}: ${JSON.stringify(box)}`);
        if (screenshots) await page.screenshot({ path: path.join(screenshots, `${name}-${theme}-${width}x${height}.png`), animations: 'disabled', scale: 'css' });
      };
      await row.getByRole('heading').hover();
      await expectColors(add, ...palette.primary);
      assert.deepEqual(await link.evaluate(el => [getComputedStyle(el).color, getComputedStyle(el).textDecorationLine]), [palette.link, 'underline']);
      const actions = row.getByRole('group');
      assert.equal(await actions.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
      await capture('inbox', actions);
      await done.hover();
      await expectColors(done, ...palette.doneHover);
      await capture('done-hover', row.getByRole('group'));
      await add.hover();
      await expectColors(add, palette.primaryHover, palette.primary[1]);
      await add.click();
      await expectFocus(title(addPanel));
      await expectColors(save, ...palette.primary);
      await capture('add', addPanel);
      await save.hover();
      await expectColors(save, palette.primaryHover, palette.primary[1]);
      await capture('save-hover', addPanel);
      await button(addPanel, 'Cancel').click();
      await repositories.click();
      await repoPanel.getByText('No reference repositories.').waitFor();
      await capture('status', repoPanel);
      await page.keyboard.press('Escape');
      await repoPanel.waitFor({ state: 'hidden' });
    }
  }
});
