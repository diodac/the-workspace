const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { mkdir, mkdtemp, realpath, rm, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { test } = require('node:test');

// Trusted renderer + real IPC, but no real Pi, Browser navigation, or OS focus.
// Running with a development React renderer also exercises StrictMode effect replay.
test('background Browser mounting survives StrictMode without attaching a terminal or activating the task', { timeout: 25_000 }, async t => {
  const { _electron } = require('playwright');
  const scratch = await realpath(await mkdtemp('/tmp/ws-placement-'));
  const root = path.join(scratch, 'workspace');
  const profile = path.join(scratch, 'profile');
  const scripts = path.join(root, '.agents/skills/the-workspace/scripts');
  const task = { id: 'fixture', title: 'Placement fixture', path: path.join(root, 'tasks/fixture'), tags: [], archived: false, error: null };
  let desktop;
  t.after(async () => {
    try { await desktop?.close(); }
    finally { await rm(scratch, { recursive: true, force: true }); }
  });
  await Promise.all([scripts, task.path, profile, path.join(root, 'tools')].map(dir => mkdir(dir, { recursive: true })));
  await writeFile(path.join(profile, 'last-workspace.json'), `${JSON.stringify(root)}\n`);
  await writeFile(path.join(root, 'tools/run-with-node.sh'), 'exec "$@"\n');
  await writeFile(path.join(scripts, 'task.mjs'), `
    const task = ${JSON.stringify(task)};
    if (process.argv[2] === 'list') console.log(JSON.stringify({ tasks: [task] }));
    else if (process.argv[2] === 'show') console.log(JSON.stringify({ ...task, markdown: '# Placement fixture' }));
    else throw new Error('Unexpected task command');
  `);
  const env = { PATH: process.env.PATH, HOME: scratch, TMPDIR: scratch, WORKSPACE_HC_BIN: path.join(scratch, 'no-herdr') };
  for (const key of ['DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR', 'SystemRoot']) {
    if (process.env[key]) env[key] = process.env[key]; // graphical transport only
  }
  desktop = await _electron.launch({ executablePath: require('electron'),
    args: [path.resolve(__dirname, '../..'), `--user-data-dir=${profile}`, '--workspace-hidden-test-window', '--disable-background-networking'], env });
  const page = await desktop.firstWindow();
  page.setDefaultTimeout(4500);
  const ids = { lead: randomUUID(), attachment: randomUUID(), hidden: randomUUID(), expired: randomUUID(), cancelled: randomUUID(), unknownGeneral: randomUUID(), general: randomUUID() };
  const probe = await desktop.evaluateHandle(({ app, BrowserWindow, ipcMain }, { ids, root, taskId }) => {
    const [win] = BrowserWindow.getAllWindows();
    if (win.isVisible() || win.isFocused() || (process.platform === 'darwin' && app.isActive())) throw new Error('Fixture must stay hidden and inactive');
    const calls = [];
    const confirmations = [];
    const mock = (channel, handler) => { ipcMain.removeHandler(channel); ipcMain.handle(channel, handler); };
    const request = (id, context = { taskId }, deadline = Date.now() + 4500) =>
      win.webContents.send('browser:open-request', { root, ...context, id, moduleId: ids.lead, deadline });
    mock('browser:confirm-placement', (_event, scope) => {
      confirmations.push(scope.id);
      return scope.root === root && scope.taskId === taskId;
    });
    mock('terminal:attach', (_event, _root, _context, target) => {
      calls.push({ target });
      return { attachment: ids.attachment, browserAvailable: true };
    });
    mock('terminal:read', () => new Promise(() => {}));
    mock('pi:view-state', () => ({ apps: [], sessionId: null, historySessionId: null }));
    for (const key of ['visibility', 'resize', 'colors', 'detach', 'write']) mock(`terminal:${key}`, () => {});
    mock('browser:command', (_event, { id }, command) => {
      calls.push({ id, ...command });
      if (id === ids.cancelled && command.action === 'mount') throw new Error('Simulate cancellation after the confirmation');
    });
    return { calls, request, confirmations };
  }, { ids, root, taskId: task.id });
  await page.getByRole('button', { name: /^Placement fixture/ }).waitFor();
  await page.evaluate(({ root, task, ids }) => {
    window.fixtureBrowserRequests = new Set();
    window.fixtureBackgroundFocus = document.activeElement;
    window.workspace.onBrowserOpenRequest(request => window.fixtureBrowserRequests.add(request.id));
    const modules = [{ id: ids.lead, value: 'pi' }];
    localStorage.setItem(`workspace-task-layout:v1:${JSON.stringify([root, task.id, false])}`, JSON.stringify({
      tree: { kind: 'zone', id: crypto.randomUUID(), modules, activeId: ids.lead },
    }));
  }, { root, task, ids });
  async function send(id, context, deadline) {
    await probe.evaluate((fixture, args) => fixture.request(...args), [id, context, deadline]);
    await page.waitForFunction(id => window.fixtureBrowserRequests.has(id), id);
  }
  const card = id => page.locator(`[data-workspace-module-id="${id}"]`);
  const calls = () => probe.evaluate(fixture => fixture.calls);
  await send(ids.expired, { taskId: task.id }, Date.now() - 1);
  await send(ids.unknownGeneral, { workspaceTabId: ids.general });
  await send(ids.cancelled);
  await send(ids.hidden);
  await card(ids.hidden).waitFor({ state: 'attached' });
  const deadline = Date.now() + 3000;
  let received;
  do {
    received = await calls();
    if (received.some(call => call.id === ids.hidden && call.action === 'mount')) break;
    assert.ok(Date.now() < deadline, 'Pi-requested hidden view must be mounted');
    await new Promise(resolve => setTimeout(resolve, 20));
  } while (true);
  await card(ids.cancelled).waitFor({ state: 'detached' });
  assert.equal(await card(ids.hidden).isVisible(), false);
  assert.deepEqual(received.filter(call => call.id === ids.hidden && call.action === 'mount'), [{
    id: ids.hidden, action: 'mount', popupPresentation: true, openRequest: true,
  }]);
  assert.ok(!received.some(call => call.target || call.bounds), 'No terminal attachment or positive placement in the background');
  assert.deepEqual(await probe.evaluate(({ confirmations }) => confirmations), [ids.cancelled, ids.hidden]);
  assert.equal(await page.getByRole('tab', { name: 'The Workspace', exact: true }).getAttribute('aria-selected'), 'true');
  assert.equal(await page.evaluate(() => document.activeElement === window.fixtureBackgroundFocus), true);

  await page.getByRole('tab', { name: /^Placement fixture/ }).click();
  await card(ids.hidden).waitFor({ state: 'visible' });
  await page.getByRole('button', { name: 'End session' }).waitFor();
  const finished = await calls();
  const terminalAttaches = finished.filter(({ target }) => target?.key === ids.lead);
  assert.equal(terminalAttaches.length, process.env.WORKSPACE_TEST_STRICT_BROWSER_PLACEMENT === '1' ? 2 : 1,
    'Terminal attaches only on a real visit (twice in development StrictMode)');
  assert.equal(finished.filter(call => call.id === ids.hidden && call.action === 'mount').length, 1, 'Showing the card does not remount it');
});
