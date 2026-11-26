const assert = require('node:assert/strict');
const { mkdir, mkdtemp, realpath, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const electron = require('electron');
const { _electron } = require('playwright');

const appDir = path.resolve(__dirname, '../..');
const screenshots = process.env.WORKSPACE_TEST_ZONE_POPOVER_SCREENSHOTS;

async function clickAppMenu(desktop, id) {
  await desktop.evaluate(async ({ BrowserWindow, Menu }, id) => {
    const deadline = Date.now() + 5000;
    do {
      const item = Menu.getApplicationMenu()?.getMenuItemById(id);
      if (item?.enabled) {
        item.click({}, BrowserWindow.getAllWindows()[0], {});
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    } while (Date.now() < deadline);
    throw new Error(`Application menu item ${id} did not become enabled`);
  }, id);
}

async function openDashboard(t) {
  const scratch = await realpath(await mkdtemp(path.join(tmpdir(), 'workspace-zone-picker-')));
  const root = path.join(scratch, 'workspace');
  let desktop;
  t.after(async () => {
    try { await desktop?.close(); }
    finally { await rm(scratch, { recursive: true, force: true }); }
  });

  const scripts = path.join(root, '.agents/skills/the-workspace/scripts');
  const task = { id: 'sample', title: 'Sample task', path: path.join(root, 'tasks/sample'), tags: [], archived: false, error: null };
  await Promise.all([scripts, path.join(root, 'tools'), task.path].map(dir => mkdir(dir, { recursive: true })));
  await writeFile(path.join(root, 'tools/run-with-node.sh'), 'exec "$@"\n');
  await writeFile(path.join(root, 'dashboard-notes.md'), '# Dashboard notes\n');
  await writeFile(path.join(scripts, 'task.mjs'), `console.log(JSON.stringify({ tasks: [${JSON.stringify(task)}] }));\n`);
  desktop = await _electron.launch({
    executablePath: electron,
    args: [appDir, `--user-data-dir=${path.join(scratch, 'profile')}`, '--workspace-hidden-test-window'],
    env: { ...process.env, WORKSPACE_HC_BIN: path.join(scratch, 'missing-hc') },
  });
  const page = await desktop.firstWindow();
  page.setDefaultTimeout(5000);
  await desktop.evaluate(({ dialog }, root) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
  }, root);
  await clickAppMenu(desktop, 'open-workspace');
  await page.getByRole('searchbox', { name: 'Find tasks' }).waitFor();
  return { desktop, page, window: await desktop.browserWindow(page) };
}

test('Dashboard Files opens at the workspace root and restores its preview', { timeout: 25_000 }, async t => {
  const { page } = await openDashboard(t);
  const zones = page.getByRole('region', { name: 'Zone', exact: true });
  await zones.getByRole('button', { name: 'Split side by side' }).click();
  const source = zones.first();
  const target = zones.last();
  await target.locator('[data-slot="empty"]').getByRole('button', { name: 'Browse files' }).click();
  await target.getByRole('tab', { name: 'Files', exact: true, selected: true }).waitFor();
  const note = target.getByRole('button', { name: 'dashboard-notes.md', exact: true });
  const heading = target.getByRole('heading', { name: 'Dashboard notes' });
  await note.click();
  await heading.waitFor();
  await source.getByRole('tab', { name: 'Tasks', exact: true, selected: true }).waitFor();

  await page.reload();
  await target.getByRole('tab', { name: 'Files', exact: true, selected: true }).waitFor();
  await heading.waitFor();
  await target.getByRole('button', { name: 'Add module', exact: true }).click();
  await page.getByRole('dialog', { name: 'Add module' }).getByRole('button', { name: 'Browse files' }).click();
  await target.getByText('Select a file to preview.').waitFor();
  await target.getByRole('button', { name: 'Recent previews' }).click();
  await page.getByRole('dialog', { name: 'Recent previews' }).getByRole('button', { name: /File\s+dashboard-notes\.md/ }).click();
  await heading.waitFor();
});

for (const [layout, split] of [['side-by-side', 'Split side by side'], ['top-and-bottom', 'Split top and bottom']]) {
  test(`Add module keeps placement, focus and selection (${layout})`, { timeout: 30_000 }, async t => {
    const { desktop, page, window } = await openDashboard(t);
    const zones = page.getByRole('region', { name: 'Zone', exact: true });
    const source = zones.first();
    const target = zones.nth(1);
    const search = source.getByRole('searchbox', { name: 'Find tasks' });
    await source.getByRole('button', { name: split }).click();
    await target.getByRole('heading', { name: 'Empty zone' }).waitFor();

    const trigger = target.getByRole('button', { name: 'Add module', exact: true });
    const picker = page.getByRole('dialog', { name: 'Add module', exact: true });
    const options = picker.getByRole('button');
    const tasks = picker.getByRole('button', { name: 'Show Tasks' });
    const inbox = picker.getByRole('button', { name: 'Show Inbox' });
    const focus = page.locator(':focus');
    const closed = () => picker.waitFor({ state: 'detached' });
    if (screenshots) await mkdir(screenshots, { recursive: true });

    for (const [size, width] of [['narrow', 664], ['wide', 1324]]) {
      await window.evaluate((view, width) => view.setContentSize(width, 650), width);
      await page.waitForFunction(width => innerWidth === width, width);
      for (const theme of ['light', 'dark']) {
        await clickAppMenu(desktop, `theme-${theme}`);
        await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
        await trigger.press('Enter');
        await tasks.and(focus).waitFor();
        assert.deepEqual(await options.allTextContents(), ['Show Tasks', 'Show Inbox', 'Browse files']);
        const panel = await picker.boundingBox();
        const anchor = await trigger.boundingBox();
        assert.ok(Math.abs(panel.y - (anchor.y + anchor.height + 4)) < 1, 'Picker opens 4px below the trigger');
        assert.ok(Math.abs(panel.x + panel.width - (anchor.x + anchor.width)) < 1, 'Picker aligns to the end of the trigger');
        assert.ok(panel.x >= 8 && panel.x + panel.width <= width - 8, 'Picker stays within the viewport');
        if (screenshots) {
          await page.screenshot({ path: path.join(screenshots, `${layout}-${size}-${theme}.png`), animations: 'disabled', scale: 'css' });
        }

        await page.keyboard.press('Tab');
        await inbox.and(focus).waitFor();
        await page.keyboard.press('Shift+Tab');
        await tasks.and(focus).waitFor();
        await page.keyboard.press('Escape');
        await closed();
        await trigger.and(focus).waitFor();

        await trigger.click();
        await picker.waitFor();
        await search.click();
        await closed();
        await search.and(focus).waitFor();
      }
    }

    // Keyboard and pointer activate exactly one module in the zone that opened the picker.
    await trigger.press('Space');
    await tasks.and(focus).waitFor();
    await page.keyboard.press('Tab');
    await inbox.and(focus).waitFor();
    await page.keyboard.press('Enter');
    await closed();
    await trigger.and(focus).waitFor();
    await target.getByRole('tab', { name: 'Inbox', selected: true }).waitFor();
    assert.equal(await target.getByRole('tab').count(), 1);

    await trigger.click();
    await tasks.click();
    await closed();
    await trigger.and(focus).waitFor();
    await target.getByRole('tab', { name: 'Tasks', selected: true }).waitFor();
    assert.equal(await target.getByRole('tab').count(), 2);
    await source.getByRole('tab', { name: 'Tasks', selected: true }).waitFor();
    assert.equal(await source.getByRole('tab').count(), 1);
  });
}
