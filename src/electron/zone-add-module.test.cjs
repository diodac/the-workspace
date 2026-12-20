const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { mkdir, mkdtemp, readFile, realpath, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const electron = require('electron');
const { _electron } = require('playwright');

const appDir = process.env.WORKSPACE_TEST_APP_DIR || path.resolve(__dirname, '../..');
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
  await writeFile(path.join(scripts, 'task.mjs'), `const task = ${JSON.stringify(task)};\nconsole.log(JSON.stringify(process.argv[2] === 'show' ? { ...task, markdown: '# Sample task' } : { tasks: [task] }));\n`);
  desktop = await _electron.launch({
    executablePath: electron,
    args: [appDir, `--user-data-dir=${path.join(scratch, 'profile')}`, '--workspace-hidden-test-window'],
    env: { ...process.env, PI_CODING_AGENT_DIR: path.join(scratch, 'pi'), WORKSPACE_HC_BIN: path.join(scratch, 'missing-hc') },
  });
  const page = await desktop.firstWindow();
  page.setDefaultTimeout(5000);
  await desktop.evaluate(({ dialog }, root) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
  }, root);
  await clickAppMenu(desktop, 'open-workspace');
  await page.getByRole('searchbox', { name: 'Find tasks' }).waitFor();
  return { desktop, page, root, scratch, window: await desktop.browserWindow(page) };
}

test('Pi menu recommends missing packages and refreshes personal settings without installing', async t => {
  const { desktop, page, scratch } = await openDashboard(t);
  await page.evaluate(() => { navigator.clipboard.writeText = async value => { window.copiedCommand = value; }; });
  await clickAppMenu(desktop, 'pi-extensions');
  const dialog = page.getByRole('dialog', { name: 'Recommended Pi extensions' });
  const copy = dialog.getByRole('button', { name: 'Copy install command for pi-tidy' });
  await copy.click();
  assert.equal(await page.evaluate(() => window.copiedCommand), 'pi install git:github.com/diodac/pi-tidy@workspace-keep-replies');
  await mkdir(path.join(scratch, 'pi'), { recursive: true });
  const file = path.join(scratch, 'pi/settings.json');
  await writeFile(file, JSON.stringify({ packages: ['npm:pi-tidy', { source: 'npm:pi-image-paste@1.0.0' }] }));
  const refresh = dialog.getByRole('button', { name: 'Refresh' });
  await refresh.click();
  await dialog.getByText('Other version or source', { exact: true }).waitFor();
  await dialog.getByText('Configured', { exact: true }).waitFor();
  assert.equal(await copy.count(), 0);
  await writeFile(file, '{');
  await refresh.click();
  await dialog.getByRole('alert').waitFor();
  assert.equal(await dialog.getByRole('button', { name: /Copy install command/ }).count(), 0);
  await dialog.getByRole('button', { name: 'Done' }).click();
  await dialog.waitFor({ state: 'hidden' });
});

test('Dashboard Files opens at the workspace root and restores its preview', { timeout: 25_000 }, async t => {
  const { page } = await openDashboard(t);
  const zones = page.getByRole('region', { name: 'Zone', exact: true });
  await zones.getByRole('button', { name: 'Split side by side' }).click();
  const source = zones.first();
  const target = zones.last();
  await target.locator('[data-slot="empty"]').getByRole('button', { name: 'Files', exact: true }).click();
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
  await page.getByRole('dialog', { name: 'Add module' }).getByRole('button', { name: 'Files', exact: true }).click();
  await target.getByText('Select a file to preview.').waitFor();
  await target.getByRole('button', { name: 'Recent previews' }).click();
  await page.getByRole('dialog', { name: 'Recent previews' }).getByRole('button', { name: /File\s+dashboard-notes\.md/ }).click();
  await heading.waitFor();
});

test('native file drops copy files into the displayed folder without overwrite', { timeout: 25_000 }, async t => {
  const { page, window, root, scratch } = await openDashboard(t);
  assert.equal(await window.evaluate(view => view.isVisible()), false);
  const destination = path.join(root, 'uploads');
  const source = path.join(scratch, 'new-note.md');
  const duplicate = path.join(scratch, 'existing.txt');
  await mkdir(destination);
  await Promise.all([writeFile(source, '# Dropped note\n'), writeFile(duplicate, 'Do not replace'), writeFile(path.join(destination, 'existing.txt'), 'Keep')]);
  const zones = page.getByRole('region', { name: 'Zone', exact: true });
  await zones.first().getByRole('button', { name: 'Split side by side' }).click();
  const zone = zones.last();
  await zone.getByRole('button', { name: 'Files', exact: true }).click();
  await zone.getByRole('button', { name: 'uploads', exact: true }).click();
  const list = zone.getByRole('group', { name: 'Directory entries' });
  await list.getByRole('button', { name: 'existing.txt', exact: true }).waitFor();
  const rect = await list.boundingBox();
  assert.ok(rect);
  await assert.rejects(page.evaluate(root => window.workspace.copyDroppedFiles(root, 'uploads'), root), /requires a file drop/);
  await list.evaluate(element => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(['fake'], 'fake.txt'));
    element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
  });
  const cdp = await page.context().newCDPSession(page);
  const data = { items: [], files: [source, duplicate], dragOperationsMask: 1 };
  const point = { x: rect.x + rect.width * 0.5, y: rect.y + rect.height * 0.5 };
  for (const type of ['dragEnter', 'dragOver']) await cdp.send('Input.dispatchDragEvent', { type, ...point, data });
  await page.waitForFunction(() => document.querySelector('[data-file-drop-directory="uploads"]')?.dataset.dropHighlighted === 'true');
  await cdp.send('Input.dispatchDragEvent', { type: 'drop', ...point, data });
  await list.getByRole('status').filter({ hasText: 'Copied 1 file. Skipped 1.' }).waitFor();
  await list.getByText('existing.txt — already exists', { exact: true }).waitFor();
  await list.getByRole('button', { name: 'new-note.md', exact: true }).click();
  await zone.getByRole('heading', { name: 'Dropped note', exact: true }).waitFor();
  assert.equal(await readFile(source, 'utf8'), '# Dropped note\n');
  assert.equal(await readFile(path.join(destination, 'new-note.md'), 'utf8'), '# Dropped note\n');
  assert.equal(await readFile(path.join(destination, 'existing.txt'), 'utf8'), 'Keep');
  await assert.rejects(readFile(path.join(destination, 'fake.txt')), { code: 'ENOENT' });
  await assert.rejects(readFile(path.join(root, 'new-note.md')), { code: 'ENOENT' });
});

test('file menu attaches to the chosen Pi draft without sending terminal input', { timeout: 25_000 }, async t => {
  const { desktop, page, root } = await openDashboard(t);
  const taskId = 'sample';
  const file = 'sample notes.md';
  await writeFile(path.join(root, 'tasks', taskId, file), 'notes');
  const ids = { files: randomUUID(), author: randomUUID(), reviewer: randomUUID() };
  const calls = await desktop.evaluateHandle(({ ipcMain }, ids) => {
    const received = { fileDrafts: [], terminalInput: [], observed: [] };
    function mock(name, handler) { ipcMain.removeHandler(name); ipcMain.handle(name, handler); }
    mock('terminal:attach', (_event, _root, _context, target) => ({ attachment: target.key, browserAvailable: false }));
    mock('terminal:read', () => new Promise(() => {}));
    for (const name of ['visibility', 'resize', 'colors', 'detach']) mock(`terminal:${name}`, () => {});
    mock('terminal:write', (_event, ...args) => { received.terminalInput.push(args); });
    mock('pi:view-state', (_event, id) => {
      if (!received.observed.includes(id)) received.observed.push(id);
      return { sessionId: id === ids.reviewer ? 'reviewer-conversation' : 'author-conversation', historySessionId: null, apps: [] };
    });
    mock('pi:append-file-draft', (_event, root, context, ref, path) => {
      received.fileDrafts.push({ root, context, ref, path });
      return 'reference';
    });
    return received;
  }, ids);
  await page.evaluate(({ root, taskId, ids }) => {
    const files = { id: ids.files, value: 'files' };
    const author = { id: ids.author, value: 'pi', title: 'Author Pi' };
    const reviewer = { id: ids.reviewer, value: 'pi', title: 'Reviewer Pi' };
    const zone = (selected, ...others) => ({ kind: 'zone', id: crypto.randomUUID(), modules: [selected, ...others], activeId: selected.id });
    localStorage.setItem(`workspace-task-layout:v1:${JSON.stringify([root, taskId, false])}`, JSON.stringify({
      tree: { kind: 'split', id: crypto.randomUUID(), direction: 'side-by-side', ratio: 0.5, first: zone(files), second: zone(author, reviewer) },
    }));
  }, { root, taskId, ids });
  await page.getByRole('button', { name: /^Sample task/ }).click();
  const row = page.getByRole('group', { name: 'Directory entries' }).getByRole('button', { name: file, exact: true });
  const deadline = Date.now() + 5000;
  while ((await calls.jsonValue()).observed.length < 2) {
    assert.ok(Date.now() < deadline, 'Both fixture Pi conversations must connect');
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  await row.click({ button: 'right' });
  const menu = page.getByRole('menu', { name: `Actions for ${file}`, exact: true });
  const attach = menu.getByRole('menuitem').first();
  assert.equal(await attach.textContent(), 'Attach to Pi draft');
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  assert.deepEqual((await calls.jsonValue()).fileDrafts, []);
  await row.click({ button: 'right' });
  await attach.hover();
  await page.getByRole('menuitem', { name: /^Reviewer Pi/ }).click();
  await page.getByRole('tab', { name: 'Reviewer Pi', exact: true, selected: true }).waitFor();
  await page.getByText('File reference added to the Pi draft.', { exact: true }).waitFor();
  const received = await calls.jsonValue();
  assert.deepEqual(received.fileDrafts, [{ root, context: { kind: 'task', id: taskId },
    ref: { attachment: ids.reviewer, sessionId: 'reviewer-conversation' }, path: `tasks/${taskId}/${file}` }]);
  assert.deepEqual(received.terminalInput, []);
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
    const tasks = picker.getByRole('button', { name: 'Tasks', exact: true });
    const files = picker.getByRole('button', { name: 'Files', exact: true });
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
        assert.deepEqual(await options.allTextContents(), ['Tasks', 'Files']);
        const panel = await picker.boundingBox();
        const anchor = await trigger.boundingBox();
        assert.ok(Math.abs(panel.y - (anchor.y + anchor.height + 4)) < 1, 'Picker opens 4px below the trigger');
        assert.ok(Math.abs(panel.x + panel.width - (anchor.x + anchor.width)) < 1, 'Picker aligns to the end of the trigger');
        assert.ok(panel.x >= 8 && panel.x + panel.width <= width - 8, 'Picker stays within the viewport');
        if (screenshots) {
          await page.screenshot({ path: path.join(screenshots, `${layout}-${size}-${theme}.png`), animations: 'disabled', scale: 'css' });
        }

        await page.keyboard.press('Tab');
        await files.and(focus).waitFor();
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
    await files.and(focus).waitFor();
    await page.keyboard.press('Enter');
    await closed();
    await trigger.and(focus).waitFor();
    await target.getByRole('tab', { name: 'Files', selected: true }).waitFor();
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
