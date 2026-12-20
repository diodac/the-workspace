const assert = require('node:assert/strict');
const { mkdir, mkdtemp, realpath, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const electron = require('electron');
const { _electron } = require('playwright');

const appDir = path.resolve(__dirname, '../..');
const screenshots = process.env.WORKSPACE_TEST_PI_POPOVER_SCREENSHOTS;
const terminalKey = '00000000-0000-4000-8000-000000000001';
const childId = '00000000-0000-4000-8000-000000000002';

async function clickAppMenu(desktop, id) {
  await desktop.evaluate(async ({ BrowserWindow, Menu }, id) => {
    const deadline = Date.now() + 5000;
    do {
      const item = Menu.getApplicationMenu().getMenuItemById(id);
      if (item?.enabled) {
        item.click({}, BrowserWindow.getAllWindows()[0], {});
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    } while (Date.now() < deadline);
    throw new Error(`Application menu item ${id} did not become enabled.`);
  }, id);
}

async function openFixture(t, { delayTerminalAttach = false, detachedSubagent = false, disconnectSubagent = false, nested = false } = {}) {
  const scratch = await realpath(await mkdtemp(path.join(tmpdir(), 'ws-pi-popovers-')));
  const root = path.join(scratch, 'workspace');
  let desktop;
  t.after(async () => {
    try { await desktop?.close(); }
    finally { await rm(scratch, { recursive: true, force: true }); }
  });
  const scripts = path.join(root, '.agents/skills/the-workspace/scripts');
  const taskDir = path.join(root, 'tasks', 'rollout');
  await Promise.all([scripts, taskDir, path.join(root, 'tools')].map(dir => mkdir(dir, { recursive: true })));
  await writeFile(path.join(root, 'tools/run-with-node.sh'), 'exec "$@"\n');
  await writeFile(path.join(scripts, 'task.mjs'), `
    const task = ${JSON.stringify({ id: 'rollout', title: 'Rollout review', path: taskDir, tags: [], archived: false, error: null })};
    if (process.argv[2] === 'list') console.log(JSON.stringify({ tasks: [task] }));
    else if (process.argv[2] === 'show') console.log(JSON.stringify({ ...task, markdown: '# Rollout review' }));
    else throw new Error('Unexpected task command');
  `);
  desktop = await _electron.launch({
    executablePath: electron,
    args: [appDir, `--user-data-dir=${path.join(scratch, 'profile')}`, '--workspace-hidden-test-window'],
    env: { ...process.env, WORKSPACE_HC_BIN: path.join(scratch, 'missing-hc') },
  });
  const page = await desktop.firstWindow();
  page.setDefaultTimeout(5000);
  // Drive the real renderer and xterm with fixture replies instead of starting any Pi or Herdr sessions.
  const terminalCalls = await desktop.evaluateHandle(({ BrowserWindow, dialog, ipcMain }, { root, terminalKey, childId, delayTerminalAttach, disconnectSubagent, nested }) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
    const webContents = BrowserWindow.getAllWindows()[0].webContents;
    const parentKey = 'a'.repeat(64);
    const child = { id: childId, name: 'Fixture reviewer', address: 't2', parent: 't1', parentKey,
      parentTerminalKey: terminalKey, activity: { state: 'working', question: false } };
    const source = { context: { kind: 'task', id: 'rollout' }, session: { kind: 'subagent', id: childId },
      address: 't2', coreId: 'b'.repeat(32) };
    const alert = (id, level, title, message, count = 1) => ({ id, level, title, message, count, source,
      updatedAt: new Date(2030, 0, 2, 10, 30).valueOf(), unread: true });
    const snapshot = { root, revision: 1, alerts: [
      alert('critical', 'critical', 'Rollout stalled', 'Only three of the five replicas are ready.', 2),
      alert('warning', 'warning', 'Check deployment capacity', 'Review the pending replica placement.'),
      alert('info', 'info', 'Review started', 'The rollout is under review.'),
    ] };
    const publish = (update = {}) => webContents.send('pi:alerts-changed', { ...snapshot, revision: ++snapshot.revision, ...update });
    globalThis.presentFixtureAlert = id => publish({ presentation: { id } });
    const mock = (channel, reply) => {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, reply);
    };
    const leaf = { id: 'bb663df1-94de-4ac7-a2d5-3d98c2949a95', name: 'Leaf', address: 't3', parent: child.address,
      parentSubagentId: childId, activity: child.activity };
    mock('agent:subagents', () => nested ? [leaf, child] : [child]);
    let activity;
    mock('agent:activity', () => activity ? [{ ...source, activity }] : []);
    globalThis.updateFixtureActivity = update => {
      activity = update;
      webContents.send('agent:activity-changed');
    };
    let delegation = false;
    let connected = !nested;
    mock('agent:subagent-delegation', (_event, workspace, taskId, id, enabled) => {
      if (workspace !== root || taskId !== 'rollout') throw new Error('Unexpected delegation scope.');
      if (id === leaf.id) return 'limit';
      if (id !== childId) throw new Error('Unexpected delegation target.');
      if (enabled === 'reconnect') connected = true;
      if (!connected) throw new Error('Reload both original sessions.');
      if (typeof enabled === 'boolean') delegation = enabled;
      return delegation ? 'enabled' : 'disabled';
    });
    let forwarding = !nested;
    globalThis.sentReplies = [];
    mock('agent:subagent-replies', (_event, workspace, taskId, id, ref) => {
      if (workspace !== root || taskId !== 'rollout' || id !== childId) throw new Error('Unexpected reply target.');
      if (ref && globalThis.failDelivery) throw new Error('Delivery not confirmed. Check the parent conversation before retrying.');
      if (ref) { sentReplies.push(ref); return []; }
      return ['latest', 'earlier'].map((entryId, i) => ({ entryId, sessionId: 'session', timestamp: `2026-12-15T1${5 - i}:25:00Z`,
        label: i ? 'API choice and migration notes' : 'Review complete. The rollout checklist is ready for approval.', truncated: false }));
    });
    mock('agent:subagent-reply-preview', (_event, workspace, taskId, id, ref) => {
      if (workspace !== root || taskId !== 'rollout' || id !== childId || ref.sessionId !== 'session') throw new Error('Unexpected preview target.');
      return ref.entryId === 'latest' ? '**Review complete**' : '## API choice\n\nUse **API v2** for the next release.\n\n- Update the client first.\n- Keep the existing endpoint during migration.';
    });
    mock('agent:subagent-forwarding', (_event, workspace, taskId, id, enabled) => {
      if (nested && id === leaf.id) return true;
      if (workspace !== root || taskId !== 'rollout' || id !== childId) throw new Error('Unexpected forwarding target.');
      if (!connected) return null;
      if (typeof enabled === 'boolean') forwarding = enabled;
      return forwarding;
    });
    mock('pi:alerts', () => snapshot);
    mock('pi:alerts-read', () => {
      snapshot.alerts.forEach(item => { item.unread = false; });
      publish();
    });
    mock('pi:open-alert', (_event, _root, id) => {
      const item = snapshot.alerts.find(alert => alert.id === id);
      item.unread = false;
      publish();
      return { alert: item, live: true };
    });
    const output = new Map();
    const attachGate = delayTerminalAttach ? new Promise(resolve => { globalThis.finishTerminalAttach = resolve; }) : undefined;
    mock('terminal:attach', async (_event, _root, _context, target) => {
      const id = `${target.kind}:${target.key ?? target.id}`;
      output.set(id, `\x1b[1m${target.kind === 'terminal' ? 'Rollout review' : 'Fixture reviewer'}\x1b[0m\r\nLocal terminal fixture\r\n`);
      if (target.kind === 'terminal') await attachGate;
      return { attachment: id, browserAvailable: false };
    });
    mock('terminal:read', (_event, id) => {
      if (typeof id !== 'string') throw new Error('Invalid terminal attachment.');
      if (!output.has(id)) {
        if (disconnectSubagent && id === `subagent:${childId}`) return { closed: 'Fixture terminal disconnected' };
        return new Promise(() => {});
      }
      const bytes = new TextEncoder().encode(output.get(id));
      output.delete(id);
      return { bytes };
    });
    mock('pi:view-state', () => ({ apps: [] }));
    for (const channel of ['terminal:resize', 'terminal:colors', 'terminal:visibility']) mock(channel, () => {});
    const terminalCalls = { ended: [], detached: [] };
    mock('terminal:end', (_event, id) => { terminalCalls.ended.push(id); });
    mock('terminal:detach', (_event, id) => { terminalCalls.detached.push(id); });
    return terminalCalls;
  }, { root, terminalKey, childId, delayTerminalAttach, disconnectSubagent, nested });
  await clickAppMenu(desktop, 'open-workspace');
  const task = page.getByRole('button', { name: /^Rollout review/ });
  await task.waitFor();
  await page.evaluate(async ({ root, terminalKey, childId, detachedSubagent, nested }) => {
    const key = `workspace-task-layout:v1:${JSON.stringify([root, 'rollout', false])}`;
    const modules = [{ id: terminalKey, value: 'pi' }];
    if (nested) {
      modules.push({ id: crypto.randomUUID(), value: 'pi-response' });
      const response = { kind: 'pi-response', href: 'workspace://pi/response/session/earlier', markdown: '## API choice', subagentId: childId };
      await new Promise((resolve, reject) => {
        const request = indexedDB.open('workspace-previews', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('screens');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const tx = request.result.transaction('screens', 'readwrite');
          tx.objectStore('screens').put({ response, recent: [response] }, key);
          tx.oncomplete = () => { request.result.close(); resolve(); };
          tx.onabort = () => reject(tx.error);
        };
      });
    }
    if (detachedSubagent) {
      modules.push({ id: crypto.randomUUID(), value: 'briefing', title: 'Release notes and rollout checklist' },
        { id: crypto.randomUUID(), value: 'files', title: 'All open questions for this rollout' });
    }
    localStorage.setItem(key, JSON.stringify({ tree: { kind: 'zone', id: crypto.randomUUID(), modules, activeId: terminalKey },
      seenSubagents: detachedSubagent ? [childId] : [] }));
  }, { root, terminalKey, childId, detachedSubagent, nested });
  await task.click();
  return { desktop, page, terminalCalls };
}

async function assertFocus(locator) {
  await locator.and(locator.page().locator(':focus')).waitFor({ state: 'attached' });
}

async function capture(panel, name, width, height) {
  const box = await panel.boundingBox();
  assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height,
    `${name} must fit in ${width}x${height}: ${JSON.stringify(box)}`);
  if (screenshots) await panel.page().screenshot({ path: path.join(screenshots, `${name}.png`), animations: 'disabled', scale: 'css' });
}

test('unavailable forwarding is distinct from off and refreshes after reconnect', { timeout: 20_000 }, async t => {
  const { page } = await openFixture(t, { nested: true });
  const tab = page.getByRole('tab', { name: 'Fixture reviewer', exact: true });
  await tab.locator('..').getByRole('button', { name: 'Parent agent', exact: true }).click();
  const menu = page.getByRole('dialog', { name: 'Parent agent' });
  const toggle = menu.getByRole('button', { name: /Forward manual exchanges/ });
  await toggle.getByText('Unavailable').waitFor();
  assert.equal(await toggle.isDisabled(), true);
  assert.equal(await toggle.getAttribute('aria-pressed'), null);
  await menu.getByRole('button', { name: 'Reconnect to parent' }).click();
  await toggle.getByText('Off', { exact: true }).waitFor();
  await toggle.click();
  await toggle.getByText('On', { exact: true }).waitFor();
});

test('a coordinator navigates both ways and sends one chosen reply without enabling forwarding', { timeout: 20_000 }, async t => {
  const { desktop, page } = await openFixture(t, { nested: true });
  const tab = name => page.getByRole('tab', { name, exact: true });
  const actions = name => page.getByRole('button', { name, exact: true });
  await actions('Subagents').first().press('Enter');
  await actions('Reconnect Fixture reviewer').click();
  await page.getByRole('button', { name: 'Allow delegation for Fixture reviewer', pressed: false }).waitFor();
  const toggle = actions('Allow delegation for Fixture reviewer');
  await toggle.click();
  await page.getByRole('button', { name: 'Allow delegation for Fixture reviewer', pressed: true }).waitFor();
  await toggle.click();
  await page.getByRole('button', { name: 'Allow delegation for Fixture reviewer', pressed: false }).waitFor();
  await page.keyboard.press('Escape');
  await assertFocus(actions('Subagents').first());
  await tab('Fixture reviewer').click();
  await actions('Parent agent').first().press('Enter');
  const permission = pressed => page.getByRole('button', { name: 'Allow creating subagents', pressed });
  await permission(false).click();
  await permission(true).waitFor();
  const off = page.getByRole('button', { name: 'Forward manual exchanges', pressed: false });
  await off.waitFor();
  await actions('Send to parent…').click();
  const dialog = page.getByRole('dialog', { name: 'Send to parent', exact: true });
  await dialog.getByText('Review complete', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: /API choice and migration/ }).click();
  await dialog.getByRole('heading', { name: 'API choice' }).waitFor();
  if (screenshots) {
    await mkdir(screenshots, { recursive: true });
    await dialog.screenshot({ path: path.join(screenshots, 'send-reply.png'), scale: 'css' });
  }
  await page.getByRole('textbox', { name: /Comment for parent/ }).fill('  API choice  ');
  await actions('Send').click();
  await page.getByText('Sent to parent.', { exact: true }).waitFor();
  await dialog.waitFor({ state: 'hidden' });
  await assertFocus(actions('Parent agent').first());
  await tab('Pi response').click();
  await actions('Send to parent…').click();
  await dialog.getByRole('heading', { name: 'API choice' }).waitFor();
  await dialog.getByRole('button', { name: /API choice and migration/, pressed: true }).waitFor();
  const window = await desktop.browserWindow(page);
  const original = await window.evaluate(view => view.getContentSize());
  await clickAppMenu(desktop, 'theme-dark');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  if (screenshots) await dialog.screenshot({ path: path.join(screenshots, 'send-reply-dark.png'), animations: 'disabled', scale: 'css' });
  await window.evaluate(view => view.setContentSize(480, 560));
  await page.waitForFunction(() => innerWidth === 480 && innerHeight === 560);
  await desktop.evaluate(() => { globalThis.failDelivery = true; });
  await actions('Send').click();
  const warning = dialog.getByRole('alert');
  await warning.getByText('Delivery not confirmed', { exact: true }).waitFor();
  await warning.getByText(/Check the parent conversation/).waitFor();
  assert.ok(await warning.locator('svg').isVisible());
  await capture(dialog, 'send-reply-small', 480, 560);
  await actions('Cancel').click();
  await window.evaluate((view, [w, h]) => view.setContentSize(w, h), original);
  await tab('Fixture reviewer').click();
  await actions('Parent agent').first().press('Enter');
  await off.waitFor();
  await permission(true).click();
  await permission(false).waitFor();
  assert.deepEqual(await desktop.evaluate(() => sentReplies), [{ sessionId: 'session', entryId: 'earlier', comment: 'API choice' }]);
  await page.keyboard.press('Escape');
  await assertFocus(actions('Parent agent').first());
  await actions('Subagents').last().press('Enter');
  await page.getByText('Depth limit', { exact: true }).waitFor();
  assert.equal(await actions('Allow delegation for Leaf').isDisabled(), true);
  await assertFocus(actions('Leaf'));
  await page.keyboard.press('Enter');
  await page.getByRole('tab', { name: 'Leaf', selected: true }).waitFor();
  await page.getByRole('dialog', { name: 'Subagents' }).waitFor({ state: 'hidden' });
  await actions('Parent agent').last().press('Enter');
  await page.getByText('Depth limit', { exact: true }).waitFor();
  assert.equal(await permission(false).isDisabled(), true);
  await assertFocus(actions('Go to parent agent'));
  await page.keyboard.press('Enter');
  await page.getByRole('tab', { name: 'Fixture reviewer', selected: true }).waitFor();
});

test('a late Pi attachment does not take focus from an already open popover', { timeout: 15_000 }, async t => {
  const { desktop, page } = await openFixture(t, { delayTerminalAttach: true });
  const actions = page.getByRole('tab', { name: 'rollout', exact: true }).locator('..');
  await actions.getByRole('button', { name: 'Connecting…', exact: true }).waitFor();
  await page.getByRole('button', { name: /^Agent alerts/ }).click();
  const alerts = page.getByRole('dialog', { name: 'Agent alerts', exact: true });
  const firstAction = alerts.getByRole('button', { name: 'Mark all as read', exact: true });
  await assertFocus(firstAction);
  await desktop.evaluate(() => globalThis.finishTerminalAttach());
  await actions.getByRole('button', { name: 'End session', exact: true }).waitFor();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await firstAction.and(page.locator(':focus')).count(), 1,
    'Connecting Pi must not close the popover or steal its keyboard focus');
});

test('Subagents closes only the chosen child after confirmation without selecting it', { timeout: 20_000 }, async t => {
  const { page, terminalCalls } = await openFixture(t);
  const child = page.getByRole('tab', { name: 'Fixture reviewer', exact: true });
  await child.waitFor();
  await page.getByRole('button', { name: 'Subagents', exact: true }).click();
  const menu = page.getByRole('dialog', { name: 'Subagents' });
  const close = menu.getByRole('button', { name: 'Close Fixture reviewer', exact: true });
  const messages = [];
  page.on('dialog', async dialog => {
    messages.push(dialog.message());
    if (messages.length === 1) await dialog.dismiss();
    else await dialog.accept();
  });
  await close.click();
  assert.equal(await child.getAttribute('aria-selected'), 'false');
  assert.deepEqual((await terminalCalls.jsonValue()).ended, []);
  await close.press('Enter');
  await child.waitFor({ state: 'detached' });
  assert.deepEqual(messages, Array(2).fill('End this session and close its terminal tab?'));
  assert.deepEqual((await terminalCalls.jsonValue()).ended, [`subagent:${childId}`]);
  await page.getByRole('tab', { name: 'rollout', exact: true, selected: true }).waitFor();
});

test('the close button removes a disconnected subagent tab without ending a session', { timeout: 20_000 }, async t => {
  const { page, terminalCalls } = await openFixture(t, { disconnectSubagent: true });
  const childTab = page.getByRole('tab', { name: 'Fixture reviewer', exact: true });
  const childPanel = page.getByRole('tabpanel', { name: 'Fixture reviewer', exact: true });
  const childActions = childTab.locator('..');
  let confirmations = 0;
  page.on('dialog', async dialog => { confirmations++; await dialog.dismiss(); });

  await childTab.click();
  await childPanel.getByRole('status').filter({ hasText: 'Fixture terminal disconnected' }).waitFor();
  await childActions.getByRole('button', { name: 'Reconnect', exact: true }).waitFor();
  await childActions.getByRole('button', { name: 'Close terminal tab', exact: true }).click();
  await childTab.waitFor({ state: 'detached' });
  await page.getByRole('tab', { name: 'rollout', exact: true, selected: true }).waitFor();
  assert.equal(confirmations, 0);
  const { ended, detached } = await terminalCalls.jsonValue();
  assert.deepEqual(ended, []);
  assert.ok(detached.includes(`subagent:${childId}`), 'Detach receives the attachment ID, not the attach reply');
});

test('a detached subagent and overflowed module show the same live signals as their tabs', { timeout: 20_000 }, async t => {
  const { desktop, page } = await openFixture(t, { detachedSubagent: true });
  const window = await desktop.browserWindow(page);
  await window.evaluate(view => view.setContentSize(480, 560));
  const screenTab = page.getByRole('tab', { name: /^Rollout review/ });
  const childTab = page.getByRole('tab', { name: 'Fixture reviewer', exact: true });
  const description = 'Agent working, Question awaiting an answer';
  const working = '[data-signal="agent-working"]';
  const question = '[data-signal="agent-question"]';
  await desktop.evaluate(() => globalThis.updateFixtureActivity({ state: 'working', question: true }));
  await screenTab.locator(working).waitFor();
  await screenTab.locator(question).waitFor();
  assert.equal(await childTab.count(), 0);

  await page.getByRole('button', { name: 'Subagents', exact: true }).press('Enter');
  const subagent = page.getByRole('dialog', { name: 'Subagents' }).getByRole('button', { name: 'Fixture reviewer', exact: true });
  await subagent.locator(working).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Close Fixture reviewer', exact: true }).count(), 0);
  await subagent.locator(question).waitFor();
  assert.equal(await subagent.getAttribute('aria-description'), description);
  assert.equal(await subagent.evaluate(button => {
    const copy = button.cloneNode(true);
    copy.querySelectorAll('.sr-only').forEach(label => label.remove());
    return copy.textContent.trim();
  }), 'Fixture reviewer');
  await subagent.press('Enter');
  await childTab.locator(working).waitFor();
  await childTab.locator(question).waitFor();

  await page.getByRole('button', { name: /hidden tabs? — show zone tabs/ }).press('Enter');
  const overflow = page.getByRole('dialog', { name: 'Zone tabs' }).getByRole('button', { name: 'Fixture reviewer', exact: true });
  await overflow.locator(working).waitFor();
  await overflow.locator(question).waitFor();
  assert.equal(await overflow.getAttribute('aria-description'), description);
  await desktop.evaluate(() => globalThis.updateFixtureActivity({ state: 'idle', question: false }));
  await overflow.locator('[data-signal="agent-idle"]').waitFor();
  await childTab.locator('[data-signal="agent-idle"]').waitFor({ state: 'attached' });
  assert.equal(await overflow.locator(question).count(), 0);
  assert.equal(await overflow.getAttribute('aria-description'), 'Agent idle');
});

test('zone overflow keeps Mark all as read visible while scrolling and preserves questions', { timeout: 20_000 }, async t => {
  const { desktop, page } = await openFixture(t, { detachedSubagent: true });
  const window = await desktop.browserWindow(page);
  await window.evaluate(view => view.setContentSize(480, 560));
  await page.addStyleTag({ content: '.zone-tab-picker { max-height: 100px !important; }' });
  const trigger = page.getByRole('button', { name: /hidden tabs? — show zone tabs/ });
  const menu = page.getByRole('dialog', { name: 'Zone tabs' });
  const mark = menu.getByRole('button', { name: 'Mark all as read' });
  await page.getByRole('button', { name: 'Subagents', exact: true }).click();
  await page.getByRole('button', { name: 'Fixture reviewer', exact: true }).click();
  await page.getByRole('tab', { name: 'rollout', exact: true }).click();
  await trigger.click();
  await menu.waitFor();
  assert.equal(await mark.count(), 0);
  await desktop.evaluate(() => globalThis.updateFixtureActivity({ state: 'done', completionId: 'review', question: true }));
  await mark.waitFor();
  const before = await mark.boundingBox();
  const list = menu.locator('[data-zone-tab-choice]').first().locator('../..');
  assert.ok(await list.evaluate(el => { el.scrollTop = el.scrollHeight; return el.scrollTop; }));
  assert.deepEqual(await mark.boundingBox(), before);
  await mark.click();
  await menu.waitFor({ state: 'hidden' });
  await page.getByRole('tab', { name: 'rollout', exact: true, selected: true }).waitFor();
  await trigger.click();
  const child = menu.getByRole('button', { name: 'Fixture reviewer', exact: true });
  await child.locator('[data-signal="agent-idle"]').waitFor();
  await child.locator('[data-signal="agent-question"]').waitFor();
  assert.equal(await mark.count(), 0);
});

test('closing a Pi tab from overflow uses the terminal confirmation', { timeout: 20_000 }, async t => {
  const { desktop, page, terminalCalls } = await openFixture(t, { delayTerminalAttach: true, detachedSubagent: true });
  const window = await desktop.browserWindow(page);
  await window.evaluate(view => view.setContentSize(480, 560));
  const pi = page.getByRole('tab', { name: 'rollout', exact: true });
  const files = page.getByRole('tab', { name: 'All open questions for this rollout', exact: true });
  await pi.press('End');
  assert.equal(await files.getAttribute('aria-selected'), 'true');
  await page.getByRole('button', { name: /hidden tabs? — show zone tabs/ }).press('Enter');
  const menu = page.getByRole('dialog', { name: 'Zone tabs' });
  const close = menu.getByRole('button', { name: 'Close rollout', exact: true });
  assert.equal(await close.isDisabled(), true, 'A connecting terminal cannot be closed from either location');
  await desktop.evaluate(() => globalThis.finishTerminalAttach());
  await close.and(page.locator(':enabled')).waitFor();

  const messages = [];
  page.on('dialog', async dialog => {
    messages.push(dialog.message());
    if (messages.length === 1) await dialog.dismiss();
    else await dialog.accept();
  });
  await close.press('Enter');
  assert.equal(await pi.count(), 1);
  assert.deepEqual((await terminalCalls.jsonValue()).ended, []);
  await close.click();
  await pi.waitFor({ state: 'detached' });
  assert.deepEqual(messages, Array(2).fill('End this session and close its terminal tab?'));
  assert.deepEqual((await terminalCalls.jsonValue()).ended, [`terminal:${terminalKey}`]);
  assert.equal(await files.getAttribute('aria-selected'), 'true');
});

for (const fromOverflow of [false, true]) {
  test(`Cmd+click ends a Pi session without confirmation from ${fromOverflow ? 'overflow' : 'the tab strip'}`, { timeout: 20_000 }, async t => {
    const { desktop, page, terminalCalls } = await openFixture(t, { detachedSubagent: fromOverflow });
    const pi = page.getByRole('tab', { name: 'rollout', exact: true });
    let close;
    if (fromOverflow) {
      const window = await desktop.browserWindow(page);
      await window.evaluate(view => view.setContentSize(480, 560));
      await pi.press('End');
      await page.getByRole('button', { name: /hidden tabs? — show zone tabs/ }).press('Enter');
      close = page.getByRole('dialog', { name: 'Zone tabs' }).getByRole('button', { name: 'Close rollout', exact: true });
    } else {
      close = pi.locator('..').getByRole('button', { name: 'End session', exact: true });
    }
    const confirmations = [];
    page.on('dialog', async dialog => { confirmations.push(dialog.message()); await dialog.dismiss(); });
    await close.click({ modifiers: ['Meta'] });
    assert.deepEqual(confirmations, []);
    await pi.waitFor({ state: 'detached' });
    assert.deepEqual((await terminalCalls.jsonValue()).ended, [`terminal:${terminalKey}`]);
  });
}

test('Pi popovers keep keyboard focus, module highlighting, alert actions and source navigation', { timeout: 45_000 }, async t => {
  const { desktop, page } = await openFixture(t);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const parentInput = page.getByRole('tabpanel', { name: 'rollout', exact: true }).locator('[data-terminal-input]');
  const childInput = page.getByRole('tabpanel', { name: 'Fixture reviewer', exact: true }).locator('[data-terminal-input]');
  const childTab = page.getByRole('tab', { name: 'Fixture reviewer', exact: true });
  const referenced = childTab.and(page.locator('[data-referenced]'));
  const trigger = page.getByRole('button', { name: 'Subagents', exact: true });
  const subagents = page.getByRole('dialog', { name: 'Subagents', exact: true });
  const choice = subagents.getByRole('button', { name: 'Fixture reviewer', exact: true });
  const working = '[data-signal="agent-working"]';
  const bell = page.getByRole('button', { name: /^Agent alerts/ });
  const alerts = page.getByRole('dialog', { name: 'Agent alerts', exact: true });
  const markAll = alerts.getByRole('button', { name: 'Mark all as read', exact: true });
  const row = alerts.getByRole('button', { name: /Rollout stalled/ });
  const banners = page.getByRole('region', { name: 'Active alerts', exact: true });
  const window = await desktop.browserWindow(page);

  await assertFocus(parentInput);
  await page.getByRole('button', { name: 'Agent alerts (3 unread)', exact: true }).waitFor();
  await desktop.evaluate(() => globalThis.presentFixtureAlert('warning'));
  await banners.getByText('warning: Check deployment capacity').waitFor();
  if (screenshots) await mkdir(screenshots, { recursive: true });
  for (const [width, height] of [[1100, 750], [480, 560]]) {
    await window.evaluate((view, [width, height]) => view.setContentSize(width, height), [width, height]);
    await page.waitForFunction(([width, height]) => innerWidth === width && innerHeight === height, [width, height]);
    for (const theme of ['light', 'dark']) {
      await clickAppMenu(desktop, `theme-${theme}`);
      await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
      const suffix = `${theme}-${width}x${height}`;
      await bell.press('Enter');
      await assertFocus(markAll);
      await page.keyboard.press('Tab');
      await assertFocus(row);
      await capture(alerts, `alerts-${suffix}`, width, height);
      await page.keyboard.press('Escape');
      await alerts.waitFor({ state: 'hidden' });
      await assertFocus(bell);
      await trigger.press('Enter');
      await assertFocus(choice);
      await choice.locator(working).waitFor();
      await childTab.locator(working).waitFor();
      await referenced.waitFor();
      assert.equal(await childTab.getAttribute('aria-selected'), 'false');
      await capture(subagents, `subagents-${suffix}`, width, height);
      await page.keyboard.press('Escape');
      await subagents.waitFor({ state: 'hidden' });
      await assertFocus(trigger);
      await referenced.waitFor({ state: 'detached' });
    }
  }
  await trigger.press('Enter');
  await assertFocus(choice);
  await page.keyboard.press('Enter');
  await subagents.waitFor({ state: 'hidden' });
  await assertFocus(childInput);
  const parentTrigger = page.getByRole('button', { name: 'Parent agent', exact: true });
  const parentDialog = page.getByRole('dialog', { name: 'Parent agent', exact: true });
  const goToParent = parentDialog.getByRole('button', { name: 'Go to parent agent', exact: true });
  const forwarding = parentDialog.getByRole('button', { name: 'Forward manual exchanges' });
  const parentTab = page.getByRole('tab', { name: 'rollout', exact: true });
  const parentReference = parentTab.and(page.locator('[data-referenced]'));
  await parentTrigger.press('Enter');
  await assertFocus(goToParent);
  await parentReference.waitFor();
  assert.equal(await parentTab.getAttribute('aria-selected'), 'false');
  await page.keyboard.press('Tab');
  await assertFocus(forwarding);
  await parentReference.waitFor({ state: 'detached' });
  await parentDialog.getByRole('button', { name: 'Forward manual exchanges', pressed: true }).waitFor();
  await page.keyboard.press('Space');
  await parentTrigger.locator('svg[data-slot="parent-agent-off"]').waitFor();
  assert.equal(await forwarding.getAttribute('aria-pressed'), 'false');
  await goToParent.hover();
  await parentReference.waitFor();
  await goToParent.click();
  await parentReference.waitFor({ state: 'detached' });
  await assertFocus(parentInput);

  await bell.press('Enter');
  await assertFocus(markAll);
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Agent alerts', exact: true }).waitFor();
  assert.equal(await markAll.isDisabled(), true);
  assert.equal(await row.getAttribute('data-unread'), 'false');
  await page.keyboard.press('Escape');
  await alerts.waitFor({ state: 'hidden' });
  await assertFocus(bell);
  await banners.getByRole('button', { name: 'Dismiss alert banner' }).click();
  await banners.waitFor({ state: 'hidden' });

  const dashboard = page.getByRole('tab', { name: 'The Workspace', exact: true });
  await dashboard.click();
  await bell.press('Enter');
  await assertFocus(row);
  await page.keyboard.press('Enter');
  await alerts.waitFor({ state: 'hidden' });
  await assertFocus(childInput);
  await dashboard.click();
  await desktop.evaluate(() => globalThis.presentFixtureAlert('critical'));
  await banners.getByRole('button', { name: 'Go to source' }).click();
  await banners.waitFor({ state: 'hidden' });
  await assertFocus(childInput);
});
