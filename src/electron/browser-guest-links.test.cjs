const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const { mkdir, mkdtemp, realpath, rm, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { test } = require('node:test');

// Trusted Chromium input is injected into the real guest while the application
// stays hidden. Only visibility/focus predicates are simulated; never call a
// native show/activate/focus method from this fixture.
async function openGuestFixture(t) {
  delete process.env.PWDEBUG;
  delete process.env.npm_config_pwdebug;
  delete process.env.npm_package_config_pwdebug;
  const { _electron } = require('playwright');
  const scratch = await realpath(await mkdtemp('/tmp/ws-guest-link-'));
  const root = path.join(scratch, 'workspace');
  const profile = path.join(scratch, 'profile');
  const tools = path.join(root, 'tools');
  const scripts = path.join(root, '.agents/skills/the-workspace/scripts');
  const task = { id: 'guest-links', title: 'Guest link fixture', path: path.join(root, 'tasks/guest-links'), tags: [], archived: false, error: null };
  const moduleId = randomUUID();
  const visits = [];
  const server = createServer((req, res) => {
    visits.push(req.url);
    res.setHeader('content-type', 'text/html');
    if (req.url === '/source') res.end(`<title>Source fixture</title><style>a { display:block; padding: 18px; width:160px }</style>
      <a id="real" href="/destination"><span>Actual link</span></a><a id="swap" href="/original">Changed link</a>
      <a id="swap-page" href="/original-after-rewrite">Changed page and link</a>
      <a id="download" href="/download" download>Download</a><script>
      document.querySelector('#swap').addEventListener('pointerdown', event => { event.currentTarget.href = '/changed'; });
      document.querySelector('#swap-page').addEventListener('pointerup', event => {
        event.currentTarget.href = '/changed-after-rewrite';
        history.replaceState(null, '', '?rewritten=1');
      });
      </script>`);
    else if (req.url === '/fixture-idp') res.end('<title>Sign-in provider fixture</title>');
    else if (req.url === '/fixture-idp/continue') {
      res.writeHead(302, { location: `http://127.0.0.1:${req.socket.localPort}/fixture-callback#result=fixture` }).end();
    } else if (req.url === '/fixture-callback') res.end('<title>Sign-in callback fixture</title>');
    else res.end(`<title>Destination fixture</title><p>${req.url}</p>`);
  });
  let desktop;
  t.after(async () => {
    try { await desktop?.close(); }
    finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
      await rm(scratch, { recursive: true, force: true });
    }
  });
  await Promise.all([profile, tools, scripts, task.path].map(dir => mkdir(dir, { recursive: true })));
  await writeFile(path.join(profile, 'last-workspace.json'), `${JSON.stringify(root)}\n`);
  await writeFile(path.join(tools, 'run-with-node.sh'), 'exec "$@"\n');
  await writeFile(path.join(scripts, 'task.mjs'), `
    const task = ${JSON.stringify(task)};
    if (process.argv[2] === 'list') console.log(JSON.stringify({ tasks: [task] }));
    else if (process.argv[2] === 'show') console.log(JSON.stringify({ ...task, markdown: '# Fixture' }));
    else throw new Error('Unexpected task command');
  `);
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const source = `${origin}/source`;
  const target = `${origin}/destination`;
  const env = { ...process.env, WORKSPACE_HC_BIN: path.join(scratch, 'no-herdr') };
  for (const key of Object.keys(env)) {
    if (key.startsWith('WORKSPACE_DELEGATION_') || key.startsWith('HC_') || key.startsWith('WORKSPACE_PI_') || key === 'ELECTRON_RENDERER_URL') delete env[key];
  }
  desktop = await _electron.launch({ executablePath: require('electron'),
    args: [path.resolve(__dirname, '../..'), `--user-data-dir=${profile}`, '--workspace-hidden-test-window', '--disable-background-networking'], env });
  const page = await desktop.firstWindow();
  page.setDefaultTimeout(5000);
  await desktop.evaluate(({ app, BrowserWindow }) => {
    const [win] = BrowserWindow.getAllWindows();
    const isFocused = win.isFocused.bind(win);
    const isVisible = win.isVisible.bind(win);
    globalThis.assertGuestFixtureHidden = () => {
      if (isVisible() || isFocused() || (process.platform === 'darwin' && app.isActive())) throw new Error('Guest fixture must stay hidden');
    };
    assertGuestFixtureHidden();
    const send = win.webContents.send.bind(win.webContents);
    globalThis.guestLinkRequests = [];
    win.webContents.send = (channel, ...args) => {
      if (channel === 'browser:open-request') guestLinkRequests.push(args[0]);
      return send(channel, ...args);
    };
    win.isVisible = () => true;
    win.isFocused = () => true;
  });
  const taskButton = page.getByRole('button', { name: /^Guest link fixture/ });
  await taskButton.waitFor();
  await page.evaluate(({ root, task, moduleId, source }) => {
    localStorage.setItem(`workspace-task-layout:v1:${JSON.stringify([root, task.id, false])}`, JSON.stringify({
      tree: { kind: 'zone', id: crypto.randomUUID(), modules: [{ id: moduleId, value: 'browser' }], activeId: moduleId },
      browserUrls: { [moduleId]: source },
    }));
  }, { root, task, moduleId, source });
  await taskButton.click();
  await page.getByRole('tab', { name: 'Source fixture' }).waitFor();
  const waitForSource = url => desktop.evaluate(async ({ BrowserWindow }, url) => {
    const [win] = BrowserWindow.getAllWindows();
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      assertGuestFixtureHidden();
      const view = win.contentView.children.find(view => view.webContents?.getURL() === url
        && view.getVisible() && !view.webContents.isLoadingMainFrame());
      if (view) return view.webContents.id;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error('Wait for the native source placement before delivering Chromium input');
  }, url);
  return { desktop, page, source, target, origin, visits, waitForSource, task, moduleId, server };
}

test('Browser stays live until reload commits and restores the native view afterwards', { timeout: 15_000 }, async t => {
  const { desktop, page, source, waitForSource } = await openGuestFixture(t);
  const originalId = await waitForSource(source);
  await desktop.evaluate(({ BrowserWindow }, id) => {
    const [win] = BrowserWindow.getAllWindows();
    win.webContents.once('did-start-navigation', () => {
      globalThis.sourceAliveDuringReload = win.contentView.children.some(view => view.webContents?.id === id);
    });
  }, originalId);
  await page.reload();
  assert.equal(await desktop.evaluate(() => globalThis.sourceAliveDuringReload), true,
    'The outgoing renderer can still place its Browser during provisional navigation');
  assert.equal(await desktop.evaluate(({ webContents }, id) => !!webContents.fromId(id), originalId), false,
    'The committed reload retires the previous native view');
  await page.getByRole('tab', { name: 'Source fixture' }).waitFor();
  assert.notEqual(await waitForSource(source), originalId);
});

test('Browser guest preserves popup sign-in and verifies modified-click destinations', { timeout: 30_000 }, async t => {
  const { desktop, page, source, target, origin, visits, waitForSource, task, moduleId, server } = await openGuestFixture(t);
  const guestId = await waitForSource(source);
  await desktop.evaluate(({ webContents }, guestId) => {
    const guest = webContents.fromId(guestId);
    guest.isFocused = () => globalThis.guestFocus !== false;
    globalThis.guestMouseSamples = [];
    globalThis.guestLinkReports = [];
    guest.on('before-mouse-event', (_event, input) => guestMouseSamples.push([input.type, input.x, input.y]));
    guest.ipc.on('workspace:browser-guest-link', (_event, report) => guestLinkReports.push(report.url));
  }, guestId);
  const script = code => desktop.evaluate(({ webContents }, { guestId, code }) =>
    webContents.fromId(guestId).executeJavaScript(code), { guestId, code });
  const requests = () => desktop.evaluate(() => guestLinkRequests);
  assert.deepEqual(await script('[typeof window.workspace, typeof window.require, typeof window.ipcRenderer]'), ['undefined', 'undefined', 'undefined']);
  assert.equal(await script(`new Promise(resolve => setTimeout(() => {
    window.loginPopup = window.open();
    resolve(loginPopup?.location.href);
  }, 900))`), 'about:blank');
  const closePopup = page.getByRole('button', { name: 'Close popup', exact: true });
  await closePopup.waitFor();
  assert.equal(await page.getByRole('textbox', { name: 'Popup address' }).count(), 0);
  const login = `${origin}/sign-in?state=${'x'.repeat(3000)}`;
  await script(`loginPopup.location.href = ${JSON.stringify(login)}; true`);
  const loginId = await waitForSource(login);
  assert.equal(await desktop.evaluate(({ webContents }, loginId) =>
    webContents.fromId(loginId).executeJavaScript('opener.document.title'), loginId), 'Source fixture');
  const browserTabs = page.getByRole('tablist', { name: 'Browser tabs' });
  const popupTab = browserTabs.getByRole('tab', { name: 'Popup' });
  const sourceTab = browserTabs.getByRole('tab', { name: '127.0.0.1' });
  const sourceAddress = page.getByRole('combobox', { name: 'Browser address' });
  const popupAddress = page.getByRole('textbox', { name: 'Popup address' });
  const visibleGuestIds = () => desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children
    .filter(view => view.webContents && view.getVisible()).map(view => view.webContents.id));
  assert.equal(await popupTab.getAttribute('aria-selected'), 'true');
  assert.equal(await popupTab.locator('svg.lucide-square-arrow-out-up-right').count(), 1);
  const tabBounds = await popupTab.boundingBox();
  const closeBounds = await closePopup.boundingBox();
  assert.ok(closeBounds.x >= tabBounds.x && closeBounds.x + closeBounds.width <= tabBounds.x + tabBounds.width,
    'Close is inside the visual popup tab');
  assert.equal(await sourceAddress.isVisible(), false);
  assert.equal(await popupAddress.isVisible(), true);
  await sourceTab.click();
  assert.equal(await waitForSource(source), guestId);
  assert.equal(await sourceTab.getAttribute('aria-selected'), 'true');
  assert.equal(await sourceAddress.isVisible(), true);
  assert.equal(await popupAddress.isVisible(), false);
  assert.deepEqual(await visibleGuestIds(), [guestId]);
  await sourceTab.press('ArrowRight');
  assert.equal(await waitForSource(login), loginId, 'Switching back restores the same live popup');
  assert.equal(await popupTab.getAttribute('aria-selected'), 'true');
  assert.deepEqual(await visibleGuestIds(), [loginId]);
  await sourceTab.click();
  assert.equal(await waitForSource(source), guestId);
  // Apply the native placement but lose its reply, so later renderer chrome
  // must not push the retry control underneath the already visible source.
  await desktop.evaluate(({ ipcMain }) => {
    const channel = 'browser:popup-command';
    const original = ipcMain._invokeHandlers.get(channel);
    ipcMain.removeHandler(channel);
    globalThis.dropSourcePlacementReplies = true;
    ipcMain.handle(channel, async (event, scope, command) => {
      const applied = await original(event, scope, command);
      if (applied === true && command.action === 'present' && command.bounds && !command.chrome && dropSourcePlacementReplies) return;
      return applied;
    });
  });
  await closePopup.click();
  await popupTab.waitFor({ state: 'hidden' });
  assert.equal(await waitForSource(source), guestId, 'Closing a background popup leaves the source visible');
  const surface = page.locator('[data-browser-surface]');
  const toolbarBox = await page.locator('form').filter({ has: page.locator('input[aria-label="Browser address"]') }).boundingBox();
  const surfaceBox = await surface.boundingBox();
  assert.ok(Math.abs(surfaceBox.y - toolbarBox.y - toolbarBox.height) < 1, 'No empty row below the address toolbar');
  const retry = page.getByRole('button', { name: 'Retry page display' });
  await retry.waitFor();
  const retryBox = await retry.boundingBox();
  assert.ok(retryBox.y + retryBox.height <= surfaceBox.y, 'Retry stays inside the address toolbar');
  assert.deepEqual(await surface.boundingBox(), surfaceBox, 'Retry takes no extra space');
  await desktop.evaluate(() => { globalThis.dropSourcePlacementReplies = false; });
  await retry.click();
  await retry.waitFor({ state: 'hidden' });
  assert.deepEqual(await surface.boundingBox(), surfaceBox);
  assert.equal(await waitForSource(source), guestId);
  await script(`(() => {
    window.fixtureDomClicks = [];
    for (const type of ['pointerdown', 'pointerup', 'click']) window.addEventListener(type, ev => {
      if (ev.isTrusted) fixtureDomClicks.push([type, ev.pointerType, ev.pointerId, ev.isPrimary, ev.ctrlKey, ev.metaKey, ev.target.id]);
    }, true);
    const link = document.querySelector('#real');
    const init = { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse', isPrimary: true, detail: 1, ctrlKey: true };
    link.addEventListener('click', event => event.preventDefault());
    link.click();
    for (const type of ['pointerdown', 'pointerup', 'click']) link.dispatchEvent(new PointerEvent(type, init));
  })()`);
  const nativeClick = id => desktop.evaluate(async ({ webContents }, { guestId, id }) => {
    assertGuestFixtureHidden();
    const guest = webContents.fromId(guestId);
    const point = await guest.executeJavaScript(`(() => { const r = document.querySelector(${JSON.stringify(id)}).getBoundingClientRect(); return { x: Math.round(r.x + 12), y: Math.round(r.y + 12) }; })()`);
    guest.debugger.attach('1.3');
    try {
      const base = { ...point, modifiers: process.platform === 'darwin' ? 4 : 2, button: 'left', clickCount: 1 };
      await guest.debugger.sendCommand('Input.dispatchMouseEvent', { ...base, type: 'mousePressed', buttons: 1 });
      await guest.debugger.sendCommand('Input.dispatchMouseEvent', { ...base, type: 'mouseReleased', buttons: 0 });
    } finally { guest.debugger.detach(); }
    assertGuestFixtureHidden();
  }, { guestId, id });
  await nativeClick('#swap');
  assert.equal(await script('document.querySelector("#swap").getAttribute("href")'), '/changed', 'The trusted press actually swapped the link');
  assert.equal(await page.getByRole('button', { name: 'Close popup', exact: true }).count(), 0, 'Swapped destination must not present a popup');
  // Isolate address invalidation from the separate blur cancellation that a
  // pointer focus transfer from the first anchor would otherwise trigger.
  await script('document.activeElement.blur()');
  await nativeClick('#swap-page');
  const rewritten = `${source}?rewritten=1`;
  assert.deepEqual(await script('[location.href, document.querySelector("#swap-page").getAttribute("href")]'),
    [rewritten, '/changed-after-rewrite'], 'The trusted release rewrote both the source URL and destination');
  assert.deepEqual(await script('fixtureDomClicks.filter(sample => sample.at(-1) === "swap-page").map(sample => sample[0])'),
    ['pointerdown', 'pointerup'], 'The stale shortcut is consumed before the page receives its click');
  assert.deepEqual(await desktop.evaluate(() => guestLinkReports), [], 'Swapped or stale shortcuts send no guest IPC');
  assert.equal(await page.getByRole('button', { name: 'Close popup', exact: true }).count(), 0, 'Rewritten source must not open a popup');
  assert.equal(await waitForSource(rewritten), guestId, 'The same source is placed again after the URL rewrite');
  await nativeClick('#download');
  await desktop.evaluate(() => { globalThis.guestFocus = false; });
  await nativeClick('#real');
  assert.deepEqual(await requests(), []);
  assert.ok(!visits.includes('/destination'));
  await desktop.evaluate(() => { globalThis.guestFocus = true; });
  await nativeClick('#real');
  try { await page.getByRole('tab', { name: 'Destination fixture' }).waitFor(); }
  catch (error) {
    throw new Error(`Guest input samples: ${JSON.stringify(await desktop.evaluate(() => guestMouseSamples))}; DOM: ${JSON.stringify(await script('fixtureDomClicks'))}`, { cause: error });
  }
  const [request] = await requests();
  assert.equal((await requests()).length, 1);
  assert.equal(request.taskId, task.id);
  assert.notEqual(request.id, moduleId);
  assert.deepEqual(request.link, { url: target, sourceId: moduleId, share: true });
  assert.ok(visits.includes('/destination'));
  assert.ok(!visits.includes('/changed'), 'Swapped link must not issue a request, even as a transient native popup');
  for (const route of ['/original', '/changed-after-rewrite', '/original-after-rewrite', '/source?rewritten=1']) {
    assert.ok(!visits.includes(route), `The rejected click and same-document rewrite must not request ${route}`);
  }
  const destination = page.getByRole('tabpanel', { name: 'Destination fixture' });
  assert.equal(await destination.getByRole('button', { name: 'Share with Pi', exact: true }).isEnabled(), false, 'no eligible Pi leaves the card usable but unshared');

  await page.getByRole('tab', { name: 'Source fixture', exact: true }).click();
  assert.equal(await waitForSource(rewritten), guestId);
  const provider = `http://localhost:${server.address().port}/fixture-idp`;
  assert.equal(await script(`(() => {
    const popup = window.open('about:blank', 'fixture-sign-in');
    if (!popup) return false;
    popup.location.assign(${JSON.stringify(provider)});
    // Like MSAL v4, the opener polls through the native WindowProxy. The
    // callback does not send a message or have access to the opener's state.
    const poll = setInterval(() => {
      let url;
      try { url = new URL(popup.location.href); } catch { return; }
      if (url.pathname !== '/fixture-callback') return;
      clearInterval(poll);
      popup.close();
      window.fixtureSsoResult = url.hash === '#result=fixture';
      if (window.fixtureSsoResult) location.assign('/fixture-signed-in');
    }, 30);
    return true;
  })()`), true);
  const providerId = await waitForSource(provider);
  const throttled = () => desktop.evaluate(({ webContents }, guestId) => webContents.fromId(guestId).backgroundThrottling, guestId);
  assert.equal(await throttled(), false, 'The hidden opener can poll the sign-in popup without background throttling');
  // A router can update the opener's URL while sign-in is pending without
  // replacing the document or its WindowProxy.
  await script('history.replaceState(null, "", "?sign-in=pending"); true');
  await page.waitForFunction(url => document.querySelector('input[aria-label="Browser address"]').value === url, `${source}?sign-in=pending`);
  assert.equal(await waitForSource(provider), providerId, 'Same-document routing preserves the sign-in popup');
  await desktop.evaluate(({ webContents }, providerId) =>
    webContents.fromId(providerId).executeJavaScript('location.assign("/fixture-idp/continue"); true'), providerId);
  const authenticated = `${origin}/fixture-signed-in`;
  assert.equal(await waitForSource(authenticated), guestId, 'The same source receives the callback and completes sign-in');
  assert.equal(await throttled(), true, 'Normal throttling returns when the popup closes');
  assert.ok(visits.includes('/fixture-signed-in'));
});
