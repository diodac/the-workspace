const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const { mkdir, mkdtemp, realpath, rm, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { test } = require('node:test');
const isolatedDisplay = process.env.WORKSPACE_TEST_BROWSER_FIND_ISOLATED === '1';
const appDir = path.resolve(__dirname, '../..');
const mac = process.platform === 'darwin';
const shortcut = mac ? 'Meta+f' : 'Control+f';

async function poll(check, message) {
  const deadline = Date.now() + 6000;
  do {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 30));
  } while (Date.now() < deadline);
  assert.fail(message);
}

test('Browser find routes synthetic host and guest input to the correct card', {
  timeout: 60_000,
  skip: isolatedDisplay ? false : 'Requires an isolated graphical session; set WORKSPACE_TEST_BROWSER_FIND_ISOLATED=1 only there',
}, async () => {
  // Sanitize in the runner before Playwright reads debug mode, not just in
  // the Electron child. Playwright also checks these npm variable aliases.
  delete process.env.PWDEBUG;
  delete process.env.npm_config_pwdebug;
  delete process.env.npm_package_config_pwdebug;
  const { _electron } = require('playwright');
  const electron = require('electron');
  const scratch = await realpath(await mkdtemp('/tmp/ws-browser-find-'));
  const root = path.join(scratch, 'workspace');
  const task = { id: 'find-fixture', title: 'Find fixture', path: path.join(root, 'tasks/find-fixture'), tags: [], archived: false, error: null };
  const scripts = path.join(root, '.agents/skills/the-workspace/scripts');
  const profile = path.join(scratch, 'profile');
  const modules = ['browser', 'browser', 'briefing'].map(value => ({ id: randomUUID(), value }));
  const requests = [];
  const site = createServer((req, res) => {
    if (req.url === '/favicon.ico') { res.writeHead(204).end(); return; }
    requests.push(req.url);
    const [title, terms] = req.url === '/a' ? ['Find Alpha', 'quartz quartz quartz cobalt cobalt']
      : req.url === '/b' ? ['Find Beta', 'quartz'] : ['Find Index', 'cobalt'];
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(`<!doctype html><title>${title}</title><main><label>Guest field <input></label><p>${terms}</p><a href="#fragment">Fragment</a></main>`);
  });
  const env = { ...process.env, WORKSPACE_HC_BIN: path.join(scratch, 'missing-hc') };
  for (const key of Object.keys(env)) {
    if (key.startsWith('WORKSPACE_DELEGATION_') || ['HC_SOCKET', 'HC_TERMINAL_ID', 'HC_TERMINAL_SOCKET', 'WORKSPACE_PI_PREVIEW_SOCKET', 'ELECTRON_RENDERER_URL'].includes(key)) delete env[key];
  }
  let desktop;
  try {
    await Promise.all([scripts, task.path, profile, path.join(root, 'tools')].map(dir => mkdir(dir, { recursive: true })));
    // Restore the synthetic workspace without invoking the application menu or a native picker.
    await writeFile(path.join(profile, 'last-workspace.json'), `${JSON.stringify(root)}\n`);
    await writeFile(path.join(root, 'tools/run-with-node.sh'), 'exec "$@"\n');
    await writeFile(path.join(scripts, 'task.mjs'), `
      const task = ${JSON.stringify(task)};
      if (process.argv[2] === 'list') console.log(JSON.stringify({ tasks: [task] }));
      else if (process.argv[2] === 'show') console.log(JSON.stringify({ ...task, markdown: '# Fixture' }));
      else throw new Error('Unexpected task command');
    `);
    await new Promise((resolve, reject) => site.listen(0, '127.0.0.1', resolve).once('error', reject));
    const origin = `http://127.0.0.1:${site.address().port}`;
    const alpha = `${origin}/a`;
    const beta = `${origin}/b`;
    desktop = await _electron.launch({ executablePath: electron,
      args: [appDir, `--user-data-dir=${profile}`, '--workspace-hidden-test-window', '--disable-background-networking'], env });
    // Before using the renderer or simulating focus/menu actions, check the
    // real Electron window in the main process. Playwright's protocol setup
    // is already part of launch, which is why this fixture requires isolation.
    await poll(() => desktop.evaluate(({ app, BrowserWindow, Menu }) => {
      const [win] = BrowserWindow.getAllWindows();
      const systemIsFocused = win?.isFocused.bind(win);
      const assertInactive = () => {
        if (BrowserWindow.getAllWindows().some(window => window.isVisible() || (window === win ? systemIsFocused() : window.isFocused()))
          || (process.platform === 'darwin' && app.isActive())) {
          throw new Error('Browser Find fixture requires a hidden, inactive application');
        }
      };
      assertInactive();
      if (!win) return false;
      win.assertFindFixtureInactive = assertInactive;
      win.fixtureFocus = { foreground: true, target: 'host' };
      win.isFocused = () => win.fixtureFocus.foreground;
      win.webContents.isFocused = () => win.fixtureFocus.target === 'host';
      win.webContents.focus = () => {
        win.assertFindFixtureInactive();
        win.fixtureFocus.target = 'host';
      };
      Menu.prototype.popup = function (options) {
        win.assertFindFixtureInactive();
        const rename = win.expectFixtureRename && this.items.find(item => item.label === 'Rename Tab…');
        if (!rename) throw new Error('Unexpected native popup in Browser Find fixture');
        win.expectFixtureRename = false;
        rename.click({}, options.window, {});
      };
      return true;
    }), 'The isolated fixture window exists and is hidden and inactive');
    const page = await desktop.firstWindow();
    page.setDefaultTimeout(6000);
    const taskButton = page.getByRole('button', { name: /^Find fixture/ });
    await taskButton.waitFor();
    await page.evaluate(({ root, task, modules, beta }) => {
      localStorage.setItem(`workspace-task-layout:v1:${JSON.stringify([root, task.id, false])}`, JSON.stringify({
        tree: { kind: 'zone', id: crypto.randomUUID(), modules, activeId: modules[0].id }, browserUrls: { [modules[1].id]: beta },
      }));
    }, { root, task, modules, beta });
    await taskButton.click();

    const address = page.getByRole('combobox', { name: 'Browser address' });
    const find = page.getByRole('button', { name: 'Find on page', exact: true });
    const bar = page.getByRole('group', { name: 'Find on page' });
    const field = bar.getByRole('textbox', { name: 'Find text on page' });
    const next = bar.getByRole('button', { name: 'Next match' });
    const previous = bar.getByRole('button', { name: 'Previous match' });
    const count = text => bar.getByRole('status').getByText(text, { exact: true }).waitFor();
    const suggestions = page.getByRole('listbox', { name: 'Browser history suggestions' });
    const tab = name => page.getByRole('tab', { name, exact: true });
    const visible = (url, visible) => poll(() => desktop.evaluate(({ BrowserWindow }, { url, visible }) => {
      const view = BrowserWindow.getAllWindows()[0].contentView.children.find(view => view.webContents?.getURL() === url);
      return view?.getVisible() === visible && !view.webContents.isLoadingMainFrame();
    }, { url, visible }), `Native surface ${url} should be ${visible ? 'visible' : 'hidden'} and loaded`);
    const calls = (url, action) => desktop.evaluate(({ BrowserWindow }, { url, action }) => {
      const win = BrowserWindow.getAllWindows()[0];
      const contents = win.contentView.children.find(view => view.webContents?.getURL() === url)?.webContents;
      if (!contents && !action) return win.findTraces.get(url);
      if (!contents) throw new Error('Missing fixture card');
      if (action === 'observe') {
        win.findTraces ??= new Map();
        contents.findCalls = [];
        win.findTraces.set(url, contents.findCalls);
        const findInPage = contents.findInPage.bind(contents);
        contents.findInPage = (text, options) => {
          const id = findInPage(text, options);
          contents.findCalls.push({ text, id });
          return id;
        };
        const stopFindInPage = contents.stopFindInPage.bind(contents);
        contents.stopFindInPage = action => { contents.findCalls.push({ action }); stopFindInPage(action); };
      }
      if (action === 'late') {
        const send = win.webContents.send;
        let forwarded = false;
        win.webContents.send = function (channel, ...args) {
          if (channel === 'browser:find') forwarded = true;
          return send.call(this, channel, ...args);
        };
        try {
          const { id: requestId } = contents.findCalls.find(entry => entry.text === 'quartz');
          contents.emit('found-in-page', {}, { requestId, matches: 99, activeMatchOrdinal: 99, finalUpdate: true });
          return forwarded;
        } finally { win.webContents.send = send; }
      }
      return contents.findCalls;
    }, { url, action });
    // Exercise the real guest listener with modelled focus. Chromium find and
    // stop calls still run unmocked, but no WebContents gets native input/focus.
    const focusModel = update => desktop.evaluate(({ BrowserWindow }, update) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.assertFindFixtureInactive();
      Object.assign(win.fixtureFocus, update);
      return win.fixtureFocus.target;
    }, update);
    const guestKey = (url, key) => desktop.evaluate(({ BrowserWindow }, { url, key, mac }) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.assertFindFixtureInactive();
      const contents = win.contentView.children.find(view => view.webContents?.getURL() === url).webContents;
      contents.isFocused = () => win.fixtureFocus.target === url;
      contents.focus = () => {
        win.assertFindFixtureInactive();
        win.fixtureFocus.target = url;
      };
      let handled = false;
      contents.emit('before-input-event', { preventDefault() { handled = true; } }, {
        type: 'keyDown', key, meta: mac && key === 'f', control: !mac && key === 'f',
        alt: false, shift: false, isComposing: false, isAutoRepeat: false,
      });
      return handled;
    }, { url, key, mac });

    await address.fill(alpha);
    await address.press('Enter');
    await tab('Find Alpha').waitFor();
    await visible(alpha, true);
    assert.equal(requests.includes('/b'), false, 'The background card has not loaded yet');
    await calls(alpha, 'observe');

    // Model the renderer's focused document after a successful host handoff;
    // focus on actual input elements is still asserted separately via :focus.
    await page.evaluate(() => { document.hasFocus = () => true; });
    await address.fill('127.0.0.1');
    await poll(async () => await address.inputValue() === '127.0.0.1', 'The address draft should be entered before invoking find');
    await suggestions.waitFor();
    await visible(alpha, false);
    await address.press(shortcut);
    await suggestions.waitFor({ state: 'hidden' });
    await field.and(page.locator(':focus')).waitFor();
    await visible(alpha, true);
    const barBounds = await bar.boundingBox();
    await poll(() => desktop.evaluate(({ BrowserWindow }, { alpha, barBounds }) => {
      const win = BrowserWindow.getAllWindows()[0];
      const view = win.contentView.children.find(view => view.webContents?.getURL() === alpha);
      return view.getBounds().y >= Math.round((barBounds.y + barBounds.height) * win.webContents.getZoomFactor());
    }, { alpha, barBounds }), 'The native surface must stay below the inline find controls');
    const requestsBeforeFind = requests.slice();
    await field.fill('quartz');
    await count('1 / 3');
    await next.click();
    await count('2 / 3');
    await previous.click();
    await count('1 / 3');
    await field.press('Shift+Enter');
    await count('3 / 3');
    await field.press('Enter');
    await count('1 / 3');
    await field.fill('not in this page');
    await count('0 / 0');
    assert.equal(await next.isEnabled(), false);
    await field.press('Escape');
    await field.waitFor({ state: 'hidden' });
    assert.deepEqual((await calls(alpha)).at(-1), { action: 'clearSelection' });
    await address.and(page.locator(':focus')).waitFor();
    assert.equal(await address.inputValue(), '127.0.0.1');
    await suggestions.waitFor();
    await address.press('Escape');
    await visible(alpha, true);

    await focusModel({ foreground: false, target: alpha });
    assert.equal(await guestKey(alpha, 'f'), false, 'A background window must not handle the shortcut');
    await focusModel({ foreground: true });
    assert.equal(await guestKey(alpha, 'f'), true);
    await field.and(page.locator(':focus')).waitFor();
    assert.equal(await focusModel(), 'host', 'Find requests a handoff to the host renderer');
    // Hold the first real result in IPC, then release it after a newer query.
    await desktop.evaluate(({ BrowserWindow }, id) => {
      const host = BrowserWindow.getAllWindows()[0].webContents;
      const send = host.send;
      host.send = function (channel, ...args) {
        if (channel === 'browser:find' && args[0].id === id && args[0].kind === 'result') {
          host.releaseFindResult = () => send.call(host, channel, ...args);
          host.send = send;
        } else return send.call(host, channel, ...args);
      };
    }, modules[0].id);
    await field.fill('quartz');
    await poll(() => desktop.evaluate(({ BrowserWindow }) => Boolean(BrowserWindow.getAllWindows()[0].webContents.releaseFindResult)), 'A real Chromium find result should be held');
    await field.fill('qu');
    await field.fill('cobalt');
    await count('1 / 2');
    assert.equal(await calls(alpha, 'late'), false, 'An obsolete native request ID must not publish results');
    await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.releaseFindResult());
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await bar.getByRole('status').textContent(), '1 / 2', 'A delayed result with an older renderer token must not change the count');
    await bar.getByRole('button', { name: 'Close find' }).click();
    await field.waitFor({ state: 'hidden' });
    await poll(async () => await focusModel() === alpha, 'Closing Find requests focus back to Alpha');
    assert.deepEqual((await calls(alpha)).at(-1), { action: 'clearSelection' });
    assert.deepEqual(requests, requestsBeforeFind, 'Search and stepping do not make page requests');

    // A guest can dismiss the bar after clicking back into the page.
    assert.equal(await guestKey(alpha, 'f'), true);
    await field.fill('quartz');
    await count('1 / 3');
    await focusModel({ target: alpha });
    assert.equal(await guestKey(alpha, 'Escape'), true);
    await bar.waitFor({ state: 'hidden' });
    assert.equal(await focusModel(), alpha);
    assert.deepEqual((await calls(alpha)).at(-1), { action: 'clearSelection' });

    await focusModel({ target: 'host' });
    await find.click();
    await field.fill('quartz');
    await count('1 / 3');
    await tab('Browser').click();
    await tab('Find Beta').waitFor();
    await visible(beta, true);
    await visible(alpha, false);
    await bar.waitFor({ state: 'hidden' });
    const alphaAfterSwitch = await calls(alpha);
    assert.deepEqual(alphaAfterSwitch.at(-1), { action: 'clearSelection' });
    await calls(beta, 'observe');
    await assert.rejects(page.evaluate(({ root, task, modules }) => window.workspace.browserCommand(
      { root, taskId: task.id, id: modules[1].id }, { action: 'find-query', session: crypto.randomUUID(), token: crypto.randomUUID(), text: 'x'.repeat(257) }
    ), { root, task, modules }), /Invalid browser command/);
    await focusModel({ target: alpha });
    assert.equal(await guestKey(alpha, 'f'), false, 'An unplaced card must not handle the shortcut even with stale focus');
    await focusModel({ target: 'host' });
    await tab('Find Beta').focus();
    await page.keyboard.press(shortcut);
    await field.fill('quartz');
    await count('1 / 1');
    await next.click();
    await count('1 / 1');
    await poll(async () => (await calls(beta)).filter(call => call.text === 'quartz').length === 2, 'Next match must be sent to Beta');
    assert.deepEqual(await calls(alpha), alphaAfterSwitch, 'The hidden, private card is not searched');
    assert.equal(await focusModel(), 'host', 'Stepping on Beta does not request guest focus');
    assert.equal(await guestKey(beta, 'f'), false, 'A guest without keyboard focus must not consume the shortcut');
    await page.getByRole('button', { name: 'Close Find Beta', exact: true }).click();
    await bar.waitFor({ state: 'hidden' });
    await poll(() => desktop.evaluate(({ BrowserWindow }, url) => !BrowserWindow.getAllWindows()[0].contentView.children.some(view => view.webContents?.getURL() === url), beta), 'Closing Beta detaches its native surface');
    assert.deepEqual((await calls(beta)).at(-1), { action: 'clearSelection' });

    await tab('Briefing').click();
    await tab('Briefing').focus();
    await page.keyboard.press(shortcut);
    await bar.waitFor({ state: 'hidden' });
    await tab('Briefing').and(page.locator(':focus')).waitFor();
    await tab('Find Alpha').click();
    await visible(alpha, true);
    await find.click();
    await field.fill('quartz');
    await count('1 / 3');
    await desktop.evaluate(async ({ BrowserWindow }, url) => {
      const contents = BrowserWindow.getAllWindows()[0].contentView.children.find(view => view.webContents?.getURL() === url).webContents;
      await contents.executeJavaScript('document.querySelector("a").click()');
    }, alpha);
    await bar.waitFor({ state: 'hidden' });
    await visible(`${alpha}#fragment`, true);
    assert.deepEqual((await calls(`${alpha}#fragment`)).at(-1), { action: 'clearSelection' });

    const historyButton = page.getByRole('button', { name: 'Browser history', exact: true });
    await historyButton.click();
    const history = page.getByRole('dialog', { name: 'Browser history', exact: true });
    await history.waitFor();
    await page.keyboard.press(shortcut);
    await history.waitFor();
    await bar.waitFor({ state: 'hidden' });
    await page.keyboard.press('Escape');
    await desktop.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.assertFindFixtureInactive();
      win.expectFixtureRename = true;
    });
    await tab('Find Alpha').press('Shift+F10');
    const rename = page.getByRole('dialog', { name: 'Rename tab' });
    const name = rename.getByRole('textbox', { name: 'Tab name' });
    await name.and(page.locator(':focus')).waitFor();
    await name.press(shortcut);
    await name.and(page.locator(':focus')).waitFor();
    await bar.waitFor({ state: 'hidden' });
    await rename.getByRole('button', { name: 'Cancel' }).click();
    await visible(`${alpha}#fragment`, true);
    await address.fill('127.0.0.1');
    await suggestions.getByRole('option', { name: origin }).waitFor();
    await address.press('ArrowDown');
    await address.press('Enter');
    await tab('Find Index').waitFor();
    await visible(`${origin}/`, true);
    assert.equal(await address.inputValue(), `${origin}/`);
    assert.equal(await focusModel(), 'host');
  } finally {
    try { await desktop?.close(); }
    finally {
      if (site.listening) {
        site.closeAllConnections();
        await new Promise(resolve => site.close(resolve));
      }
      await rm(scratch, { recursive: true, force: true });
    }
  }
});
