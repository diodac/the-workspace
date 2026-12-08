const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const { mkdir, mkdtemp, realpath, rm, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');

const isolatedDisplay = process.env.WORKSPACE_TEST_BROWSER_POPUP_ISOLATED === '1';

async function waitFor(check, message) {
  const deadline = Date.now() + 7000;
  do {
    const result = await check();
    if (result) return result;
    await delay(30);
  } while (Date.now() < deadline);
  assert.fail(message);
}

test('native Workspace popup keeps Chromium opener, late sign-in, redirects and POST behavior', {
  timeout: 90_000,
  skip: isolatedDisplay ? false : 'Requires an isolated graphical session; never run on an active desktop',
}, async () => {
  for (const key of ['PWDEBUG', 'npm_config_pwdebug', 'npm_package_config_pwdebug']) delete process.env[key];
  const { execFile } = require('node:child_process');
  const { promisify } = require('node:util');
  const exec = promisify(execFile);
  const { _electron } = require('playwright');
  const executablePath = require('electron');
  const appDir = path.resolve(__dirname, '../..');
  const scratch = await realpath(await mkdtemp('/tmp/ws-browser-popup-'));
  const profile = path.join(scratch, 'profile');
  const root = path.join(scratch, 'workspace');
  const scripts = path.join(root, '.agents/skills/the-workspace/scripts');
  const task = { id: 'popup-fixture', title: 'Popup fixture', path: path.join(root, 'tasks/popup-fixture'), tags: [], archived: false, error: null };
  const hc = path.join(scratch, 'hc');
  const env = { ...process.env, HOME: scratch, WORKSPACE_HC_BIN: hc };
  for (const key of Object.keys(env)) {
    if (key.startsWith('WORKSPACE_DELEGATION_') || key.startsWith('HC_') || key.startsWith('XDG_') ||
      ['WORKSPACE_PI_PREVIEW_SOCKET', 'WORKSPACE_PI_BIN', 'PI_CODING_AGENT_DIR', 'ELECTRON_RENDERER_URL'].includes(key)) delete env[key];
  }
  let desktop;
  let clickNative;
  const requests = [];
  const site = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({ path: req.url, method: req.method, body, cookie: req.headers.cookie });
    if (req.url === '/post') { res.writeHead(307, { location: '/posted' }).end(); return; }
    const headers = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' };
    if (req.url === '/regular') headers['set-cookie'] = 'ordinary=1; Path=/; SameSite=Lax; Max-Age=3600';
    if (req.url === '/source') headers['set-cookie'] = 'popup=1; Path=/; SameSite=Lax; Max-Age=3600';
    res.writeHead(200, headers);
    res.end(req.url === '/source' ? `<!doctype html><title>Popup Source</title><style>html { background: #227744 }</style>
      <p><button id="open">Open by script</button></p>
      <p><a id="link" target="_blank" href="/link">Open link</a></p>
      <form target="_blank" method="post" action="/post"><input name="fixture" value="post value"><button id="submit">Submit</button></form>
      <script>
        document.getElementById('open').onclick = () => {
          window.childProxy = window.open('/child', 'nativePopup', 'frame=no,width=9999,nodeIntegration=yes,webviewTag=yes,zoomFactor=8');
          window.burstBlocked = window.open('/denied-burst') === null;
        };
        addEventListener('message', e => {
          if (e.origin === location.origin && e.source === window.childProxy) window.received = e.data;
        });
      </script>`
      : req.url === '/regular' ? '<!doctype html><title>Regular fixture</title><a id="legacy-open" target="_blank" href="/legacy-child">Open link</a>' : `<!doctype html><title>Popup child</title><style>html { background: #882266 }</style>
        <script>addEventListener('message', e => {
          if (e.origin === location.origin && e.source === opener) opener.postMessage('echo:' + e.data, e.origin);
        });
        addEventListener('click', () => { window.guestHits = (window.guestHits || 0) + 1; });</script>`);
  });
  try {
    await Promise.all([profile, scripts, task.path, path.join(root, 'tools')].map(dir => mkdir(dir, { recursive: true })));
    await writeFile(hc, '#!/bin/sh\n[ "$1" = --version ] || exit 1\necho "hc 1.0.0"\n', { mode: 0o700 });
    if (process.platform === 'darwin') {
      const swift = path.join(scratch, 'click.swift');
      const executable = path.join(scratch, 'click-native');
      await writeFile(swift, `import CoreGraphics
        import Darwin
        guard CommandLine.arguments.count == 3, let x = Double(CommandLine.arguments[1]),
          let y = Double(CommandLine.arguments[2]), CGPreflightPostEventAccess() else { exit(2) }
        let point = CGPoint(x: x, y: y)
        for type: CGEventType in [.leftMouseDown, .leftMouseUp] {
          guard let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: .left) else { exit(3) }
          event.setIntegerValueField(.mouseEventClickState, value: 1)
          event.post(tap: .cghidEventTap)
        }
      `);
      await exec('/usr/bin/xcrun', ['swiftc', swift, '-o', executable], { timeout: 25_000 });
      clickNative = point => exec(executable, point.map(String), { timeout: 3_000 });
    } else if (process.platform === 'linux') {
      clickNative = point => exec('xdotool', ['mousemove', ...point.map(value => String(Math.round(value))), 'click', '1'], { timeout: 3_000 });
    }
    assert.ok(clickNative, 'The fixture requires OS-level pointer delivery in an isolated graphical session');
    const clickAt = async (window, x, y, css = false) => {
      const point = await window.evaluate((win, { x, y, css }) => {
        if (!win.isFocused()) throw new Error('Refusing to send pointer input without the fixture in front');
        const bounds = win.getContentBounds();
        const zoom = css ? win.webContents.getZoomFactor() : 1;
        return [bounds.x + x * zoom, bounds.y + y * zoom];
      }, { x, y, css });
      await clickNative(point);
    };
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
    const launch = () => _electron.launch({ executablePath, args: [appDir, `--user-data-dir=${profile}`, '--disable-background-networking'], env });
    desktop = await launch();
    const app = await desktop.firstWindow();
    app.setDefaultTimeout(7000);
    const appWindow = await desktop.browserWindow(app);
    await waitFor(() => appWindow.evaluate(win => win.isVisible() && win.isFocused()), 'The isolated app must be in the foreground');
    const taskButton = app.getByRole('button', { name: /^Popup fixture/ });
    await taskButton.waitFor();
    const layoutKey = `workspace-task-layout:v1:${JSON.stringify([root, task.id, false])}`;
    const legacyId = '41d63bda-66b1-8c76-b97d-ddafeeec35f5';
    await app.evaluate(({ layoutKey, id, first, oldUrl }) => {
      localStorage.setItem(layoutKey, JSON.stringify({
        tree: { kind: 'zone', id, modules: [{ id: first, value: 'browser' }], activeId: first },
        browserUrls: { [first]: oldUrl },
      }));
    }, { layoutKey, id: randomUUID(), first: legacyId, oldUrl: `${origin}/must-not-restore` });
    await taskButton.click();
    const address = app.getByRole('combobox', { name: 'Browser address' });
    const close = app.getByRole('button', { name: 'Close popup', exact: true });
    const popupAddress = app.getByRole('textbox', { name: 'Popup address', exact: true });
    const source = `${origin}/source`;
    async function navigate(pathname) { await address.fill(origin + pathname); await address.press('Enter'); }
    async function guestScript(url, script, userGesture = false) {
      return appWindow.evaluate((win, { url, script, userGesture }) => {
        const contents = win.contentView.children.find(view => view.webContents?.getURL() === url)?.webContents;
        if (!contents) throw new Error('No matching fixture WebContents');
        return contents.executeJavaScript(script, userGesture);
      }, { url, script, userGesture });
    }
    async function clickGuest(url, selector) {
      const { bounds } = await waitFor(async () => {
        const view = await nativeView(url);
        return view?.visible && await presentationGate('source-ready', url) && view;
      }, 'Source should be settled as well as visible before the user can click it');
      const [x, y] = await guestScript(url, `(() => {
        const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
        return [r.x + r.width / 2, r.y + r.height / 2];
      })()`);
      await clickAt(appWindow, bounds.x + x, bounds.y + y);
    }
    const presentationGate = (operation, url) => desktop.evaluate(({ BrowserWindow, ipcMain }, { operation, url }) => {
      // Test-only IPC delivery adapter. Distinguish blocking the request
      // from losing the reply to an already applied native placement.
      if (operation === 'install') {
        const channel = 'browser:popup-command';
        const handler = ipcMain._invokeHandlers.get(channel);
        if (!handler) throw new Error('Missing fixture popup IPC handler');
        ipcMain.removeHandler(channel);
        const gate = globalThis.popupGate = { handler, published: new Map() };
        const host = BrowserWindow.getAllWindows()[0].webContents;
        const send = host.send;
        host.send = function (channel, ...args) {
          if (channel === 'browser:changed') gate.published.set(args[0].id, args[0]);
          return send.call(this, channel, ...args);
        };
        ipcMain.handle(channel, async (event, scope, command) => {
          const gate = globalThis.popupGate;
          if (command.action === 'present' && command.bounds && (gate.hold === 'all' || (gate.hold === 'popup' && command.chrome))) {
            gate.held = { event, scope, command };
            return;
          }
          if (command.action === 'present' && command.bounds && !command.chrome) {
            if (gate.rejectSource) {
              gate.rejectSource = false;
              gate.refusedSource = command;
              return false;
            }
            if (gate.dropSourceReplies) {
              const applied = await handler(event, scope, command);
              gate.droppedSourceReplies.push({ command, applied });
              return new Promise(() => {}); // The renderer never receives the real response.
            }
            const applied = await handler(event, scope, command);
            if (applied === true) gate.lastSource = command;
            return applied;
          }
          if (command.action === 'present' && command.chrome && command.bounds) gate.lastPopup = { event, scope, command };
          return handler(event, scope, command);
        });
        return;
      }
      const gate = globalThis.popupGate;
      if (operation === 'hold') { gate.hold = 'all'; gate.held = undefined; }
      else if (operation === 'hold-popup') { gate.hold = 'popup'; gate.held = undefined; }
      else if (operation === 'held') return Boolean(gate.held);
      else if (operation === 'source-ready') return [...gate.published.values()].some(state => state.url === url && state.externalPage && state.sharePage);
      else if (operation === 'held-committed') {
        const held = gate.held;
        if (!held?.command.chrome) return false;
        const state = gate.published.get(held.scope.id);
        return state?.popupLayout?.token === held.command.token && state.popup?.kind === 'open'
          && state.popup.page?.url === url;
      }
      else if (operation === 'reject-source-once') { gate.hold = false; gate.rejectSource = true; gate.refusedSource = undefined; }
      else if (operation === 'source-retry') return [gate.refusedSource, gate.lastSource];
      else if (operation === 'drop-source-replies') { gate.dropSourceReplies = true; gate.droppedSourceReplies = []; }
      else if (operation === 'dropped-source-replies') return gate.droppedSourceReplies;
      else if (operation === 'restore-source-replies') { gate.dropSourceReplies = false; gate.lastSource = undefined; }
      else if (operation === 'last-source') return gate.lastSource;
      else if (operation === 'release' || operation === 'replay') {
        const saved = operation === 'release' ? gate.held : gate.lastPopup;
        if (!saved) throw new Error('Missing held presentation');
        if (operation === 'release') gate.hold = false;
        return gate.handler(saved.event, saved.scope, saved.command);
      }
    }, { operation, url });
    async function nativeView(url) {
      return appWindow.evaluate((win, url) => {
        const view = win.contentView.children.find(view => view.webContents?.getURL() === url);
        return view && { id: view.webContents.id, visible: view.getVisible(), bounds: view.getBounds(),
          zoom: win.webContents.getZoomFactor(), storagePath: view.webContents.session.storagePath };
      }, url);
    }
    function gone(id) {
      assert.ok(id);
      return waitFor(() => desktop.evaluate(({ webContents }, id) => {
        const contents = webContents.fromId(id);
        return !contents || contents.isDestroyed();
      }, id), `WebContents ${id} must be destroyed, not just detached`);
    }
    async function open(pathname, selector, { hold = false } = {}) {
      if (hold) await presentationGate('hold');
      await clickGuest(source, selector);
      const url = origin + pathname;
      await waitFor(async () => await popupAddress.count() && await popupAddress.inputValue() === url, `Trusted chrome must show ${pathname}`);
      if (hold) {
        await waitFor(() => presentationGate('held'), 'Popup presentation must be held');
        assert.equal((await nativeView(url)).visible, false);
        assert.equal((await nativeView(`${origin}/source`)).visible, false);
        await presentationGate('release');
      }
      const box = await close.boundingBox();
      await waitFor(async () => {
        const view = await nativeView(url);
        return view?.visible && view.bounds.y >= (box.y + box.height) * view.zoom;
      }, 'The native child must be displayed below trusted controls');
      assert.equal(await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
      return url;
    }
    await presentationGate('install');
    assert.equal(await address.inputValue(), '', 'The legacy manual card starts blank');
    const migratedId = await app.evaluate(key => JSON.parse(localStorage.getItem(key)).tree.activeId, layoutKey);
    assert.notEqual(migratedId, legacyId);
    await navigate('/regular');
    const regular = app.getByRole('tab', { name: 'Regular fixture', exact: true });
    await regular.waitFor();
    const regularUrl = `${origin}/regular`;
    const browserHistory = () => app.evaluate(root => window.workspace.browserHistory(root), root);
    const firstVisit = await waitFor(async () => (await browserHistory())[0], 'The migrated card records typed addresses');
    const storagePath = (await nativeView(regularUrl)).storagePath;
    assert.equal(typeof storagePath, 'string', 'The migrated tab uses the persistent workspace profile');
    assert.equal(await app.getByRole('button', { name: 'Share with Pi', exact: true }).count(), 1, 'The migrated tab has the normal sharing control');
    await clickGuest(regularUrl, '#legacy-open');
    await waitFor(async () => (await popupAddress.count()) && (await popupAddress.inputValue()) === `${origin}/legacy-child`, 'Legacy tab can open a popup');
    await close.click();
    await close.waitFor({ state: 'hidden' });
    await app.getByRole('button', { name: 'Add module', exact: true }).click();
    const picker = app.getByRole('dialog', { name: 'Add module' });
    assert.deepEqual(await picker.getByRole('button', { name: /Open Browser/ }).allTextContents(), ['Open Browser']);
    await picker.getByRole('button', { name: 'Open Browser', exact: true }).click();
    await navigate('/source');
    assert.equal((await waitFor(() => requests.find(request => request.path === '/source'), 'New source must load')).cookie, 'ordinary=1');
    await waitFor(async () => (await nativeView(source))?.visible, 'Initial source placement');
    assert.equal((await nativeView(source)).storagePath, storagePath, 'Normal cards use the same persistent profile');
    const sourceHistory = await waitFor(async () => {
      const entries = await browserHistory();
      return entries[0]?.visitedAt > firstVisit.visitedAt && entries;
    }, 'The new card records typed addresses');
    // Focus the source without opening a popup. The sign-in script then opens
    // a blank child after a delay and navigates its proxy.
    const { bounds: sourceBounds } = await waitFor(async () => {
      const view = await nativeView(source);
      return view?.visible && view;
    }, 'Source visible before sign-in');
    await clickAt(appWindow, sourceBounds.x + 450, sourceBounds.y + 250);
    await guestScript(source, `setTimeout(() => { window.loginPopup = window.open(); }, 900); true`);
    await close.waitFor();
    assert.equal(await guestScript(source, 'loginPopup.location.href'), 'about:blank');
    assert.equal(await popupAddress.count(), 0, 'Initial blank document is not presented');
    const login = `${origin}/login-redirect?state=${'x'.repeat(3000)}`;
    await guestScript(source, `loginPopup.location.href = ${JSON.stringify(login)}; true`);
    await waitFor(async () => (await popupAddress.count()) && (await popupAddress.inputValue()) === login, 'Async sign-in address presented');
    await waitFor(async () => (await nativeView(login))?.visible, 'Async sign-in view presented');
    assert.equal(await guestScript(login, 'opener.document.title'), 'Popup Source');
    await close.click();
    await close.waitFor({ state: 'hidden' });
    await waitFor(async () => (await nativeView(source))?.visible, 'Source returned after sign-in popup');
    async function capturePixel(url) {
      return appWindow.evaluate(async (win, url) => {
        const view = win.contentView.children.find(item => item.webContents?.getURL() === url);
        const image = await view.webContents.capturePage(undefined, { stayHidden: true }).catch(() => undefined);
        if (!image || image.isEmpty()) return;
        const scaleFactor = image.getScaleFactors()[0];
        const bitmap = image.toBitmap({ scaleFactor });
        // Sample the lower-right corner, away from fixture controls.
        return [...bitmap.subarray(-4)];
      }, url);
    }
    await appWindow.evaluate((win, url) => {
      const source = win.contentView.children.find(item => item.webContents?.getURL() === url);
      source.webContents.setBackgroundThrottling(false); // The shared source's capture settings.
    }, source);
    const sourcePixel = await waitFor(() => capturePixel(source), 'Source capture must have pixels before opening a child');

    const child = await open('/child', '#open', { hold: true });
    assert.equal(await guestScript(source, 'Boolean(window.childProxy) && window.burstBlocked'), true);
    assert.deepEqual(await guestScript(child, '[window.opener?.document.title, typeof require, typeof window.workspace, window.open("/nested") === null]'),
      ['Popup Source', 'undefined', 'undefined', true]);
    await guestScript(source, 'childProxy.postMessage("working", location.origin); true');
    await waitFor(() => guestScript(source, 'window.received === "echo:working"'), 'WindowProxy postMessage must round-trip with the expected event.source');
    const firstView = await nativeView(child);
    assert.equal(firstView.storagePath, storagePath);
    const childPixel = await waitFor(() => capturePixel(child), 'Presented child capture must have pixels');
    assert.notDeepEqual(childPixel, sourcePixel);
    assert.deepEqual(await waitFor(() => capturePixel(source), 'Concealed source capture must have pixels'), sourcePixel,
      'Capturing the source WebContents must never sample the native child above it');
    assert.equal((await nativeView(source)).visible, false, 'Source capture does not uncover it');
    assert.deepEqual(await nativeView(child), firstView);
    assert.equal(await app.getByRole('button', { name: 'Share with Pi', exact: true }).count(), 0, 'Popup chrome cannot share the hidden source');
    const savedDuringPopup = await app.evaluate(key => JSON.parse(localStorage.getItem(key)), layoutKey);
    assert.deepEqual(savedDuringPopup.browserUrls, { [migratedId]: regularUrl, [savedDuringPopup.tree.activeId]: source },
      'Only source addresses belong in the persisted layout');
    assert.deepEqual(await browserHistory(), sourceHistory, 'Opening a popup does not update history');
    const rect = firstView.bounds;
    await clickAt(appWindow, rect.x + 25, rect.y + 25);
    await waitFor(() => guestScript(child, 'window.guestHits === 1'), 'Native content should receive the OS click below chrome');
    await appWindow.evaluate(win => { const [width, height] = win.getContentSize(); win.setContentSize(width - 50, height - 60); });
    await waitFor(async () => { const view = await nativeView(child); return view?.visible && view.bounds.width !== rect.width; }, 'Resized popup must receive fresh native bounds');
    // Change host zoom, not BrowserWindow bounds. The measured CSS viewport
    // changes and the next ACK must negotiate a fresh native revision.
    const beforeZoom = await nativeView(child);
    await appWindow.evaluate(win => win.webContents.setZoomFactor(1.25));
    await waitFor(async () => {
      const view = await nativeView(child);
      return view?.visible && view.zoom === 1.25 && view.bounds.y !== beforeZoom.bounds.y;
    }, 'Popup must present at the new host zoom');
    await appWindow.evaluate(win => win.webContents.setZoomFactor(1));
    await waitFor(async () => {
      const view = await nativeView(child);
      return view?.visible && view.bounds.y === beforeZoom.bounds.y;
    }, 'Popup must re-present at the original host zoom');
    const { x, y, width, height } = await close.boundingBox();
    await presentationGate('hold');
    await clickAt(appWindow, x + width / 2, y + height / 2, true);
    await close.waitFor({ state: 'hidden' });
    await waitFor(() => presentationGate('held'), 'Source return presentation must be held');
    assert.equal((await nativeView(source)).visible, false);
    assert.equal(await nativeView(child), undefined);
    await gone(firstView.id);
    await presentationGate('replay');
    assert.equal((await nativeView(source)).visible, false);
    // Do not deliver a saved packet. Exhaust the held attempts and use the
    // recovery control, with the first fresh source packet refused as well.
    const retry = app.getByRole('button', { name: 'Retry page display' });
    await retry.waitFor();
    await presentationGate('reject-source-once');
    await retry.click();
    await waitFor(async () => (await nativeView(source))?.visible, 'Source retries at the same geometry after a refusal');
    const [refused, accepted] = await presentationGate('source-retry');
    assert.equal(accepted.token, refused.token);
    assert.deepEqual(accepted.bounds, refused.bounds);
    assert.ok(accepted.sequence > refused.sequence);
    assert.equal(await guestScript(source, 'childProxy.closed'), true);
    const link = await open('/link', '#link');
    assert.equal(await guestScript(link, 'window.opener === null'), true);
    await presentationGate('drop-source-replies');
    await close.click();
    await close.waitFor({ state: 'hidden' });
    const appliedSource = await waitFor(async () => {
      const view = await nativeView(source);
      if (view?.visible && (await presentationGate('dropped-source-replies')).some(({ applied }) => applied === true)) return view;
    }, 'Host must apply the source placement before the renderer receives any reply');
    const surface = app.getByRole('region', { name: 'Workspace Browser' }).locator('[data-browser-surface]');
    const recoveryGeometry = await surface.boundingBox();
    await retry.waitFor();
    const lost = await presentationGate('dropped-source-replies');
    assert.deepEqual(lost.map(({ applied }) => applied), [true, true, true], 'All three placements were applied; only replies were lost');
    assert.deepEqual(await surface.boundingBox(), recoveryGeometry);
    assert.deepEqual(await nativeView(source), appliedSource);
    const retryBox = await retry.boundingBox();
    assert.ok((retryBox.y + retryBox.height) * appliedSource.zoom <= appliedSource.bounds.y,
      'Retry must remain reachable above the already visible source');
    await presentationGate('restore-source-replies');
    await clickAt(appWindow, retryBox.x + retryBox.width / 2, retryBox.y + retryBox.height / 2, true);
    const recovered = await waitFor(() => presentationGate('last-source'), 'Retry must deliver a new source placement');
    assert.equal(recovered.token, lost[0].command.token);
    assert.deepEqual(recovered.bounds, lost[0].command.bounds);
    assert.ok(recovered.sequence > lost.at(-1).command.sequence);
    await retry.waitFor({ state: 'hidden' });
    assert.deepEqual(await surface.boundingBox(), recoveryGeometry);
    assert.deepEqual(await nativeView(source), appliedSource);
    await open('/posted', '#submit');
    assert.deepEqual(requests.filter(({ path }) => path === '/post' || path === '/posted')
      .map(({ cookie, ...request }) => ({ ...request, cookies: cookie?.split('; ').sort() })), [
      { path: '/post', method: 'POST', body: 'fixture=post+value', cookies: ['ordinary=1', 'popup=1'] },
      { path: '/posted', method: 'POST', body: 'fixture=post+value', cookies: ['ordinary=1', 'popup=1'] },
    ]);
    const postView = await nativeView(`${origin}/posted`);
    await regular.click();
    await close.waitFor({ state: 'hidden' });
    await gone(postView.id);
    await waitFor(() => appWindow.evaluate((win, source) => win.contentView.children.some(view => view.webContents?.getURL() === source && !view.getVisible())
      && !win.contentView.children.some(view => view.webContents?.getURL().endsWith('/posted')), source), 'Hiding the source must remove the child');
    assert.equal(requests.some(({ path }) => path.startsWith('/denied') || path === '/nested'), false);
    assert.deepEqual(await guestScript(regularUrl, 'document.cookie.split("; ").sort()'), ['ordinary=1', 'popup=1']);
    await app.getByRole('tab', { name: 'Popup Source', exact: true }).click();
    await presentationGate('hold-popup');
    await clickGuest(source, '#open');
    // A pre-commit placement can already have popup chrome and bounds but
    // cannot present anything. Wait for the held ACK of the committed revision.
    const timedOut = await waitFor(async () => {
      if (await presentationGate('held-committed', child)) return nativeView(child);
    }, 'Hold the current committed child presentation until its deadline');
    assert.equal(timedOut.visible, false);
    await app.getByRole('status').getByText(/could not display it/).waitFor();
    await gone(timedOut.id);
    assert.equal(await nativeView(`${origin}/child`), undefined);
    assert.equal(await presentationGate('release'), false, 'The expired committed placement must be rejected');
    assert.equal(await nativeView(`${origin}/child`), undefined);
    await waitFor(async () => (await nativeView(source))?.visible, 'Fresh layout allows source recovery');
    await open('/child', '#open');
    const clearSourceId = (await nativeView(source)).id;
    const clearChildId = (await nativeView(`${origin}/child`)).id;
    await desktop.evaluate(({ BrowserWindow, Menu, dialog }) => {
      const win = BrowserWindow.getAllWindows()[0];
      const item = Menu.getApplicationMenu().getMenuItemById('clear-browser-data');
      const show = dialog.showMessageBox;
      dialog.showMessageBox = async (...args) => {
        if (args[1]?.message !== 'Clear browsing data for this workspace?') return show(...args);
        dialog.showMessageBox = show;
        return { response: 1 };
      };
      item.click({}, win, {});
    });
    await close.waitFor({ state: 'hidden' });
    await Promise.all([gone(clearSourceId), gone(clearChildId)]);
    assert.equal(await nativeView(`${origin}/child`), undefined);
    await waitFor(() => appWindow.evaluate(win => win.contentView.children.filter(view => view.webContents?.getURL() === '').length >= 2), 'Replacement cards must exist');
    assert.equal(await address.inputValue(), source, 'Clear browsing data keeps the source address without reloading it');
    assert.equal(requests.filter(({ path }) => path === '/source').length, 1, 'Clear does not re-open the source address');
    assert.deepEqual(await browserHistory(), []);
    await presentationGate('replay');
    assert.equal(await nativeView(`${origin}/child`), undefined);
    await navigate('/source');
    const reopened = await waitFor(() => requests.filter(request => request.path === '/source').at(1), 'Source can be opened following clear data');
    assert.equal(reopened.cookie, undefined);
    await waitFor(async () => (await nativeView(source))?.visible, 'Source loaded before restart');
    await desktop.close();

    desktop = await launch();
    const restarted = await desktop.firstWindow();
    restarted.setDefaultTimeout(7000);
    const restartedAddress = restarted.getByRole('combobox', { name: 'Browser address' });
    await restarted.getByRole('tab', { name: 'Popup Source', exact: true }).waitFor();
    assert.equal(await restartedAddress.inputValue(), source);
    const afterRestart = await waitFor(() => requests.filter(request => request.path === '/source').at(2), 'Normal source address restores');
    assert.equal(afterRestart.cookie, 'popup=1', 'Normal workspace sign-in data survives restart');
    assert.equal(requests.some(({ path }) => path === '/must-not-restore'), false, 'The former private address never loads');
    await restarted.getByRole('tab', { name: /^(Browser|Regular fixture)$/ }).first().click();
    await restarted.getByRole('tab', { name: 'Regular fixture', exact: true }).waitFor();
    assert.equal(await restartedAddress.inputValue(), regularUrl);
    assert.equal(requests.filter(({ path }) => path === '/regular').length, 2, 'The legacy card still loads its saved URL after restart');
  } finally {
    try { await desktop?.close(); }
    finally {
      await new Promise(resolve => site.close(resolve));
      await rm(scratch, { recursive: true, force: true });
    }
  }
});
