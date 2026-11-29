const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { test } = require('node:test');
const { _electron } = require('playwright');
const electron = require('electron');

const appDir = path.resolve(__dirname, '../..');
const taskId = 'history-fixture';

async function workspace(root, title) {
  const scripts = path.join(root, '.agents/skills/the-workspace/scripts');
  const task = path.join(root, 'tasks', taskId);
  await Promise.all([scripts, task, path.join(root, 'tools')].map(dir => mkdir(dir, { recursive: true })));
  await writeFile(path.join(root, 'tools/run-with-node.sh'), 'exec "$@"\n');
  await writeFile(path.join(scripts, 'task.mjs'), `
    const task = ${JSON.stringify({ id: taskId, title, path: task, tags: [], archived: false, error: null })};
    if (process.argv[2] === 'list') console.log(JSON.stringify({ tasks: [task] }));
    else if (process.argv[2] === 'show') console.log(JSON.stringify({ ...task, markdown: '# Fixture' }));
    else throw new Error('Unexpected task command');
  `);
}

async function seed(page, root, url) {
  await page.evaluate(({ root, taskId, url }) => {
    const modules = Array.from({ length: 2 }, () => ({ id: crypto.randomUUID(), value: 'browser' }));
    const activeId = modules[0].id;
    localStorage.setItem(`workspace-task-layout:v1:${JSON.stringify([root, taskId, false])}`, JSON.stringify({
      tree: { kind: 'zone', id: crypto.randomUUID(), modules, activeId }, browserUrls: url ? { [activeId]: url } : {},
    }));
  }, { root, taskId, url });
}

async function menu(desktop, id) {
  const deadline = Date.now() + 6000;
  do {
    if (await desktop.evaluate(({ Menu, BrowserWindow }, id) => {
      const item = Menu.getApplicationMenu().getMenuItemById(id);
      if (!item?.enabled) return false;
      item.click({}, BrowserWindow.getAllWindows()[0], {});
      return true;
    }, id)) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  } while (Date.now() < deadline);
  assert.fail(`Application menu item ${id} is not enabled`);
}

async function poll(check, message) {
  const deadline = Date.now() + 6000;
  do {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 30));
  } while (Date.now() < deadline);
  assert.fail(message);
}

function localSite(handler) {
  const requested = [];
  const held = new Map();
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/favicon.ico') { res.writeHead(204).end(); return; }
    requested.push(req.url);
    res.setHeader('cache-control', 'no-store');
    if (handler?.(url, res, held)) return;
    const status = url.pathname === '/server-error' ? 500 : 200;
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' });
    const html = `<!doctype html><title>Fixture ${url.pathname}</title><p>Local fixture</p>`;
    if (url.pathname.startsWith('/hold-')) {
      res.write(html);
      held.set(url.pathname, res);
    } else res.end(html);
  });
  return {
    requested, held,
    async start() {
      await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
      return `http://127.0.0.1:${server.address().port}`;
    },
    async close() {
      if (!server.listening) return;
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    },
  };
}

test('Browser history is local, completed, shared, scoped and cleared without reimporting saved URLs', { timeout: 75_000 }, async () => {
  const scratch = await realpath(await mkdtemp('/tmp/ws-browser-history-'));
  const rootA = path.join(scratch, 'alpha');
  const rootB = path.join(scratch, 'beta');
  const profile = path.join(scratch, 'profile');
  const env = { ...process.env, WORKSPACE_HC_BIN: path.join(scratch, 'missing-hc') };
  for (const key of Object.keys(env)) {
    if (key.startsWith('WORKSPACE_DELEGATION_') || ['HC_SOCKET', 'HC_TERMINAL_ID', 'HC_TERMINAL_SOCKET', 'WORKSPACE_PI_PREVIEW_SOCKET', 'ELECTRON_RENDERER_URL'].includes(key)) delete env[key];
  }
  let desktop, page, originA, originB;
  const siteA = localSite((url, res) => {
    if (url.pathname !== '/entry-private') return false;
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><title>Title private</title><iframe src="${originB}/child"></iframe><a href="${originB}/link">Link</a>`);
    return true;
  });
  const siteB = localSite((url, res, held) => {
    if (url.pathname === '/redirect') {
      res.writeHead(302, { location: `${originA}/entry-private?query-private#fragment-private` }).end();
    } else if (url.pathname === '/hold-first') {
      held.set(url.pathname, res);
    } else if (url.pathname === '/hold-rewrite') {
      held.set(url.pathname, res);
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.write('<!doctype html><title>Fixture rewriting</title><script>history.replaceState(null, "", "/rewritten")</script>');
    } else return false;
    return true;
  });

  async function launch() {
    desktop = await _electron.launch({ executablePath: electron,
      args: [appDir, `--user-data-dir=${profile}`, '--workspace-hidden-test-window', '--disable-background-networking'], env });
    page = await desktop.firstWindow();
    page.setDefaultTimeout(6000);
  }
  const address = () => page.getByRole('combobox', { name: 'Browser address' });
  const stop = () => page.getByRole('button', { name: 'Stop loading', exact: true });
  const historyButton = () => page.getByRole('button', { name: 'Browser history', exact: true });
  const panel = () => page.getByRole('dialog', { name: 'Browser history', exact: true });
  const options = () => page.getByRole('listbox', { name: 'Browser history suggestions' }).getByRole('option');
  const snapshot = root => page.evaluate(root => window.workspace.browserHistory(root), root);
  const origins = async root => (await snapshot(root)).map(entry => entry.origin);
  const expectOrigins = (root, expected) => poll(async () => JSON.stringify(await origins(root)) === JSON.stringify(expected), `Expected history: ${expected}`);
  const activeUrl = expected => page.waitForFunction(url => document.querySelector('[aria-label="Browser address"]')?.value === url, expected);
  const finished = () => stop().waitFor({ state: 'hidden' });
  const nativeVisible = (url, visible) => poll(() => desktop.evaluate(({ BrowserWindow }, { url, visible }) => {
    const view = BrowserWindow.getAllWindows()[0].contentView.children.find(v => v.webContents?.getURL() === url);
    return view?.getVisible() === visible;
  }, { url, visible }), `Expected native surface visibility ${visible} for ${url}`);
  async function navigate(url) {
    await address().fill(url);
    await address().press('Enter');
  }
  async function openHistory() {
    await historyButton().click();
    await panel().waitFor();
  }
  async function choose(root, title, initialize) {
    await desktop.evaluate(({ dialog }, root) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
    }, root);
    await menu(desktop, 'open-workspace');
    const task = page.getByRole('button', { name: new RegExp(`^${title}`) });
    if (initialize) {
      await task.waitFor();
      await seed(page, root, initialize.url);
      await task.click();
    } else await poll(async () => (await snapshot(root).catch(() => null)) !== null, 'Workspace did not activate');
    await address().waitFor();
  }

  try {
    await Promise.all([workspace(rootA, 'Alpha history'), workspace(rootB, 'Beta history')]);
    [originA, originB] = await Promise.all([siteA.start(), siteB.start()]);
    await launch();
    const restoreUrl = `${originB}/restore?restore-query#restore-fragment`;
    await choose(rootA, 'Alpha history', { url: restoreUrl });
    await nativeVisible(restoreUrl, true);
    await finished();
    await openHistory();
    await panel().getByText('No history yet.').waitFor();
    await page.keyboard.press('Escape');

    const fragmentUrl = new URL(restoreUrl);
    fragmentUrl.hash = 'updated-fragment';
    const requestCount = siteB.requested.length;
    await navigate(fragmentUrl.href);
    await nativeVisible(fragmentUrl.href, true);
    assert.equal(siteB.requested.length, requestCount, 'Changing only the fragment makes no request');
    assert.deepEqual(await origins(rootA), [], 'A same-document toolbar navigation is not a visit');
    await desktop.evaluate(async ({ BrowserWindow }, url) => {
      const guest = BrowserWindow.getAllWindows()[0].contentView.children.find(view => view.webContents?.getURL() === url).webContents;
      const finished = new Promise(resolve => guest.once('did-finish-load', resolve));
      await guest.executeJavaScript('setTimeout(() => location.reload(), 0); void 0');
      await finished;
    }, fragmentUrl.href);
    await finished();
    assert.equal(siteB.requested.length, requestCount + 1, 'The page independently reloaded the document');
    assert.deepEqual(await origins(rootA), [], 'The page reload cannot inherit the fragment submission ticket');

    // The first toolbar visit has not received any response yet; an empty
    // history must still offer clear and fence that visit without stopping it.
    const first = `${originB}/hold-first`;
    await navigate(first);
    await poll(() => siteB.held.has('/hold-first'), 'The first toolbar request must be in flight');
    await stop().waitFor();
    await openHistory();
    await panel().getByText('No history yet.').waitFor();
    await panel().getByRole('button', { name: 'Clear history' }).press('Enter');
    await panel().getByRole('status').getByText('History cleared.').waitFor();
    siteB.held.get('/hold-first').writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html><title>Fixture first</title>');
    await page.getByRole('tab', { name: 'Fixture first', exact: true }).waitFor();
    await finished();
    assert.deepEqual(await origins(rootA), [], 'Clearing an empty history fences the first visit');
    await page.keyboard.press('Escape');
    await nativeVisible(first, true);

    await navigate(`${originB}/server-error`);
    await page.getByRole('tab', { name: 'Fixture /server-error', exact: true }).waitFor();
    await finished();
    assert.deepEqual(await origins(rootA), []);
    const cancelUrl = `${originB}/hold-cancel`;
    await navigate(cancelUrl);
    await nativeVisible(cancelUrl, true);
    await stop().click();
    siteB.held.get('/hold-cancel').end();
    await finished();
    assert.deepEqual(await origins(rootA), [], 'A committed but stopped load is not a visit');

    await navigate(`${originB}/hold-rewrite?temporary-query#temporary-fragment`);
    await activeUrl(`${originB}/rewritten`);
    await nativeVisible(`${originB}/rewritten`, true);
    await stop().waitFor();
    assert.deepEqual(await origins(rootA), [], 'replaceState alone cannot record an unfinished load');
    siteB.held.get('/hold-rewrite').end();
    await finished();
    await expectOrigins(rootA, [originB]);
    assert.match(await address().inputValue(), /\/rewritten$/);
    await openHistory();
    await panel().getByRole('button', { name: 'Clear history' }).click();
    await panel().getByRole('status').getByText('History cleared.').waitFor();
    await page.keyboard.press('Escape');

    const fullUrl = `${originA}/entry-private?query-private#fragment-private`;
    await navigate(`${originB}/redirect`);
    await activeUrl(fullUrl);
    await expectOrigins(rootA, [originA]);
    assert.ok(siteB.requested.includes('/child'));
    const draft = '127.0.0.1';
    await address().fill(draft);
    await options().first().waitFor();
    await address().press('Escape');
    await options().first().waitFor({ state: 'detached' });
    assert.equal(await address().inputValue(), draft);
    await address().press('Tab');
    await page.getByRole('button', { name: 'Go', exact: true }).and(page.locator(':focus')).waitFor();
    assert.equal(await address().inputValue(), draft, 'Tab keeps the draft until the page address changes');
    await desktop.evaluate(async ({ BrowserWindow }, url) => {
      const guest = BrowserWindow.getAllWindows()[0].contentView.children.find(view => view.webContents?.getURL() === url).webContents;
      if (await guest.executeJavaScript('typeof window.workspace') !== 'undefined') throw new Error('Browser guest has the desktop API');
      await guest.executeJavaScript('document.querySelector("a").click()', true);
    }, fullUrl);
    const linkUrl = `${originB}/link`;
    await nativeVisible(linkUrl, true);
    await activeUrl(linkUrl);
    await finished();
    assert.deepEqual(await origins(rootA), [originA], 'A link followed in the page is not a recorded toolbar visit');

    await address().fill('unfinished address');
    await desktop.evaluate(async ({ BrowserWindow }, url) => {
      const guest = BrowserWindow.getAllWindows()[0].contentView.children.find(view => view.webContents?.getURL() === url).webContents;
      await guest.executeJavaScript('location.assign("/while-editing"); void 0');
    }, linkUrl);
    const whileEditing = `${originB}/while-editing`;
    await nativeVisible(whileEditing, true);
    await page.getByRole('tab', { name: 'Fixture /while-editing', exact: true }).waitFor();
    assert.equal(await address().inputValue(), 'unfinished address', 'An independent navigation does not interrupt active editing');
    await address().press('Tab');
    await activeUrl(whileEditing);

    await address().fill('draft before reload');
    await address().press('Tab');
    await desktop.evaluate(async ({ BrowserWindow }, url) => {
      const guest = BrowserWindow.getAllWindows()[0].contentView.children.find(view => view.webContents?.getURL() === url).webContents;
      const finished = new Promise(resolve => guest.once('did-finish-load', resolve));
      guest.reload();
      await finished;
    }, whileEditing);
    await activeUrl(whileEditing);
    assert.deepEqual(await origins(rootA), [originA], 'An independent reload replaces the old draft but does not record a visit');

    await navigate(`${originB}/second`);
    await expectOrigins(rootA, [originB, originA]);
    const before = await snapshot(rootA);
    const beforeTyping = siteA.requested.length + siteB.requested.length;
    await address().fill('127.0.0.1');
    await options().first().waitFor();
    for (const secret of ['query-private', 'fragment-private', 'entry-private', 'Title private']) {
      await address().fill(secret);
      assert.equal(await address().getAttribute('aria-expanded'), 'false');
      assert.equal(await options().count(), 0);
    }
    await address().fill('127.0.0.1');
    await options().first().waitFor();
    assert.deepEqual(await options().allTextContents(), [originB, originA]);
    await nativeVisible(`${originB}/second`, false);
    await address().press('ArrowDown');
    assert.equal(await address().getAttribute('aria-activedescendant'), await options().first().getAttribute('id'));
    await address().press('ArrowDown');
    assert.equal(await options().nth(1).getAttribute('aria-selected'), 'true');
    await address().press('ArrowUp');
    assert.equal(await options().first().getAttribute('aria-selected'), 'true');
    await address().press('Escape');
    await options().first().waitFor({ state: 'detached' });
    await nativeVisible(`${originB}/second`, true);
    assert.equal(await address().inputValue(), '127.0.0.1');
    assert.equal(siteA.requested.length + siteB.requested.length, beforeTyping);
    assert.deepEqual(await snapshot(rootA), before, 'Dismissing suggestions cannot update history');
    await address().press('ArrowDown');
    await address().press('Enter');
    await nativeVisible(`${originB}/`, true);
    await finished();

    await page.getByRole('tab', { name: 'Browser', exact: true }).click();
    await address().fill('127.0.0.1');
    await options().getByText(originA, { exact: true }).click();
    await nativeVisible(`${originA}/`, true);
    await expectOrigins(rootA, [originA, originB]);
    const pendingUrl = `${originB}/hold-clear`;
    await navigate(pendingUrl);
    await nativeVisible(pendingUrl, true);
    await openHistory();
    await panel().getByRole('button', { name: 'Clear history' }).click();
    await panel().getByRole('status').getByText('History cleared.').waitFor();
    siteB.held.get('/hold-clear').end();
    await finished();
    assert.deepEqual(await origins(rootA), [], 'A visit started before clear cannot restore deleted history');
    await page.keyboard.press('Escape');
    await nativeVisible(pendingUrl, true);

    await navigate(fullUrl);
    await expectOrigins(rootA, [originA]);
    const saved = await snapshot(rootA);
    const historyDir = path.join(profile, 'browser-history');
    const [file] = await readdir(historyDir);
    assert.deepEqual(JSON.parse(await readFile(path.join(historyDir, file), 'utf8')), saved);
    await choose(rootB, 'Beta history', {});
    assert.deepEqual(await origins(rootB), []);
    await assert.rejects(snapshot(rootA), /Invalid Browser history workspace/);
    await assert.rejects(page.evaluate(root => window.workspace.clearBrowserHistory(root), rootA), /Invalid Browser history workspace/);
    await navigate(`${originB}/beta`);
    await expectOrigins(rootB, [originB]);
    await choose(rootA, 'Alpha history');
    await nativeVisible(fullUrl, true);
    await desktop.close();

    await launch();
    await nativeVisible(fullUrl, true);
    await finished();
    assert.deepEqual(await snapshot(rootA), saved, 'Restart restores the full card URL, not a new visit');
    await openHistory();
    await panel().getByText(originA, { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await desktop.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1 }); });
    await menu(desktop, 'clear-browser-data');
    await page.getByText('Enter a web address to preview a page here.').filter({ visible: true }).waitFor();
    await expectOrigins(rootA, []);
    assert.equal(await address().inputValue(), fullUrl, 'The app menu clear preserves the saved address');
    await desktop.close();

    await launch();
    await nativeVisible(fullUrl, true);
    await finished();
    assert.deepEqual(await snapshot(rootA), [], 'Cleared history stays empty through restore');
    await choose(rootB, 'Beta history');
    await expectOrigins(rootB, [originB]);
  } finally {
    try { await desktop?.close(); }
    finally {
      await Promise.all([siteA.close(), siteB.close()]);
      await rm(scratch, { recursive: true, force: true });
    }
  }
});
