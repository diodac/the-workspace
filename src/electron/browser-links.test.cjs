const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { mkdir, mkdtemp, realpath, rm, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { test } = require('node:test');

// Keep this smoke on the trusted renderer: the real Browser/Pi session and
// redirect boundaries have separate tests. Never show/focus a native fixture.
test('modified Markdown and xterm links create scoped Browser cards in the hidden renderer', { timeout: 35_000 }, async t => {
  delete process.env.PWDEBUG;
  delete process.env.npm_config_pwdebug;
  delete process.env.npm_package_config_pwdebug;
  const { _electron } = require('playwright');
  const scratch = await realpath(await mkdtemp('/tmp/ws-browser-link-'));
  const root = path.join(scratch, 'workspace');
  const profile = path.join(scratch, 'profile');
  const scripts = path.join(root, '.agents/skills/the-workspace/scripts');
  const task = { id: 'links', title: 'Link fixture', path: path.join(root, 'tasks/links'), tags: [], archived: false, error: null };
  const markdownUrl = 'https://example.test/from-markdown?q=1';
  const terminalUrl = 'https://example.test/from-terminal';
  const ids = { lead: randomUUID(), alternate: randomUUID(), token: randomUUID(), leadModule: randomUUID(), alternateModule: randomUUID() };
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
    else if (process.argv[2] === 'show') console.log(JSON.stringify({ ...task, markdown: ${JSON.stringify(`[Open fixture link](${markdownUrl})`)} }));
    else throw new Error('Unexpected task command');
  `);
  const env = { ...process.env, WORKSPACE_HC_BIN: path.join(scratch, 'no-herdr') };
  for (const key of Object.keys(env)) {
    if (key.startsWith('WORKSPACE_DELEGATION_') || key.startsWith('HC_') || key.startsWith('WORKSPACE_PI_') || key === 'ELECTRON_RENDERER_URL') delete env[key];
  }
  desktop = await _electron.launch({ executablePath: require('electron'),
    args: [path.resolve(__dirname, '../..'), `--user-data-dir=${profile}`, '--workspace-hidden-test-window', '--disable-background-networking'], env });
  const page = await desktop.firstWindow();
  page.setDefaultTimeout(5000);
  const captured = await desktop.evaluateHandle(({ app, BrowserWindow, ipcMain }, { ids, terminalUrl }) => {
    const [win] = BrowserWindow.getAllWindows();
    if (win.isVisible() || win.isFocused() || (process.platform === 'darwin' && app.isActive())) throw new Error('Fixture must stay hidden and inactive');
    const calls = { terminals: [], follows: [], choices: [], external: [] };
    const pending = new Set();
    const mock = (channel, handler) => { ipcMain.removeHandler(channel); ipcMain.handle(channel, handler); };
    mock('terminal:attach', (_event, _root, context, target) => {
      // StrictMode can attach the same module more than once; keep its mock identity tied to the module, not the call order.
      const attachment = context.kind === 'workspace' ? target.key : target.key === ids.leadModule ? ids.lead : ids.alternate;
      calls.terminals.push({ context, attachment });
      pending.add(attachment);
      return { attachment, browserAvailable: true };
    });
    mock('terminal:read', (_event, id) => pending.delete(id) ? {
      bytes: new TextEncoder().encode(`\x1b]8;;${terminalUrl}\x1b\\Fixture terminal link\x1b]8;;\x1b\\\r\n`),
    } : new Promise(() => {}));
    mock('pi:view-state', () => ({ apps: [], sessionId: null, historySessionId: null }));
    for (const key of ['visibility', 'resize', 'colors', 'detach', 'write']) mock(`terminal:${key}`, () => {});
    mock('workspace:open-web-link', (_event, href) => { calls.external.push(href); });
    mock('browser:command', (_event, scope, command) => {
      if (command.action === 'follow-link') {
        calls.follows.push({ scope, command });
        win.webContents.send('browser:changed', { id: scope.id, url: command.url, addressRevision: 1, title: 'Fixture page', loading: false,
          canGoBack: false, canGoForward: false, sharePage: ids.token, linkChoice: command.attachments.length > 1 ? { token: ids.token, attachments: command.attachments } : undefined });
      }
      if (command.action === 'choose-link-pi') calls.choices.push({ scope, command });
    });
    return calls;
  }, { ids, terminalUrl });
  const taskButton = page.getByRole('button', { name: /^Link fixture/ });
  await taskButton.waitFor();
  await page.evaluate(({ root, task, ids }) => {
    const modules = [{ id: crypto.randomUUID(), value: 'briefing' }, { id: ids.leadModule, value: 'pi', title: 'Lead fixture' },
      { id: ids.alternateModule, value: 'pi', title: 'Alternate fixture' }];
    localStorage.setItem(`workspace-task-layout:v1:${JSON.stringify([root, task.id, false])}`, JSON.stringify({
      tree: { kind: 'zone', id: crypto.randomUUID(), modules, activeId: modules[0].id },
    }));
  }, { root, task, ids });
  await taskButton.click();
  const link = page.getByRole('link', { name: 'Open fixture link' });
  await link.click();
  await link.evaluate(node => node.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true, detail: 1 })));
  assert.deepEqual((await captured.jsonValue()).follows, []);
  assert.deepEqual((await captured.jsonValue()).external, [markdownUrl, markdownUrl]);
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  await link.click({ modifiers: [modifier] });
  const chooser = page.getByRole('dialog', { name: 'Choose Pi terminal' });
  await chooser.getByRole('button', { name: 'Alternate fixture' }).click();
  const after = await captured.jsonValue();
  const [trusted] = after.follows;
  assert.equal(after.follows.length, 1);
  assert.equal(trusted.scope.taskId, task.id);
  assert.equal(trusted.scope.workspaceTabId, undefined);
  assert.equal(trusted.command.url, markdownUrl);
  assert.deepEqual(trusted.command.attachments, [ids.lead, ids.alternate]);
  assert.deepEqual(after.choices, [{ scope: trusted.scope, command: { action: 'choose-link-pi', attachment: ids.alternate, token: ids.token } }]);

  await page.getByRole('button', { name: 'New general tab' }).click();
  await page.getByRole('textbox', { name: 'Tab name' }).fill('General fixture');
  await page.getByRole('button', { name: 'Create tab', exact: true }).click();
  const terminal = page.getByRole('tabpanel', { name: 'Pi', exact: true });
  const label = terminal.locator('.xterm-rows').getByText('Fixture terminal link', { exact: true });
  await label.waitFor();
  const { x, y, width, height } = await label.boundingBox();
  await page.mouse.move(x + width / 2, y + height / 2);
  await terminal.locator('.xterm-cursor-pointer').waitFor();
  await page.keyboard.down(modifier);
  try { await page.mouse.click(x + width / 2, y + height / 2); }
  finally { await page.keyboard.up(modifier); }
  await page.getByRole('tab', { name: 'Fixture page', exact: true }).waitFor();
  const final = await captured.jsonValue();
  const source = final.terminals.find(({ context }) => context.kind === 'workspace');
  assert.ok(source);
  assert.equal(final.follows.length, 2);
  assert.deepEqual(final.follows[1].command, { action: 'follow-link', url: terminalUrl, attachments: [source.attachment] });
  assert.equal(final.follows[1].scope.workspaceTabId, source.context.id);
  assert.equal(final.follows[1].scope.taskId, undefined);
});
