const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { mkdir, mkdtemp, realpath, rm, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { test } = require('node:test');

// Trusted renderer + real IPC, but no real Pi, Browser navigation, or OS focus.
// Running with a development React renderer also exercises StrictMode effect replay.
test('Pi Browser placement survives StrictMode and an open before attachment is recorded', { timeout: 25_000 }, async t => {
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
  const ids = { lead: randomUUID(), child: randomUUID(), parent: randomUUID(), parentKey: 'b'.repeat(64),
    leadAttachment: randomUUID(), childAttachment: randomUUID(), parentAttachment: randomUUID(),
    leadCard: randomUUID(), childCard: randomUUID(), parentCard: randomUUID(), legacyCard: randomUUID(), hiddenCard: randomUUID(), expiredCard: randomUUID(), cancelledCard: randomUUID() };
  const probe = await desktop.evaluateHandle(({ app, BrowserWindow, ipcMain }, { ids, root, taskId }) => {
    const [win] = BrowserWindow.getAllWindows();
    if (win.isVisible() || win.isFocused() || (process.platform === 'darwin' && app.isActive())) throw new Error('Fixture must stay hidden and inactive');
    const calls = [];
    const childReplies = [];
    const liveRequests = new Map();
    const confirmations = [];
    const mock = (channel, handler) => { ipcMain.removeHandler(channel); ipcMain.handle(channel, handler); };
    const request = (attachment, id, deadline = Date.now() + 4500) => {
      liveRequests.set(id, attachment);
      win.webContents.send('browser:open-request', { root, taskId, id, attachments: [attachment], ...(deadline === null ? {} : { deadline }) });
    };
    mock('browser:confirm-placement', (_event, scope, attachment) => {
      confirmations.push({ scope, attachment });
      return scope.root === root && scope.taskId === taskId && liveRequests.get(scope.id) === attachment;
    });
    mock('terminal:attach', (_event, _root, _context, target) => {
      calls.push({ target });
      if (target.kind === 'subagent') return new Promise(resolve => childReplies.push(resolve));
      return { attachment: target.kind === 'pi-session' ? ids.parentAttachment : ids.leadAttachment, browserAvailable: true };
    });
    mock('terminal:read', () => new Promise(() => {}));
    mock('pi:view-state', () => ({ apps: [], sessionId: null, historySessionId: null }));
    for (const key of ['visibility', 'resize', 'colors', 'detach', 'write']) mock(`terminal:${key}`, () => {});
    mock('browser:command', (_event, { id }, command) => { calls.push({ id, ...command }); });
    return { calls, request, confirmations, cancel: id => liveRequests.delete(id), childReplies, attachChild: () => {
      for (const resolve of childReplies.splice(0)) resolve({ attachment: ids.childAttachment, browserAvailable: true });
    } };
  }, { ids, root, taskId: task.id });
  const taskButton = page.getByRole('button', { name: /^Placement fixture/ });
  await taskButton.waitFor();
  await page.evaluate(({ root, task, ids }) => {
    window.fixtureBrowserRequests = new Set();
    window.workspace.onBrowserOpenRequest(request => window.fixtureBrowserRequests.add(request.id));
    const modules = [{ id: ids.lead, value: 'pi' }, { id: ids.child, value: `subagent:${ids.child}` },
      { id: ids.parent, value: `parent:${ids.parentKey}` }];
    localStorage.setItem(`workspace-task-layout:v1:${JSON.stringify([root, task.id, false])}`, JSON.stringify({
      tree: { kind: 'zone', id: crypto.randomUUID(), modules, activeId: ids.lead }, seenSubagents: [ids.child],
    }));
  }, { root, task, ids });
  await taskButton.click();
  await page.getByRole('button', { name: 'End session' }).first().waitFor();
  if (process.env.WORKSPACE_TEST_STRICT_BROWSER_PLACEMENT === '1') {
    assert.equal(await probe.evaluate(({ calls }, key) => calls.filter(({ target }) => target?.key === key).length, ids.lead), 2,
      'Expected React development StrictMode effect replay; see docs/development.md');
  }
  async function send(attachment, id, deadline) {
    await probe.evaluate((probe, args) => probe.request(...args), [attachment, id, deadline]);
    await page.waitForFunction(id => window.fixtureBrowserRequests.has(id), id);
  }
  const commands = id => probe.evaluate((probe, id) => probe.calls.filter(call => call.id === id), id);
  const card = id => page.locator(`[data-workspace-module-id="${id}"]`);
  async function placed(id) {
    await card(id).waitFor({ state: 'visible' });
    const timeout = Date.now() + 3000;
    let calls;
    do {
      calls = await commands(id);
      if (calls.some(call => call.action === 'place' && call.bounds)) break;
      if (Date.now() >= timeout) {
        const geometry = await card(id).evaluate(node => ({ hidden: document.hidden, rect: node.getBoundingClientRect().toJSON(),
          overlays: document.querySelectorAll('dialog[open], [data-slot="dialog-overlay"], [data-radix-popper-content-wrapper], [data-native-surface-overlay]').length }));
        assert.fail(`Missing positive Browser placement: ${JSON.stringify({ calls, geometry })}`);
      }
      await new Promise(resolve => setTimeout(resolve, 20));
    } while (true);
    assert.deepEqual(calls.filter(call => call.action === 'mount' || call.action === 'unmount').map(call => call.action), ['mount']);
    assert.equal(calls[0].action, 'mount');
  }

  await send(ids.leadAttachment, ids.leadCard);
  await placed(ids.leadCard);
  await send(ids.parentAttachment, ids.parentCard);
  await placed(ids.parentCard);
  await send(ids.leadAttachment, ids.legacyCard, null); // New renderer, Electron main not reloaded yet.
  await placed(ids.legacyCard);

  await page.evaluate(() => {
    const overlay = document.createElement('div');
    overlay.id = 'fixture-browser-overlay';
    overlay.dataset.nativeSurfaceOverlay = '';
    overlay.style.cssText = 'position:fixed;inset:0;pointer-events:none';
    document.body.append(overlay);
  });
  // Cancel one queued request before the renderer receives the attachment reply.
  await send(ids.childAttachment, ids.cancelledCard);
  await probe.evaluate((probe, id) => probe.cancel(id), ids.cancelledCard);
  await send(ids.childAttachment, ids.childCard);
  assert.equal(await card(ids.childCard).count(), 0);
  assert.ok(await probe.evaluate(probe => probe.childReplies.length));
  await probe.evaluate(probe => probe.attachChild());
  await card(ids.childCard).waitFor({ state: 'visible' });
  assert.ok(!(await commands(ids.childCard)).some(call => call.action === 'place' && call.bounds));
  await page.evaluate(() => document.getElementById('fixture-browser-overlay').remove());
  await placed(ids.childCard);
  assert.deepEqual(await probe.evaluate(({ confirmations }) => confirmations), [ids.cancelledCard, ids.childCard].map(id => ({
    scope: { root, taskId: task.id, id }, attachment: ids.childAttachment,
  })), 'Only queued requests use the liveness IPC, with exact scope and attachment');
  assert.equal(await card(ids.cancelledCard).count(), 0);
  assert.deepEqual(await commands(ids.cancelledCard), []);

  await send(ids.leadAttachment, ids.expiredCard, Date.now() - 1);
  await page.getByRole('tab', { name: 'The Workspace', exact: true }).click();
  await card(ids.childCard).waitFor({ state: 'hidden' });
  await send(ids.leadAttachment, ids.hiddenCard);
  await page.getByRole('tab', { name: /^Placement fixture/ }).click();
  await card(ids.childCard).waitFor({ state: 'visible' });
  assert.equal(await card(ids.hiddenCard).count(), 0);
  assert.equal(await card(ids.expiredCard).count(), 0);
});
