const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { mkdir, mkdtemp, realpath, rm, writeFile } = require('node:fs/promises');
const { createServer } = require('node:http');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { promisify } = require('node:util');
const electron = require('electron');
const { _electron } = require('playwright');

const appDir = path.resolve(__dirname, '../..');
const screenshots = process.env.WORKSPACE_TEST_REMAINING_FIELD_SCREENSHOTS;
const exec = promisify(execFile);
const button = (within, name) => within.getByRole('button', { name, exact: true });
const focused = locator => locator.and(locator.page().locator(':focus')).waitFor();
const settings = { site: 'https://demo.atlassian.net', email: 'demo@example.test', tokenType: 'scoped' };

async function clickMenu(desktop, id) {
  await desktop.evaluate(async ({ BrowserWindow, Menu }, id) => {
    const deadline = Date.now() + 5000;
    do {
      const item = Menu.getApplicationMenu().getMenuItemById(id);
      if (item?.enabled) { item.click({}, BrowserWindow.getAllWindows()[0], {}); return; }
      await new Promise(resolve => setTimeout(resolve, 25));
    } while (Date.now() < deadline);
    throw new Error(`Application menu item ${id} is not enabled`);
  }, id);
}

async function openFixture(t) {
  const scratch = await realpath(await mkdtemp(path.join(tmpdir(), 'workspace-fields-')));
  const root = path.join(scratch, 'workspace');
  const scripts = path.join(root, '.agents/skills/the-workspace/scripts');
  const primary = { id: 'search-target', title: 'Field fixture', tags: ['frontend'], path: path.join(root, 'tasks/search-target'), archived: false, error: null };
  const other = { ...primary, id: 'other', title: 'Other task', tags: [], path: path.join(root, 'tasks/other') };
  let desktop;
  const requests = [];
  const site = createServer((request, response) => {
    if (!['/first', '/second'].includes(request.url)) { response.writeHead(404).end(); return; }
    requests.push(request.url);
    const title = request.url === '/first' ? 'First local page' : 'Second local page';
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html><title>${title}</title><p>${title}</p>`);
  });
  t.after(async () => {
    try { await desktop?.close(); }
    finally {
      if (site.listening) await new Promise(resolve => site.close(resolve));
      await rm(scratch, { recursive: true, force: true });
    }
  });
  await Promise.all([scripts, primary.path, other.path, path.join(root, 'tools')].map(dir => mkdir(dir, { recursive: true })));
  await writeFile(path.join(root, 'tools/run-with-node.sh'), 'exec "$@"\n');
  await writeFile(path.join(scripts, 'task.mjs'), `
    const tasks = ${JSON.stringify([primary, other])};
    if (process.argv[2] === 'list') console.log(JSON.stringify({ tasks }));
    else if (process.argv[2] === 'show') {
      const task = tasks.find(({ id }) => id === process.argv[3]);
      if (!task) throw new Error('Unknown task');
      console.log(JSON.stringify({ ...task, markdown: '# ' + task.title }));
    } else throw new Error('Unexpected task command');
  `);
  // A changed checkout and a clean checkout exercise switching without remote Git access.
  for (const id of ['alpha', 'beta']) {
    const cwd = path.join(primary.path, 'worktrees/review', id);
    await mkdir(cwd, { recursive: true });
    await exec('git', ['init', '-q'], { cwd });
    if (id === 'alpha') await writeFile(path.join(cwd, 'first.txt'), 'A local change.\n');
  }
  await new Promise((resolve, reject) => site.listen(0, '127.0.0.1', resolve).once('error', reject));
  const origin = `http://127.0.0.1:${site.address().port}`;
  const { ELECTRON_RENDERER_URL, ...env } = process.env;
  desktop = await _electron.launch({
    executablePath: electron,
    args: [appDir, `--user-data-dir=${path.join(scratch, 'profile')}`, '--workspace-hidden-test-window'],
    env: { ...env, WORKSPACE_HC_BIN: path.join(scratch, 'missing-hc') },
  });
  const page = await desktop.firstWindow();
  page.setDefaultTimeout(6000);
  const window = await desktop.browserWindow(page);
  await desktop.evaluate(({ dialog, ipcMain }, { root, settings }) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
    // Only the fixture handles settings; do not read from Keychain or send Jira requests.
    ipcMain.removeHandler('jira:settings');
    ipcMain.handle('jira:settings', () => settings);
  }, { root, settings });
  await clickMenu(desktop, 'open-workspace');
  await page.evaluate(({ root, taskId }) => {
    const browser = { id: crypto.randomUUID(), value: 'browser' };
    const git = { id: crypto.randomUUID(), value: 'git' };
    localStorage.setItem(`workspace-task-layout:v1:${JSON.stringify([root, taskId, false])}`, JSON.stringify({
      tree: { kind: 'zone', id: crypto.randomUUID(), modules: [browser, git], activeId: browser.id },
    }));
  }, { root, taskId: primary.id });
  return { desktop, page, window, origin, requests };
}

async function checkoutGeometry(checkout) {
  return checkout.evaluate(select => ({
    tag: select.tagName,
    appearance: getComputedStyle(select).appearance,
    icons: select.parentElement.querySelectorAll('[data-slot="native-select-icon"]').length,
  }));
}

const searchbox = page => page.getByRole('searchbox', { name: 'Find tasks' });
const addressField = page => page.getByRole('combobox', { name: 'Browser address' });
const checkoutField = page => page.getByRole('combobox', { name: 'Checkout' });
const dashboardTab = page => page.getByRole('tab', { name: 'The Workspace', exact: true });
const taskCard = page => page.getByRole('button', { name: /^Field fixture/ });
const moduleTab = (page, name) => page.getByRole('tab', { name, exact: true });

test('Remaining fields keep dashboard shortcuts, Browser submission and native checkout selection', { timeout: 25_000 }, async t => {
  const { page, origin, requests } = await openFixture(t);
  const search = searchbox(page);
  await search.waitFor();
  assert.equal(await search.getAttribute('data-slot'), 'input');
  await page.keyboard.press('ControlOrMeta+f');
  await focused(search);
  await search.fill('no match');
  await page.getByText('No matching tasks.', { exact: true }).waitFor();
  await search.press('Escape');
  await focused(search);
  assert.equal(await search.inputValue(), '');
  await search.fill('FRONTEND search-target');
  await search.press('Enter');

  const address = addressField(page);
  await address.waitFor();
  assert.equal(await address.getAttribute('data-slot'), 'input');
  assert.equal(await address.getAttribute('spellcheck'), 'false');
  const go = button(page.getByRole('region', { name: 'Workspace Browser' }), 'Go');
  assert.ok(await go.isDisabled());
  await address.fill(`${origin}/first`);
  await address.press('Enter');
  await moduleTab(page, 'First local page').waitFor();
  assert.equal(await address.evaluate(node => node === document.activeElement), false);
  await address.fill(`${origin}/second`);
  await go.click();
  await moduleTab(page, 'Second local page').waitFor();
  assert.deepEqual(requests, ['/first', '/second']);

  await moduleTab(page, 'Git changes').click();
  const checkout = checkoutField(page);
  await checkout.locator('option[value="worktrees/review/alpha"]').waitFor({ state: 'attached' });
  assert.equal(await checkout.getAttribute('data-slot'), 'native-select');
  assert.deepEqual(await checkoutGeometry(checkout), { tag: 'SELECT', appearance: 'none', icons: 1 });
  await button(page, 'Text view').click();
  await button(page, 'New ? · first.txt').click();
  await page.getByText('+A local change.', { exact: false }).waitFor();
  await checkout.selectOption('worktrees/review/beta');
  assert.equal(await checkout.inputValue(), 'worktrees/review/beta');
  await page.getByText('Working tree clean', { exact: true }).waitFor();
  await page.getByText('Select a changed file.', { exact: true }).waitFor();
});

test('Jira fields keep explicit labels and native validation', { timeout: 20_000 }, async t => {
  const { desktop, page } = await openFixture(t);
  await searchbox(page).waitFor();
  await clickMenu(desktop, 'open-settings');
  const jira = page.getByRole('dialog', { name: 'Jira Cloud' });
  await button(jira, 'Disconnect Jira').waitFor();
  for (const [name, type] of [['Jira site URL', 'url'], ['Atlassian account email', 'email'], ['API token', 'password']]) {
    const field = jira.getByLabel(name, { exact: true });
    assert.equal(await field.getAttribute('data-slot'), 'input');
    assert.deepEqual(await field.evaluate(el => [el.labels[0].dataset.slot, el.labels[0].htmlFor, el.id, el.type, el.required]),
      ['label', await field.getAttribute('id'), await field.getAttribute('id'), type, true]);
    await jira.getByText(name, { exact: true }).click();
    await focused(field);
  }
  const email = jira.getByLabel('Atlassian account email');
  await email.fill('not an email');
  assert.equal(await email.evaluate(el => el.validity.typeMismatch), true);
  const tokenType = jira.getByRole('combobox', { name: 'API token type' });
  assert.equal(await tokenType.getAttribute('data-slot'), 'native-select');
  assert.deepEqual(await checkoutGeometry(tokenType), { tag: 'SELECT', appearance: 'none', icons: 1 });
  await tokenType.selectOption('unscoped');
  assert.equal(await tokenType.inputValue(), 'unscoped');
});

test('Capture dashboard, Browser toolbar and Git checkout at two window sizes and themes', { timeout: 30_000, skip: !screenshots }, async t => {
  const { desktop, page, window, origin } = await openFixture(t);
  await mkdir(screenshots, { recursive: true });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const search = searchbox(page);
  await search.waitFor();
  await taskCard(page).click();
  const address = addressField(page);
  await address.fill(`${origin}/first`);
  await address.press('Enter');
  await moduleTab(page, 'First local page').waitFor();
  await moduleTab(page, 'Git changes').click();
  const checkout = checkoutField(page);
  await checkout.locator('option[value="worktrees/review/alpha"]').waitFor({ state: 'attached' });
  await button(page, 'Text view').click();
  for (const [width, height] of [[664, 650], [1324, 650]]) {
    await window.evaluate((view, size) => view.setContentSize(...size), [width, height]);
    await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
    for (const theme of ['light', 'dark']) {
      await clickMenu(desktop, `theme-${theme}`);
      await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
      const capture = async (name, field) => {
        const box = await field.boundingBox();
        assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height,
          `${name} field fits within ${width}x${height}: ${JSON.stringify(box)}`);
        await page.screenshot({ path: path.join(screenshots, `${name}-${theme}-${width}x${height}.png`), animations: 'disabled', scale: 'css' });
      };
      await dashboardTab(page).click();
      await page.keyboard.press('ControlOrMeta+f');
      await focused(search);
      await search.fill('frontend');
      await capture('dashboard-search', search);
      await moduleTab(page, 'Field fixture').click();
      await moduleTab(page, 'First local page').click();
      await address.click();
      await address.fill('http://localhost:3000/preview'); // Stable screenshot text; do not navigate away from the fixture.
      await capture('browser-address', address);
      await moduleTab(page, 'Git changes').click();
      await capture('git-checkout', checkout);
    }
  }
});
