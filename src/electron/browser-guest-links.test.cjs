const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const { mkdir, mkdtemp, realpath, rm, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { test } = require('node:test');

// Trusted Chromium input is injected into the real guest while the application
// stays hidden. Only visibility/focus predicates are simulated; never call a
// native show/activate/focus method from this fixture.
test('isolated guest link capture distinguishes Chromium input from synthetic and retargeted clicks', { timeout: 30_000 }, async t => {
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
      <a id="download" href="/download" download>Download</a><script>
      document.querySelector('#swap').addEventListener('pointerdown', event => { event.currentTarget.href = '/changed'; });
      </script>`);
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
  await desktop.evaluate(({ webContents }, source) => {
    const guest = webContents.getAllWebContents().find(contents => contents.getURL() === source);
    guest.isFocused = () => globalThis.guestFocus !== false;
    globalThis.guestMouseSamples = [];
    guest.on('before-mouse-event', (_event, input) => guestMouseSamples.push([input.type, input.x, input.y]));
    guest.on('ipc-message', (_event, channel) => guestMouseSamples.push(channel));
  }, source);
  const script = code => desktop.evaluate(({ webContents }, { source, code }) => webContents.getAllWebContents()
    .find(contents => contents.getURL() === source).executeJavaScript(code), { source, code });
  const requests = () => desktop.evaluate(() => guestLinkRequests);
  assert.deepEqual(await script('[typeof window.workspace, typeof window.require, typeof window.ipcRenderer]'), ['undefined', 'undefined', 'undefined']);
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
    window.open('/destination', '_blank');
  })()`);
  const nativeClick = id => desktop.evaluate(async ({ webContents }, { source, id }) => {
    assertGuestFixtureHidden();
    const guest = webContents.getAllWebContents().find(contents => contents.getURL() === source);
    const point = await guest.executeJavaScript(`(() => { const r = document.querySelector(${JSON.stringify(id)}).getBoundingClientRect(); return { x: Math.round(r.x + 12), y: Math.round(r.y + 12) }; })()`);
    guest.debugger.attach('1.3');
    try {
      const base = { ...point, modifiers: process.platform === 'darwin' ? 4 : 2, button: 'left', clickCount: 1 };
      await guest.debugger.sendCommand('Input.dispatchMouseEvent', { ...base, type: 'mousePressed', buttons: 1 });
      await guest.debugger.sendCommand('Input.dispatchMouseEvent', { ...base, type: 'mouseReleased', buttons: 0 });
    } finally { guest.debugger.detach(); }
    assertGuestFixtureHidden();
  }, { source, id });
  await nativeClick('#swap');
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
  const destination = page.getByRole('tabpanel', { name: 'Destination fixture' });
  assert.equal(await destination.getByRole('button', { name: 'Share with Pi', exact: true }).isEnabled(), false, 'no eligible Pi leaves the card usable but unshared');
});
