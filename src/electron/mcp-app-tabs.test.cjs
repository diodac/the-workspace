const assert = require('node:assert/strict');
const { once } = require('node:events');
const { mkdir, mkdtemp, realpath, rm, writeFile } = require('node:fs/promises');
const { createServer } = require('node:http');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const electron = require('electron');
const { _electron } = require('playwright');

async function openFixture(t) {
  const scratch = await realpath(await mkdtemp(path.join(tmpdir(), 'ws-mcp-app-tabs-')));
  const root = path.join(scratch, 'workspace');
  const loads = { Alpha: 0, Beta: 0, Gamma: 0 };
  const server = createServer((request, response) => {
    const label = new URL(request.url, 'http://localhost').pathname.slice(1);
    if (!Object.hasOwn(loads, label)) { response.writeHead(404).end(); return; }
    loads[label]++;
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><h1>${label}</h1><label>Local state <input></label>`);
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
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const scripts = path.join(root, '.agents/skills/the-workspace/scripts');
  const taskDir = path.join(root, 'tasks', 'fixture');
  await Promise.all([scripts, taskDir, path.join(root, 'tools')].map(dir => mkdir(dir, { recursive: true })));
  await writeFile(path.join(root, 'tools/run-with-node.sh'), 'exec "$@"\n');
  await writeFile(path.join(scripts, 'task.mjs'), `
    const task = ${JSON.stringify({ id: 'fixture', title: 'MCP Tabs fixture', path: taskDir, tags: [], archived: false, error: null })};
    if (process.argv[2] === 'list') console.log(JSON.stringify({ tasks: [task] }));
    else if (process.argv[2] === 'show') console.log(JSON.stringify({ ...task, markdown: '# Fixture' }));
    else throw new Error('Unexpected task command');
  `);
  desktop = await _electron.launch({
    executablePath: electron,
    args: [path.resolve(__dirname, '../..'), `--user-data-dir=${path.join(scratch, 'profile')}`, '--workspace-hidden-test-window'],
    env: { ...process.env, WORKSPACE_HC_BIN: path.join(scratch, 'missing-hc') },
  });
  const page = await desktop.firstWindow();
  page.setDefaultTimeout(5000);
  // Like the Pi popover fixture, drive the real renderer through isolated IPC replies.
  const closeRequests = await desktop.evaluateHandle(async ({ BrowserWindow, dialog, ipcMain, Menu }, { root, port }) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
    let apps = ['Alpha', 'Beta', 'Gamma'].map((label, index) => ({
      id: `00000000-0000-4000-8000-00000000000${index + 1}`, server: 'fixture', tool: label,
      url: `http://localhost:${port}/${label}?fixture=1`,
    }));
    const requests = [];
    const mock = (channel, reply) => {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, reply);
    };
    mock('terminal:attach', () => ({ attachment: 'fixture-attachment', browserAvailable: false }));
    mock('terminal:read', () => new Promise(() => {}));
    for (const channel of ['terminal:resize', 'terminal:colors', 'terminal:detach']) mock(channel, () => {});
    mock('pi:view-state', () => ({ apps, historySessionId: null }));
    mock('pi:close-mcp-app', (_event, attachment, id) => {
      requests.push({ attachment, tool: apps.find(app => app.id === id)?.tool });
      apps = apps.filter(app => app.id !== id);
    });
    const item = Menu.getApplicationMenu().getMenuItemById('open-workspace');
    const deadline = Date.now() + 5000;
    while (!item.enabled && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
    if (!item.enabled) throw new Error('Open Workspace menu did not become enabled.');
    item.click({}, BrowserWindow.getAllWindows()[0], {});
    return requests;
  }, { root, port: server.address().port });
  await page.getByRole('button', { name: /^MCP Tabs fixture/ }).click();
  const panel = page.getByRole('region', { name: 'MCP Apps', exact: true });
  await panel.waitFor();
  return { page, panel, loads, closeRequests };
}

test('MCP Tabs preserve iframe documents when switching and closing other apps', { timeout: 35_000 }, async t => {
  const { page, panel, loads, closeRequests } = await openFixture(t);
  const tablist = panel.getByRole('tablist', { name: 'Open MCP Apps', exact: true });
  const tab = label => tablist.getByRole('tab', { name: new RegExp(`fixture · ${label}$`) });
  const close = label => tablist.getByRole('button', { name: new RegExp(`^Close MCP App .*fixture · ${label}$`) });
  const host = label => panel.locator(`iframe[title="fixture · ${label}"]`);
  const input = label => host(label).contentFrame().getByRole('textbox', { name: 'Local state' });
  const expectSelected = async label => {
    const selected = tab(label).and(tablist.getByRole('tab', { selected: true }));
    const visible = panel.getByRole('tabpanel', { name: new RegExp(`fixture · ${label}$`) });
    await selected.waitFor();
    await visible.waitFor();
    assert.equal(await visible.getAttribute('id'), await selected.getAttribute('aria-controls'));
    assert.equal(await panel.getByRole('tabpanel').count(), 1);
    assert.equal(await visible.locator('iframe').getAttribute('title'), `fixture · ${label}`);
  };
  await expectSelected('Alpha');
  await input('Alpha').fill('Keep the Alpha draft');
  const betaHost = await host('Beta').elementHandle();
  assert.ok(betaHost);
  assert.equal(await host('Beta').isVisible(), false);
  assert.equal(await tab('Beta').getByRole('button').count(), 0);
  assert.equal(await close('Beta').getAttribute('data-slot'), 'button');
  for (const label of ['Alpha', 'Beta']) {
    assert.ok(await close(label).evaluate(button => {
      const wrapper = button.parentElement;
      const trigger = wrapper.querySelector('[role="tab"]');
      const style = getComputedStyle(wrapper);
      const border = wrapper.getBoundingClientRect();
      const bounds = button.getBoundingClientRect();
      return trigger?.nextElementSibling === button && style.borderRightStyle === 'solid'
        && parseFloat(style.borderRightWidth) > 0 && style.borderRightColor !== 'rgba(0, 0, 0, 0)'
        && bounds.right < border.right && bounds.top > border.top && bounds.bottom < border.bottom;
    }), `Close ${label} should sit inside its tab's shared border`);
  }
  await tab('Alpha').focus();
  await page.keyboard.press('Tab');
  await close('Alpha').and(page.locator(':focus')).waitFor();
  await page.keyboard.press('Tab');
  await close('Beta').and(page.locator(':focus')).waitFor();
  await tab('Alpha').press('ArrowRight');
  await tab('Beta').and(page.locator(':focus')).waitFor();
  await expectSelected('Alpha');
  await page.keyboard.press('Enter');
  await expectSelected('Beta');
  await input('Beta').fill('Keep the Beta draft');
  await tab('Beta').press('ArrowLeft');
  await tab('Alpha').and(page.locator(':focus')).waitFor();
  await page.keyboard.press('Space');
  await expectSelected('Alpha');
  assert.equal(await input('Alpha').inputValue(), 'Keep the Alpha draft');
  await tab('Beta').hover();
  await page.mouse.down();
  await expectSelected('Alpha');
  await page.mouse.move(1, 1);
  await page.mouse.up();
  await expectSelected('Alpha');
  await tab('Beta').click();
  await expectSelected('Beta');
  await close('Alpha').press('Space');
  await tab('Alpha').waitFor({ state: 'detached' });
  await expectSelected('Beta');
  assert.equal(await host('Beta').evaluate((element, original) => element === original, betaHost), true);
  assert.equal(await input('Beta').inputValue(), 'Keep the Beta draft');
  await close('Beta').press('Enter');
  await tab('Beta').waitFor({ state: 'detached' });
  await expectSelected('Gamma');
  await input('Gamma').waitFor();
  assert.deepEqual(await closeRequests.jsonValue(), ['Alpha', 'Beta'].map(tool => ({ attachment: 'fixture-attachment', tool })));
  assert.deepEqual(loads, { Alpha: 1, Beta: 1, Gamma: 1 });
});
