const assert = require('node:assert/strict');
const { mkdir, mkdtemp, realpath, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const electron = require('electron');
const { _electron } = require('playwright');

const appDir = path.resolve(__dirname, '../..');
const screenshots = process.env.WORKSPACE_TEST_DASHBOARD_SCREENSHOTS;
const longTag = `branch:${'workspace-dashboard'.repeat(5)}`;
const card = (page, title) => page.getByRole('listitem').filter({
  has: page.getByRole('button', { name: new RegExp(`^${title}`) }),
});
const button = (scope, name) => scope.getByRole('button', { name, exact: true });

async function clickMenu(desktop, id) {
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

async function openDashboard(t, { empty = false, grouped = false } = {}) {
  const scratch = await realpath(await mkdtemp(path.join(tmpdir(), 'workspace-dashboard-')));
  const root = path.join(scratch, 'workspace');
  let desktop;
  t.after(async () => {
    try { await desktop?.close(); }
    finally { await rm(scratch, { recursive: true, force: true }); }
  });

  const scripts = path.join(root, '.agents/skills/the-workspace/scripts');
  const task = (id, title, tags, archived = false) => ({ id, title, tags, archived, path: path.join(root, 'tasks', id), error: null });
  const tasks = [task('archived', 'Archived fixture', [], true)];
  if (!empty) tasks.push(
    task('overview', 'Dashboard appearance and keyboard behavior', ['frontend', 'needs-review', 'status:In Progress', 'design']),
    task('wrap', `Long card ${'UnbrokenTitle'.repeat(6)}`, [longTag, 'custom-color']),
    task('plain', 'No tags or sessions', []),
  );
  if (grouped) {
    for (let i = 1; i <= 6; i++) tasks.push({ ...task(`child-${i}`, `Child ${i}`, []), parent: 'overview' });
    tasks.push(task('done', 'Completed work', ['status:Done']), { ...task('last', 'DEMO-42 — Last card', []), jira: 'https://example.invalid/browse/DEMO-42', epic: 'https://example.invalid/browse/DEMO-7' });
  }
  await Promise.all([scripts, path.join(root, 'tools'), path.join(root, '.the-workspace'), ...tasks.map(item => item.path)]
    .map(dir => mkdir(dir, { recursive: true })));
  await writeFile(path.join(root, 'tools/run-with-node.sh'), 'exec "$@"\n');
  await writeFile(path.join(root, '.the-workspace/settings.json'), JSON.stringify({ version: 1, tagSettings: [
    { pattern: '^frontend$', preset: 'blue' },
    { pattern: '^needs-review$', preset: 'danger', priority: 10, icon: 'trophy' },
    { pattern: '^custom-color$', background: 'amber-200', text: 'amber-900' },
  ] }));
  await writeFile(path.join(scripts, 'task.mjs'), `
    const tasks = ${JSON.stringify(tasks)};
    const [command, id] = process.argv.slice(2);
    if (command === 'list') console.log(JSON.stringify({ tasks }));
    else if (command === 'show') console.log(JSON.stringify({ ...tasks.find(task => task.id === id), markdown: '# Fixture' }));
    else throw new Error('Unexpected fixture CLI command');
  `);
  const { ELECTRON_RENDERER_URL, ...env } = process.env;
  desktop = await _electron.launch({
    executablePath: electron,
    args: [appDir, `--user-data-dir=${path.join(scratch, 'profile')}`, '--workspace-hidden-test-window'],
    env: { ...env, WORKSPACE_HC_BIN: path.join(scratch, 'missing-hc') },
  });
  const page = await desktop.firstWindow();
  page.setDefaultTimeout(5000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await desktop.evaluate(({ dialog, ipcMain }, root) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
    ipcMain.removeHandler('agent:activity');
    ipcMain.handle('agent:activity', () => [{
      context: { kind: 'task', id: 'overview' }, address: 't123',
      session: { kind: 'pi-session', key: 'fixture' }, activity: { state: 'working', question: false },
    }]);
  }, root);
  await clickMenu(desktop, 'open-workspace');
  await page.getByText(empty ? 'No active tasks.' : 'Working', { exact: true }).waitFor();
  return { desktop, page, window: await desktop.browserWindow(page) };
}

async function forEachDisplay({ desktop, page, window }, visit) {
  for (const [width, height] of [[664, 600], [1324, 700]]) {
    await window.evaluate((view, size) => view.setContentSize(...size), [width, height]);
    await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
    for (const theme of ['light', 'dark']) {
      await clickMenu(desktop, `theme-${theme}`);
      await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
      await visit(theme, width, height);
    }
  }
}

const capture = (page, state, theme, width, height) => page.screenshot({
  path: path.join(screenshots, `${state}-${theme}-${width}x${height}.png`), animations: 'disabled', scale: 'css',
});

test('Capture dashboard states in light and dark at two widths', { skip: !screenshots, timeout: 45_000 }, async t => {
  const instance = await openDashboard(t);
  const { page } = instance;
  const search = page.getByRole('searchbox', { name: 'Find tasks' });
  await card(page, 'Dashboard appearance').locator('svg.lucide-trophy').waitFor();
  await button(page, 'Pin task: No tags or sessions').click();
  await mkdir(screenshots, { recursive: true });
  await forEachDisplay(instance, async (...display) => {
    await page.mouse.move(1, 1);
    await page.locator(':focus').evaluateAll(nodes => nodes.forEach(node => node.blur()));
    await capture(page, 'tasks', ...display);
    await search.fill('does-not-match');
    await page.getByText('No matching tasks.', { exact: true }).waitFor();
    await capture(page, 'no-match', ...display);
    await search.press('Escape');
  });
  await button(page, 'Split top and bottom').click();
  const zone = page.getByRole('region', { name: 'Zone', exact: true }).nth(1);
  await button(zone, 'Tasks').waitFor();
  await forEachDisplay(instance, async (...display) => {
    await page.mouse.move(1, 1);
    await capture(page, 'empty-zone', ...display);
  });
});

test('Dashboard with only archived tasks preserves its empty message', { timeout: 30_000 }, async t => {
  const instance = await openDashboard(t, { empty: true });
  const { page } = instance;
  assert.equal(await page.getByRole('list', { name: 'Workspace tasks' }).count(), 0);
  assert.equal(await page.getByRole('searchbox', { name: 'Find tasks' }).count(), 0);
  if (screenshots) {
    await mkdir(screenshots, { recursive: true });
    await forEachDisplay(instance, (...display) => capture(page, 'no-active', ...display));
  }
});

test('Dashboard Card keeps separate keyboard and pointer actions over the whole card', { timeout: 30_000 }, async t => {
  const { page } = await openDashboard(t);
  const list = page.getByRole('list', { name: 'Workspace tasks' });
  const dashboard = page.getByRole('tab', { name: 'The Workspace' });
  const overview = card(page, 'Dashboard appearance');
  const overviewTitle = 'Dashboard appearance and keyboard behavior';
  const overviewTab = page.getByRole('tab', { name: /^Dashboard appearance and keyboard behavior/ });
  const plain = card(page, 'No tags or sessions');
  const plainTab = page.getByRole('tab', { name: 'No tags or sessions', exact: true });
  const open = overview.getByRole('button', { name: /^Dashboard appearance/ });
  const pin = button(overview, `Pin task: ${overviewTitle}`);
  const unpin = button(overview, `Unpin task: ${overviewTitle}`);
  assert.equal(await list.getByRole('listitem').count(), 3);
  assert.equal(await list.locator('button button').count(), 0);
  assert.equal(await overview.getByRole('button').count(), 2);
  assert.equal(await open.getAttribute('title'), 'overview');
  const surface = overview.locator('.task-card-slot');
  const background = () => surface.evaluate(el => getComputedStyle(el).backgroundColor);
  const rest = await background();
  await open.hover();
  assert.notEqual(await background(), rest);
  await open.press('Tab');
  await pin.and(page.locator(':focus-visible')).waitFor();
  assert.equal(await pin.evaluate(el => getComputedStyle(el).opacity), '1');
  await page.keyboard.press('Space');
  await unpin.waitFor();
  assert.equal(await overviewTab.count(), 0);
  await unpin.click();
  await pin.waitFor();
  assert.equal(await overviewTab.count(), 0);

  await open.press('Enter');
  await overviewTab.and(page.locator('[aria-selected="true"]')).waitFor();
  await dashboard.click();
  await overview.locator('[data-task-tag="frontend"]').click();
  await overviewTab.and(page.locator('[aria-selected="true"]')).waitFor();
  await dashboard.click();

  // The empty lower portion of an untagged card is still part of its open action.
  const area = await plain.boundingBox();
  await page.mouse.click(area.x + area.width / 2, area.y + area.height - 9);
  await plainTab.and(page.locator('[aria-selected="true"]')).waitFor();
  await dashboard.click();
  await button(plain, 'Pin task: No tags or sessions').click();
  await list.getByRole('listitem').first().getByRole('button', { name: 'Unpin task: No tags or sessions', exact: true }).waitFor();
  assert.equal(await dashboard.getAttribute('aria-selected'), 'true');

  await button(page, 'Split top and bottom').click();
  const emptyZone = page.getByRole('region', { name: 'Zone', exact: true }).nth(1);
  assert.deepEqual(await emptyZone.locator('[data-slot="empty"] button').allTextContents(), ['Tasks', 'Files']);
  await button(emptyZone, 'Tasks').press('Enter');
  await emptyZone.getByRole('list', { name: 'Workspace tasks' }).waitFor();
});

test('Dashboard reorders on prompt activity without moving a pinned task below it', async t => {
  const { desktop, page } = await openDashboard(t);
  const first = page.getByRole('list', { name: 'Workspace tasks' }).getByRole('listitem').first();
  await desktop.evaluate(({ ipcMain, BrowserWindow }) => {
    ipcMain.removeHandler('agent:task-prompt-times');
    ipcMain.handle('agent:task-prompt-times', () => new Map([['plain', 100], ['overview', 50]]));
    BrowserWindow.getAllWindows()[0].webContents.send('agent:activity-changed');
  });
  await button(first, 'Pin task: No tags or sessions').waitFor();
  assert.equal(await first.locator('time').getAttribute('datetime'), new Date(100).toISOString());
  assert.match(await first.locator('time').getAttribute('title'), /^Latest prompt in group: .+/);
  assert.equal(await first.locator('time svg').count(), 1);
  await button(page, 'Pin task: Dashboard appearance and keyboard behavior').click();
  await button(first, 'Unpin task: Dashboard appearance and keyboard behavior').waitFor();
});

test('Dashboard packs shorter columns, expands subtasks and reveals completed work', async t => {
  const { page, window } = await openDashboard(t, { grouped: true });
  await window.evaluate(win => win.setContentSize(820, 750));
  const list = page.getByRole('list', { name: 'Workspace tasks' });
  const child = list.getByRole('button', { name: 'Child 6', exact: true });
  assert.equal(await child.count(), 0);
  await button(page, 'Collapse all').click();
  assert.equal(await list.getByText('Child 1', { exact: true }).count(), 0);
  await button(page, 'Expand all').click();
  const group = list.locator('[data-slot="card"]').first();
  const backgrounds = () => group.evaluate(card => [card, ...card.querySelectorAll('.task-card-slot')].map(el => getComputedStyle(el).backgroundColor));
  await page.getByRole('searchbox').hover();
  const rest = await backgrounds();
  for (const index of [1, 2]) {
    await button(list, `Child ${index}`).hover();
    const hovered = await backgrounds();
    assert.deepEqual(hovered.flatMap((color, i) => color === rest[i] ? [] : [i]), [index + 1]);
  }
  await page.getByRole('radio', { name: /Working 1/ }).click();
  assert.equal(await list.locator(':scope > li').count(), 1);
  assert.equal(await list.locator('[data-working="true"]').count(), 1);
  await page.getByRole('radio', { name: /Waiting 0/ }).click();
  await page.getByText('No matching tasks.').waitFor();
  await page.getByRole('radio', { name: /All 4/ }).click();
  await button(list, 'Show 2 more').click();
  await child.waitFor();
  const done = list.getByRole('button', { name: /^Completed work/ });
  assert.equal(await done.count(), 0);
  await page.getByRole('checkbox', { name: 'Show completed' }).click();
  await done.waitFor();
  await page.waitForFunction(() => {
    const [first, second, third] = document.querySelectorAll('ul[aria-label="Workspace tasks"] > li');
    const rect = el => el.getBoundingClientRect();
    return rect(third).left === rect(second).left && rect(third).top > rect(second).bottom && rect(third).top < rect(first).bottom;
  });
  await window.evaluate(win => win.setContentSize(2560, 900));
  await page.waitForFunction(() => {
    const grid = document.querySelector('ul[aria-label="Workspace tasks"]');
    return [5, 6].includes(getComputedStyle(grid).gridTemplateColumns.split(' ').length);
  });
  const jira = list.getByRole('link', { name: 'DEMO-42', exact: true });
  assert.equal(await jira.getAttribute('href'), 'https://example.invalid/browse/DEMO-42');
  assert.equal(await list.locator('button a, button button').count(), 0);
  const more = button(list, 'More Jira links');
  assert.ok(Math.abs((await jira.boundingBox()).y - (await more.boundingBox()).y) < 6);
  await more.click();
  await page.getByRole('link', { name: 'Epic: DEMO-7' }).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('radio', { name: /Working 1/ }).click();
  await button(page, 'Collapse all').click();
  await page.reload();
  await page.getByRole('radio', { name: /Working 1/, checked: true }).waitFor();
  assert.equal(await page.getByRole('checkbox', { name: 'Show completed' }).isChecked(), true);
  await button(page, 'Expand all').click();
  await child.waitFor();
  await button(list, 'Show fewer').click();
  assert.equal(await child.count(), 0);
});

test('Dashboard Badge preserves tag priority, wrapping, sizing, tooltips and colors', { timeout: 30_000 }, async t => {
  const instance = await openDashboard(t);
  const { page } = instance;
  const overview = card(page, 'Dashboard appearance');
  const wrap = card(page, 'Long card');
  const frontend = overview.locator('[data-task-tag="frontend"]');
  const custom = wrap.locator('[data-task-tag="custom-color"]');
  const long = wrap.locator(`[data-task-tag="${longTag}"]`);
  await overview.locator('[data-task-tag="needs-review"] svg.lucide-trophy').waitFor();
  assert.deepEqual(await overview.locator('[data-task-tag]').allTextContents(), ['needs-review', 'frontend', 'In Progress', 'design']);
  assert.equal(await long.getAttribute('title'), longTag);
  assert.equal(await long.getAttribute('data-slot'), 'badge');
  const colors = node => {
    const { backgroundColor, color, borderTopColor } = getComputedStyle(node);
    return [backgroundColor, color, borderTopColor];
  };
  let lightPreset;
  let lightCustom;
  await forEachDisplay(instance, async theme => {
    const themePreset = await frontend.evaluate(colors);
    const themeCustom = await custom.evaluate(colors);
    if (theme === 'light') {
      lightPreset = themePreset;
      lightCustom = themeCustom;
    } else {
      assert.ok(themePreset.every((color, index) => color !== lightPreset[index]));
      assert.deepEqual(themeCustom, lightCustom);
    }
    assert.deepEqual(await frontend.evaluate(el => [getComputedStyle(el).fontSize, el.offsetHeight]), ['11px', 22]);
    assert.ok(await long.evaluate(el => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getClientRects().length > 1 && el.scrollWidth <= el.clientWidth;
    }), 'Long badge wraps without clipping');
    const bounds = await wrap.boundingBox();
    const tagBounds = await long.boundingBox();
    assert.ok(tagBounds.x >= bounds.x && tagBounds.x + tagBounds.width <= bounds.x + bounds.width);
  });
});
