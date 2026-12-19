const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { promisify } = require('node:util');
const { createServer: createHttpServer } = require('node:http');
const { createServer: createNetServer } = require('node:net');
const { createSocket } = require('node:dgram');
const { pathToFileURL } = require('node:url');
const { mkdir, mkdtemp, readFile, readdir, realpath, rename: movePath, rm, symlink, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const electron = require('electron');
const { _electron } = require('playwright');
const { browserInputRoutes, checkBrowserInputs } = require('./fixtures/browser-input.cjs');
const { formPage, checkBrowserForms } = require('./fixtures/browser-form.cjs');
const { actionsPage, actionFramePage, modalFramePage, checkBrowserActions } = require('./fixtures/browser-actions.cjs');
const { checkBrowserCards } = require('./fixtures/browser-cards.cjs');
const { shareWithOnlyPi } = require('./fixtures/browser-share.cjs');
const { checkBrowserPlaywright, playwrightPage } = require('./fixtures/browser-playwright.cjs');
const { checkBrowserBackground } = require('./fixtures/browser-background.cjs');
const { checkBrowserContext, titleSecret } = require('./fixtures/browser-context.cjs');
const { checkBrowserSessionDrain } = require('./fixtures/browser-session-drain.cjs');
const { diagnosticsSite, checkBrowserDiagnostics } = require('./fixtures/browser-diagnostics.cjs');

const appDir = path.resolve(__dirname, '../..');
const exec = promisify(execFile);
const hcBinary = process.env.WORKSPACE_TEST_HC_BIN;
const piBinary = process.env.WORKSPACE_TEST_PI_BIN;
const adapterSource = process.env.WORKSPACE_TEST_MCP_ADAPTER && path.resolve(process.env.WORKSPACE_TEST_MCP_ADAPTER);

async function offlinePiHome(scratch) {
  const directory = path.join(scratch, 'pi-home');
  await mkdir(directory, { mode: 0o700 });
  // The first-run animation intercepts input during startup in newer Pi versions.
  await writeFile(path.join(directory, 'settings.json'), JSON.stringify({ radiusIntroShown: true }));
  return directory;
}

async function launchDesktop(profile, env) {
  const desktop = await _electron.launch({
    executablePath: electron,
    args: [env.WORKSPACE_TEST_APP_DIR || appDir, `--user-data-dir=${profile}`, '--workspace-hidden-test-window'],
    env,
  });
  try {
    const page = await desktop.firstWindow();
    const window = await desktop.browserWindow(page);
    assert.deepEqual(await window.evaluate((view) => ({ visible: view.isVisible(), focused: view.isFocused() })), { visible: false, focused: false });
    await desktop.evaluate(({ Notification }) => {
      globalThis.deliveredNotifications = [];
      Notification.isSupported = () => true;
      Notification.prototype.show = function () { globalThis.deliveredNotifications.push({ title: this.title, body: this.body, silent: this.silent, sound: this.sound }); };
    });
    return desktop;
  } catch (error) {
    await desktop.close();
    throw error;
  }
}

async function applicationMenuItem(desktop, id, { click = false, checked } = {}) {
  const deadline = Date.now() + 6000;
  do {
    const item = await desktop.evaluate(({ Menu, BrowserWindow }, { id, click, checked }) => {
      const item = Menu.getApplicationMenu().getMenuItemById(id);
      if (!item?.enabled || (checked !== undefined && item.checked !== checked)) return null;
      const state = { label: item.label, type: item.type, accelerator: item.accelerator, checked: item.checked };
      if (click) item.click({}, BrowserWindow.getAllWindows()[0], {});
      return state;
    }, { id, click, checked });
    if (item) return item;
    await new Promise(resolve => setTimeout(resolve, 50));
  } while (Date.now() < deadline);
  throw new Error(`Application menu item ${id} did not reach the expected state.`);
}

const openWorkspaceFromMenu = (desktop) => applicationMenuItem(desktop, 'open-workspace', { click: true });
const copyPiReferenceLabel = 'Copy Pi Session Reference';
const openPiHistoryLabel = 'Open Conversation History';
const restartPiLabel = 'Restart Pi…';

async function copyPiReference(desktop, tab, expected, open = () => tab.click({ button: 'right' })) {
  await desktop.evaluate(({ Menu, clipboard }) => {
    let complete;
    globalThis.copiedPiReference = new Promise((resolve) => { complete = resolve; });
    const popup = Menu.prototype.popup;
    Menu.prototype.popup = function ({ window, callback }) {
      Menu.prototype.popup = popup;
      let copied;
      const writeText = clipboard.writeText;
      clipboard.writeText = (value) => { copied = value; };
      try { this.items.find(({ label }) => label === 'Copy Pi Session Reference')?.click({}, window, {}); }
      finally { clipboard.writeText = writeText; callback(); complete(copied); }
    };
  });
  await open();
  assert.equal(await desktop.evaluate(() => Promise.race([globalThis.copiedPiReference,
    new Promise((_, reject) => setTimeout(() => reject(new Error('Pi tab menu did not open.')), 3000).unref()),
  ])), expected);
}

async function selectDetachMenuItem(desktop, tab, { pi = true, open = () => tab.click({ button: 'right' }) } = {}) {
  const tabId = await tab.getAttribute('id');
  assert.ok(tabId);
  // Hidden windows cannot interact with OS popups. Select the item from the actual native menu template.
  await desktop.evaluate(({ Menu }) => {
    globalThis.detachedTabMenu = null;
    const popup = Menu.prototype.popup;
    Menu.prototype.popup = function ({ window, callback }) {
      Menu.prototype.popup = popup;
      globalThis.detachedTabMenu = this.items.filter(({ type }) => type !== 'separator').map(({ label }) => label);
      this.items.find(({ label }) => label === 'Detach Session')?.click({}, window, {});
      callback();
    };
  });
  await open();
  await tab.page().waitForFunction((id) => !document.getElementById(id), tabId, { timeout: 5000 });
  const items = await desktop.evaluate(() => globalThis.detachedTabMenu);
  // A background subagent may finish attaching before its tab menu opens.
  const hasReference = pi === 'either' ? items.includes(copyPiReferenceLabel) : pi;
  const history = 'Open Conversation History';
  assert.deepEqual(items, ['Rename Tab…', 'Set Tab Color…', ...(hasReference && items.includes(history) ? [history] : []),
    ...(hasReference ? [copyPiReferenceLabel] : []), ...(hasReference && items.includes(restartPiLabel) ? [restartPiLabel] : []), 'Detach Session']);
}

async function clickTerminalLink(page, terminal, label, expectedColumn) {
  const rows = terminal.locator('.xterm-rows');
  let link;
  try {
    // xterm may replace rows on resize; find the link and its coordinates in one read.
    link = await (await page.waitForFunction(({ rows, label, expectedColumn }) => {
      const row = [...rows.children].findLast((node) => node.textContent.replaceAll('\u00a0', ' ').includes(label));
      if (!row) return false;
      const column = row.textContent.replaceAll('\u00a0', ' ').indexOf(label);
      if (expectedColumn !== undefined && column !== expectedColumn) throw new Error(`Expected column ${expectedColumn}, got ${column}: ${row.textContent}`);
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      for (let text; (text = walker.nextNode());) {
        const start = text.textContent.replaceAll('\u00a0', ' ').indexOf(label);
        if (start < 0) continue;
        const range = document.createRange();
        range.setStart(text, start);
        range.setEnd(text, start + label.length);
        const { x, y, width, height } = range.getBoundingClientRect();
        if (width && height) return { x: x + width / 2, y: y + height / 2 };
      }
      return false;
    }, { rows: await rows.elementHandle(), label, expectedColumn }, { timeout: 4000 })).jsonValue();
  } catch (error) { throw new Error(`Terminal link ${label} is missing: ${await rows.innerText()}`, { cause: error }); }
  await page.mouse.move(link.x, link.y);
  await terminal.locator('.xterm-cursor-pointer').waitFor({ timeout: 3000 });
  await page.mouse.click(link.x, link.y);
}

async function createFixture(root, { nestedTask = false, archiveBrowserTask = false } = {}) {
  const scripts = path.join(root, '.agents/skills/the-workspace/scripts');
  const tools = path.join(root, 'tools');
  await Promise.all([scripts, tools, path.join(root, '.the-workspace'), path.join(root, 'tasks/first'), path.join(root, 'tasks/second')].map((dir) => mkdir(dir, { recursive: true })));
  const diagram = Array.from({ length: 18 }, (_, index) => `step${index}[Workspace step ${index + 1}]`).join(' --> ');
  await writeFile(path.join(root, 'tasks/first', 'hello.md'), [
    '# Local Markdown', 'This paragraph wraps independently of the table and diagram. '.repeat(16),
    '- Discuss **this item**.',
    '| One | Two |\n| --- | --- |\n| A | ' + 'widecolumn'.repeat(30) + ' |\n| C | 10 |\n| B | 2 |',
    `\`\`\`mermaid\nflowchart LR\n${diagram}\n\`\`\``,
  ].join('\n\n'));
  await writeFile(path.join(root, 'tasks/first', 'example.ts'), 'export const example = 42;');
  await writeFile(path.join(root, '.the-workspace/settings.json'), JSON.stringify({ version: 1, tagSettings: [{ pattern: '^frontend$', preset: 'blue' }, { pattern: '^needs-review$', preset: 'danger', priority: 10, icon: 'trophy' }] }));
  await writeFile(path.join(tools, 'run-with-node.sh'), 'printf "Fixture Node version notice\\n"; exec "$@"\n');
  await writeFile(path.join(scripts, 'task.mjs'), `
    import { resolve } from 'node:path';
    import { existsSync, readFileSync, writeFileSync } from 'node:fs';
    const saved = resolve('../../../../.the-workspace/fixture-tags.json');
    const tasks = [
      { id: 'first', title: 'First task', archived: ${archiveBrowserTask ? "existsSync(resolve('../../../../tasks/first/first.md'))" : 'false'}, tags: existsSync(saved) ? JSON.parse(readFileSync(saved, 'utf8')) : ['frontend', 'needs-review'], parent: 'second', jira: 'https://example.invalid/browse/DEMO-1', error: null },
      { id: 'second', title: 'Second task', archived: false, error: null },
      { id: 'retired', title: 'Retired child', parent: 'second', archived: true, error: null },
      ${nestedTask ? `{ id: 'first-child', title: 'Nested task', path: 'first/tasks/first-child', archived: false, error: null },` : ''}
    ].map((task) => ({ ...task, path: resolve('../../../../tasks', task.path ?? task.id) }));
    const args = process.argv.slice(2);
    if (args.join(' ') === 'list --all --json') console.log(JSON.stringify({ tasks }));
    else if (args[0] === 'tags' && args[1] === 'first') {
      const task = tasks[0];
      for (const option of args.slice(2, -1)) {
        const [, action, tag] = /^--(add|remove)-tag=(.+)$/.exec(option);
        task.tags = action === 'add' ? [...task.tags, tag] : task.tags.filter(value => value !== tag);
      }
      writeFileSync(saved, JSON.stringify(task.tags));
      console.log(JSON.stringify(task));
    } else if (args[0] === 'show' && args.length === 3 && args[2] === '--json') {
      const task = tasks.find(({ id }) => id === args[1]);
      if (!task) throw new Error('Missing task');
      console.log(JSON.stringify({ ...task, markdown: '# Briefing for ' + task.id + '\\n\\n**Read only.**' }));
    } else throw new Error('Unexpected CLI arguments');
  `);
}

test('Git changes opens parent and nested task worktree patches', { timeout: 30_000 }, async () => {
  const scratch = await realpath(await mkdtemp(path.join(tmpdir(), 'workspace-git-view-')));
  const root = path.join(scratch, 'workspace');
  let desktop;
  try {
    await createFixture(root, { nestedTask: true });
    const cwd = path.join(root, 'tasks/first/worktrees/review/sample');
    await mkdir(cwd, { recursive: true });
    await exec('git', ['init', '-q'], { cwd });
    const context = 'import a\nimport b\nimport c\n';
    await writeFile(path.join(cwd, 'hello.txt'), context + 'Original line\n');
    await exec('git', ['add', 'hello.txt'], { cwd });
    await exec('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'base'], { cwd });
    await writeFile(path.join(cwd, 'hello.txt'), context + 'Only in this checkout\n');
    const child = path.join(root, 'tasks/first/tasks/first-child/sample');
    await exec('git', ['worktree', 'add', '--detach', child, 'HEAD'], { cwd });
    await writeFile(path.join(child, 'hello.txt'), context + 'Only in the nested checkout\n');
    desktop = await launchDesktop(path.join(scratch, 'profile'), { ...process.env, WORKSPACE_HC_BIN: path.join(scratch, 'missing-hc') });
    await desktop.evaluate(({ dialog }, root) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] }); }, root);
    const page = await desktop.firstWindow();
    await openWorkspaceFromMenu(desktop);
    await page.getByRole('button', { name: /^First task/ }).click();
    await page.getByRole('button', { name: 'Split side by side' }).click();
    await page.getByRole('button', { name: 'Git changes', exact: true }).click();
    const piZone = page.getByRole('region', { name: 'Zone', exact: true }).first();
    await piZone.getByRole('button', { name: 'Add module' }).click();
    await page.getByRole('button', { name: 'Pi terminal', exact: true }).click();
    const piTabs = piZone.getByRole('tab', { name: 'first', exact: true });
    assert.equal(await piTabs.count(), 2);
    const targets = await piTabs.evaluateAll(tabs => tabs.map(tab => tab.getAttribute('aria-controls').split('-module-').at(-1)));
    const toolbar = page.getByRole('toolbar', { name: 'Git changes' });
    const checkout = toolbar.getByRole('combobox', { name: 'Checkout' });
    await checkout.waitFor();
    for (const name of ['Text view', 'Refresh', 'Review notes (0)']) await toolbar.getByRole('button', { name, exact: true }).waitFor();
    const group = toolbar.getByRole('radiogroup', { name: 'Diff layout' });
    const radio = name => group.getByRole('radio', { name, exact: true });
    const viewer = page.frameLocator('iframe[title="Isolated Git review"]');
    const file = viewer.getByRole('treeitem', { name: 'hello.txt', exact: true });
    await file.click({ timeout: 6000 });
    const expectLayout = async (name, text = 'Only in this checkout') => {
      const isSplit = name === 'Split';
      await viewer.getByText(text, { exact: true }).waitFor({ timeout: 6000 });
      await viewer.locator(`pre[data-diff-type="${isSplit ? 'split' : 'single'}"]`).waitFor({ timeout: 4000 });
      assert.equal(await group.getByRole('radio', { checked: true }).getAttribute('aria-label'), name);
      const before = await viewer.locator('[data-line][data-line-type="change-deletion"]').boundingBox();
      const after = await viewer.locator('[data-line][data-line-type="change-addition"]').boundingBox();
      assert.ok(before && after && (isSplit ? after.x > before.x && after.y === before.y : after.x === before.x && after.y > before.y),
        `Expected ${name} layout: ${JSON.stringify({ before, after })}`);
    };
    await expectLayout('Stacked');
    for (const [name, width] of [['Split', 36], ['Stacked', 35]]) {
      const box = await radio(name).boundingBox();
      assert.ok(box && box.width === width && box.height === 24, `Expected compact ${name} control: ${JSON.stringify(box)}`);
    }
    const captures = process.env.WORKSPACE_TEST_GIT_LAYOUT_SCREENSHOTS;
    if (captures) {
      await mkdir(captures, { recursive: true });
      const window = await desktop.browserWindow(page);
      const originalSize = await window.evaluate(view => view.getContentSize());
      for (const [width, height] of [[1324, 750], [720, 600]]) {
        await window.evaluate((view, size) => view.setContentSize(...size), [width, height]);
        await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
        for (const theme of ['light', 'dark']) {
          await applicationMenuItem(desktop, `theme-${theme}`, { click: true });
          await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
          for (const label of ['Split', 'Stacked']) {
            await radio(label).click();
            await expectLayout(label);
            await page.mouse.move(0, 0);
            await page.screenshot({ path: path.join(captures, `${theme}-${width}x${height}-${label.toLowerCase()}.png`), animations: 'disabled', scale: 'css' });
          }
        }
      }
      await window.evaluate((view, size) => view.setContentSize(...size), originalSize);
      await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, originalSize);
      await applicationMenuItem(desktop, 'theme-light', { click: true });
      await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
    }
    const divider = viewer.getByRole('separator', { name: 'File sidebar width' });
    const sidebar = viewer.getByRole('navigation', { name: 'Changed files' });
    const initialWidth = (await sidebar.boundingBox()).width;
    const handle = await divider.boundingBox();
    await page.mouse.move(handle.x + 3, handle.y + 35); await page.mouse.down();
    await page.mouse.move(handle.x - 29, handle.y + 35, { steps: 8 }); await page.mouse.up();
    assert.equal((await sidebar.boundingBox()).width, initialWidth - 32);
    await divider.press('ArrowRight');
    assert.equal((await sidebar.boundingBox()).width, initialWidth - 16);
    await divider.dblclick();
    assert.equal((await sidebar.boundingBox()).width, initialWidth);
    const startRow = viewer.locator('[data-line="1"][data-line-type="context"]');
    const endRow = viewer.locator('[data-line="4"][data-line-type="change-deletion"]');
    const from = await startRow.boundingBox(), to = await endRow.boundingBox();
    await page.mouse.move(from.x + 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + 18, to.y + to.height / 2, { steps: 12 });
    await page.mouse.up();
    await page.getByRole('button', { name: 'Comment on selection' }).click({ timeout: 4000 });
    assert.match(await page.locator('form blockquote').innerText(), /import b\nimport c/);
    const editor = page.getByRole('textbox', { name: 'Review comment' });
    await editor.fill('Discard only this note');
    await editor.press('Escape');
    await editor.waitFor({ state: 'hidden' });
    await toolbar.getByRole('button', { name: 'Review notes (0)' }).click();
    await checkout.press('Tab');
    await radio('Stacked').and(page.locator(':focus')).waitFor();
    await page.keyboard.press('Space');
    await expectLayout('Stacked');
    await page.keyboard.press('ArrowLeft');
    await radio('Split').and(page.locator(':focus')).waitFor();
    await expectLayout('Stacked'); // Roving focus alone does not change the selection.
    await page.keyboard.press('Enter');
    await expectLayout('Split');
    await radio('Split').click();
    await expectLayout('Split');
    await page.keyboard.press('ArrowRight');
    await radio('Stacked').and(page.locator(':focus')).waitFor();
    await page.keyboard.press('Space');
    await expectLayout('Stacked');
    await radio('Split').click();
    await expectLayout('Split');
    await writeFile(path.join(cwd, 'hello.txt'), context + 'Only in this checkout after refresh\n');
    await toolbar.getByRole('button', { name: 'Refresh', exact: true }).press('Enter');
    await file.click({ timeout: 6000 });
    await expectLayout('Split', 'Only in this checkout after refresh');
    const security = await viewer.locator('body').evaluate(async () => {
      let parentIsolated = false;
      try { void parent.document; } catch { parentIsolated = true; }
      const directive = new Promise(resolve => document.addEventListener('securitypolicyviolation', e => resolve(e.effectiveDirective), { once: true }));
      await fetch('https://example.invalid/probe').catch(() => {});
      const fetchBlocked = await directive === 'connect-src';
      return [typeof window.workspace, typeof window.require, parentIsolated, fetchBlocked, !!document.querySelector('diffs-container')];
    });
    assert.deepEqual(security, ['undefined', 'undefined', true, true, true]);
    await desktop.evaluate(({ ipcMain }) => {
      globalThis.gitDrafts = [];
      ipcMain.removeHandler('pi:append-draft');
      ipcMain.handle('pi:append-draft', (_, root, task, text, target) => { globalThis.gitDrafts.push({ task, text, target }); });
      ipcMain.removeHandler('pi:insert-draft');
      ipcMain.handle('pi:insert-draft', (_, root, task, text, target) => { globalThis.gitDrafts.push({ task, text, target }); });
    });
    async function selectWords(locator) {
      await locator.evaluate(el => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
          const start = node.textContent.indexOf('checkout');
          if (start < 0) continue;
          const range = document.createRange(); range.setStart(node, start); range.setEnd(node, start + 8);
          const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
          el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, composed: true })); return;
        }
        throw new Error('Missing fixture text');
      });
    }
    await selectWords(viewer.locator('[data-line][data-line-type="change-addition"]').first());
    await page.getByRole('button', { name: 'Comment on selection' }).click({ timeout: 4000 });
    await editor.fill('Check this change');
    await editor.press('Shift+Enter');
    await editor.pressSequentially('Second line');
    assert.equal(await editor.inputValue(), 'Check this change\nSecond line');
    await editor.press('Enter');
    await editor.waitFor({ state: 'hidden' });
    const notes = page.getByRole('list', { name: 'Task review notes' });
    await notes.getByText('checkout', { exact: true }).waitFor();
    assert.equal(await notes.getByRole('listitem').count(), 1);
    const actionBox = await page.getByRole('button', { name: 'Add review to Pi draft' }).boundingBox();
    assert.ok(actionBox.y + actionBox.height <= (await notes.boundingBox()).y);
    await notes.getByText('worktrees/review/sample/hello.txt [working tree]:new 4', { exact: true }).waitFor();
    const choose = page.getByRole('dialog', { name: 'Choose Pi draft' });
    await page.getByRole('button', { name: 'Add review to Pi draft' }).click();
    await choose.waitFor();
    await page.keyboard.press('Escape');
    await choose.waitFor({ state: 'hidden' });
    assert.deepEqual(await desktop.evaluate(() => globalThis.gitDrafts), []);
    await page.getByRole('button', { name: 'Add review to Pi draft' }).click();
    await choose.getByRole('button', { name: `first · ${targets[1].slice(0, 8)}` }).click();
    await page.getByText(/^Review added to first/).waitFor();
    await page.getByRole('button', { name: 'Text view' }).click();
    await toolbar.getByRole('button', { name: 'Tree view' }).waitFor();
    await toolbar.getByRole('button', { name: 'Review notes (1)' }).waitFor();
    await page.getByRole('button', { name: /hello\.txt/ }).click();
    const diff = page.locator('article').filter({ hasText: 'Only in this checkout' });
    await diff.getByText(/\+Only in this checkout/).waitFor();
    const diffBeforeSelection = await diff.boundingBox();
    await selectWords(diff.locator('pre'));
    await page.getByRole('button', { name: 'Add selection to Pi draft' }).click();
    const recipient = choose.getByRole('button', { name: `first · ${targets[0].slice(0, 8)}` });
    await recipient.hover();
    await piZone.locator('[role=tab][data-referenced=true]').waitFor();
    assert.equal(await piTabs.first().getAttribute('data-referenced'), 'true');
    await recipient.click();
    await piTabs.first().and(piZone.getByRole('tab', { selected: true })).waitFor();
    assert.equal(await page.getByText(/^Selection added to /).count(), 0);
    assert.deepEqual(await diff.boundingBox(), diffBeforeSelection, 'Adding a selection must not shrink or move the diff');
    const [batch, draft] = await desktop.evaluate(() => globalThis.gitDrafts);
    assert.deepEqual(batch.target, { kind: 'terminal', key: targets[1] });
    assert.match(batch.text, /Check this change\nSecond line/);
    assert.deepEqual(draft.target, { kind: 'terminal', key: targets[0] });
    assert.equal(draft.task, 'first');
    assert.deepEqual(JSON.parse(draft.text.slice('[Text note]\n'.length)), { source: 'worktrees/review/sample/hello.txt [working tree]:new 4', quote: 'checkout' });

    await checkout.selectOption({ label: 'tasks/first-child/sample (1)' });
    await page.getByRole('button', { name: /hello\.txt/ }).click();
    await page.locator('article pre').getByText(/\+Only in the nested checkout/).waitFor();
    await toolbar.getByRole('button', { name: 'Tree view' }).click();
    await file.click({ timeout: 6000 });
    await expectLayout('Split', 'Only in the nested checkout');
  } finally { await desktop?.close(); await rm(scratch, { recursive: true, force: true }); }
});

test('Ctrl+click adds a zone on the opposite side on both axes', { timeout: 15_000 }, async () => {
  const scratch = await mkdtemp(path.join(tmpdir(), 'workspace-split-'));
  const root = path.join(scratch, 'workspace');
  let desktop;
  try {
    await createFixture(root);
    desktop = await launchDesktop(path.join(scratch, 'profile'), { ...process.env, WORKSPACE_HC_BIN: path.join(scratch, 'missing-hc') });
    await desktop.evaluate(({ dialog }, root) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
    }, root);
    const page = await desktop.firstWindow();
    page.setDefaultTimeout(6000);
    await openWorkspaceFromMenu(desktop);
    await page.getByRole('button', { name: /^First task/ }).click();
    const zones = page.getByRole('region', { name: 'Zone', exact: true });
    const sourceId = await zones.first().getAttribute('data-zone-id');
    const source = zones.and(page.locator(`[data-zone-id="${sourceId}"]`));
    const empty = zones.filter({ has: page.getByRole('heading', { name: 'Empty zone', exact: true }) });

    await source.getByRole('button', { name: 'Split side by side' }).click({ button: 'right', modifiers: ['Control'] });
    assert.equal(await zones.count(), 1, 'Ctrl+right-click does not split a zone');

    for (const [name, axis] of [['Split side by side', 'x'], ['Split top and bottom', 'y']]) {
      const split = source.getByRole('button', { name, exact: true });
      for (const reverse of [false, true]) {
        await split.click({ modifiers: reverse ? ['Control'] : [] });
        await empty.waitFor();
        assert.equal(await zones.count(), 2);
        const a = await empty.boundingBox();
        const b = await source.boundingBox();
        assert.ok(reverse ? a[axis] < b[axis] : a[axis] > b[axis], `${name} with Ctrl ${reverse ? 'held' : 'released'}`);
        await empty.getByRole('button', { name: 'Close zone' }).click();
        await empty.waitFor({ state: 'detached' });
      }
    }
  } finally {
    await desktop?.close();
    await rm(scratch, { recursive: true, force: true });
  }
});

test('active task cards, open briefings and selected file previews follow disk edits', { timeout: 25_000 }, async () => {
  const scratch = await realpath(await mkdtemp(path.join(tmpdir(), 'workspace-live-files-')));
  const root = path.join(scratch, 'workspace');
  const taskDir = path.join(root, 'tasks/first');
  let desktop;
  try {
    await createFixture(root);
    await writeFile(path.join(taskDir, 'first.md'), '# Before briefing\n\nInitial content.');
    await writeFile(path.join(taskDir, 'note.md'), '# Before file');
    const late = path.join(taskDir, 'tasks/late-child');
    const catalogMarker = path.join(root, '.the-workspace/include-late-child');
    await mkdir(late, { recursive: true });
    await writeFile(path.join(late, 'late-child.md'), '# Late child');
    await writeFile(path.join(root, '.agents/skills/the-workspace/scripts/task.mjs'), `
      import { join, resolve } from 'node:path';
      import { existsSync, readFileSync, readdirSync } from 'node:fs';
      function load(dir) {
        if (!existsSync(dir)) return [];
        return readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isDirectory()).flatMap(({ name: id }) => {
          const path = join(dir, id);
          const file = join(path, id + '.md');
          const markdown = existsSync(file) ? readFileSync(file, 'utf8') : '';
          const title = markdown.split('\\n')[0].slice(2) || id;
          return [{ id, path, markdown, title, archived: false, error: null }, ...load(join(path, 'tasks'))];
        });
      }
      const includeLateChild = existsSync(${JSON.stringify(catalogMarker)});
      const tasks = load(resolve('../../../../tasks')).filter(task => includeLateChild || task.id !== 'late-child');
      console.log(JSON.stringify(process.argv[2] === 'list' ? { tasks } : tasks.find(task => task.id === process.argv[3])));
    `);
    desktop = await launchDesktop(path.join(scratch, 'profile'), { ...process.env, WORKSPACE_HC_BIN: path.join(scratch, 'missing-hc') });
    await desktop.evaluate(({ dialog }, root) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
    }, root);
    const page = await desktop.firstWindow();
    page.setDefaultTimeout(6000);
    await openWorkspaceFromMenu(desktop);
    await assert.rejects(page.evaluate(() => window.workspace.listTasks('/other')), /Invalid workspace selection/);
    const cards = page.getByRole('list', { name: 'Workspace tasks' });
    await cards.getByRole('button', { name: /^Before briefing/ }).click();
    const zones = page.getByRole('region', { name: 'Zone', exact: true });
    await zones.first().getByRole('button', { name: 'Split side by side' }).click();
    await zones.nth(1).getByRole('button', { name: 'Briefing', exact: true }).click();
    await page.getByRole('heading', { name: 'Before briefing' }).waitFor();
    await zones.nth(1).getByRole('button', { name: 'Split top and bottom' }).click();
    const files = zones.nth(2);
    await files.getByRole('button', { name: 'Files', exact: true }).click();
    const entries = files.getByRole('group', { name: 'Directory entries' });
    const note = entries.getByRole('button', { name: 'note.md', exact: true });
    await note.click();
    await page.getByRole('heading', { name: 'Before file' }).waitFor();

    const preview = files.getByRole('article', { name: 'Markdown preview' });
    const expandedWidth = (await preview.boundingBox()).width;
    const hide = files.getByRole('button', { name: 'Hide file list', expanded: true });
    await hide.click();
    await entries.waitFor({ state: 'hidden' });
    await page.getByRole('heading', { name: 'Before file' }).waitFor();
    assert.ok((await preview.boundingBox()).width > expandedWidth);

    // Change only the briefing body, so a catalog title comparison cannot trigger the refresh.
    await writeFile(path.join(taskDir, '.briefing.tmp'), '# Before briefing\n\nChanged body.');
    await movePath(path.join(taskDir, '.briefing.tmp'), path.join(taskDir, 'first.md'));
    await page.getByText('Changed body.', { exact: true }).waitFor();
    await writeFile(path.join(taskDir, 'first.md'), '# After briefing\n\nChanged again.');
    await page.getByRole('heading', { name: 'After briefing' }).waitFor();
    await page.getByRole('tab', { name: 'After briefing', selected: true }).waitFor();

    await writeFile(path.join(taskDir, '.note.tmp'), '# After file');
    await movePath(path.join(taskDir, '.note.tmp'), path.join(taskDir, 'note.md'));
    await page.getByRole('heading', { name: 'After file' }).waitFor();
    await rm(path.join(taskDir, 'note.md'));
    await zones.nth(2).getByRole('alert').filter({ hasText: 'ENOENT' }).waitFor();
    await writeFile(path.join(taskDir, 'note.md'), '# Recreated file\n\n[Open late child](workspace://task/late-child)');
    await page.getByRole('heading', { name: 'Recreated file' }).waitFor();
    const show = files.getByRole('button', { name: 'Show file list', expanded: false });
    await show.press('Enter');
    await note.waitFor();
    await hide.waitFor();
    assert.equal(await note.getAttribute('aria-current'), 'true');
    await page.getByRole('heading', { name: 'Recreated file' }).waitFor();

    await page.getByRole('tab', { name: 'The Workspace' }).click();
    const nested = path.join(taskDir, 'tasks/child');
    await mkdir(nested, { recursive: true });
    await writeFile(path.join(nested, 'child.md'), '# New child');
    const child = cards.getByRole('button', { name: /^New child/ });
    await child.waitFor();
    await rm(nested, { recursive: true });
    await child.waitFor({ state: 'detached' });
    await cards.getByRole('button', { name: /^After briefing/ }).waitFor();
    assert.equal(await cards.getByRole('button', { name: /^Late child/ }).count(), 0);
    await page.getByRole('tab', { name: 'After briefing' }).click();
    await page.getByRole('heading', { name: 'Recreated file' }).waitFor();
    // Make the task discoverable without a watcher event, so following the link must refresh the catalog.
    await writeFile(catalogMarker, '');
    await page.getByRole('link', { name: 'Open late child' }).click();
    await page.getByRole('tab', { name: 'Late child', selected: true }).waitFor();
  } finally {
    await desktop?.close();
    await rm(scratch, { recursive: true, force: true });
  }
});

test('the built app reads a workspace and keeps each task layout independent', { timeout: 30_000 }, async () => {
  const scratch = await mkdtemp(path.join(tmpdir(), 'workspace-desktop-'));
  const root = path.join(scratch, 'fixture workspace');
  const launch = () => launchDesktop(path.join(scratch, 'profile'), { ...process.env, WORKSPACE_HC_BIN: path.join(scratch, 'missing-hc') });
  let desktop;
  try {
    await createFixture(root);
    desktop = await launch();
    await desktop.evaluate(({ dialog }, fixture) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [fixture] });
    }, root);
    const page = await desktop.firstWindow();
    page.setDefaultTimeout(6000);
    const rendererErrors = [];
    page.on('pageerror', (error) => rendererErrors.push(error.message));
    await page.getByRole('status').filter({ hasText: 'Backend ready' }).waitFor();
    assert.deepEqual(await page.evaluate(() => ({
      nodeRequire: typeof window.require,
      bridge: Object.keys(window.workspace).sort(),
    })), { nodeRequire: 'undefined', bridge: [
      'addInboxItem', 'appendPiDraft', 'appendPiFileDraft', 'appendPiHistoryDraft', 'attachTerminal', 'browserCommand', 'browserHistory', 'browserPopupCommand',
      'canvasCommand', 'changeInbox', 'chooseWorkspace', 'clearBrowserHistory', 'closePiMcpApp', 'closeSubagentMcpApp', 'confirmBrowserPlacement', 'copyDroppedFiles', 'createCanvas',
      'deleteInboxItem', 'detachTerminal', 'editCanvasItem', 'editInboxItem', 'endTerminal', 'getAgentActivity', 'getBackendStatus',
      'getFileVersion', 'getInbox', 'getJiraSettings', 'getJiraSyncStatus', 'getPiAlerts', 'getPiViewState', 'getRepositoryStatus',
      'getSubagentMcpApps', 'getTaskPromptTimes', 'getWorkspaceSettings', 'gitChanges', 'gitPatch', 'htmlPreviewCommand', 'insertPiDraft', 'listCanvases', 'listFiles',
      'listSubagents', 'listTasks', 'markPiAlertsRead', 'moveCanvasNodes', 'moveInboxToEnd', 'onAgentActivityChanged', 'onApplicationMenuCommand',
      'onBrowserChanged', 'onBrowserFind', 'onBrowserHistoryChanged', 'onBrowserOpenRequest', 'onCanvasChanged', 'onCanvasOpenRequested', 'onInboxChanged', 'onJiraSyncUpdate',
      'onOpenSettings', 'onPiAlertsChanged', 'onPiConversationOpened', 'onRepositoryStatusChanged', 'onSubagentsChanged', 'onTaskPiStarted', 'onTasksChanged', 'onWorkspaceSettingsChanged',
      'openBrowserExternally', 'openInboxItem', 'openMcpAppLink', 'openPiAlert', 'openPiHistory', 'openPiLink', 'openWebLink', 'openWorkspaceFile', 'previewPiResponse',
      'readCanvas', 'readFile', 'readPiHistory', 'readTask', 'readTerminal', 'refreshJiraSync', 'refreshRepositories',
      'removeJiraSettings', 'resizeTerminal', 'resolvePiFileLink', 'restoreWorkspace', 'samplePerformance', 'saveJiraSettings', 'saveOpenTabs', 'setInboxNow',
      'setInboxNowLimit', 'setTerminalVisibility', 'showTabMenu', 'subagentDelegation', 'subagentForwarding', 'subagentReplies', 'subagentReplyPreview', 'undoInboxDelete', 'updateApplicationMenu', 'updateTag',
      'updateTerminalColors', 'writeTerminal',
    ] });
    await assert.rejects(page.evaluate(() => window.workspace.readTask('/other', 'first')), /Invalid task or workspace selection/);
    await assert.rejects(page.evaluate(() => window.workspace.previewPiResponse('ignored', 'file:///etc/hosts')), /Invalid Pi response link/);

    const windowHandle = await desktop.browserWindow(page);
    const dashboard = page.getByRole('tab', { name: 'The Workspace' });
    const titleBar = page.locator('.window-titlebar');
    const changeTheme = async (theme) => {
      assert.equal((await applicationMenuItem(desktop, `theme-${theme}`, { click: true })).type, 'radio');
      await page.waitForFunction((theme) => document.documentElement.dataset.theme === theme, theme);
    };
    const togglePerformance = () => applicationMenuItem(desktop, 'show-performance', { click: true });
    const background = () => page.locator('#root > div').evaluate((element) => getComputedStyle(element).backgroundColor);
    await applicationMenuItem(desktop, 'theme-system', { checked: true });
    await page.emulateMedia({ colorScheme: 'dark' });
    assert.equal(await background(), 'oklch(0.145 0 0)');
    await changeTheme('light');
    assert.equal(await background(), 'oklch(1 0 0)');
    await page.emulateMedia({ colorScheme: 'light' });
    await changeTheme('dark');
    assert.equal(await background(), 'oklch(0.145 0 0)');
    assert.equal((await togglePerformance()).type, 'checkbox');
    await page.waitForFunction(() => localStorage.getItem('ui:show-performance') === 'false');
    await page.reload();
    await applicationMenuItem(desktop, 'theme-dark', { checked: true });
    await applicationMenuItem(desktop, 'show-performance', { checked: false });
    await changeTheme('system');
    assert.equal(await background(), 'oklch(1 0 0)');
    assert.equal(await dashboard.getAttribute('aria-selected'), 'true');
    const bar = await titleBar.boundingBox();
    const tab = await dashboard.boundingBox();
    assert.equal(bar.y, 0);
    assert.ok(tab.y >= bar.y + bar.height, 'Screen tabs sit below the title bar');
    if (process.platform === 'darwin') {
      const { outer, content } = await windowHandle.evaluate((window) => ({ outer: window.getBounds(), content: window.getContentBounds() }));
      assert.equal(content.y, outer.y, 'Renderer should extend into the native title bar');
      assert.equal(await titleBar.evaluate(el => getComputedStyle(el).paddingLeft), '88px', 'Reserve space for the native window controls');
    }
    assert.equal((await openWorkspaceFromMenu(desktop)).accelerator, 'CmdOrCtrl+O');
    const tasks = page.getByRole('list', { name: 'Workspace tasks' });
    const first = tasks.getByRole('button', { name: /^First task/ });
    await first.waitFor();
    assert.equal(await tasks.locator(':scope > li').count(), 1);
    await tasks.getByRole('link', { name: 'Task: DEMO-1' }).waitFor();
    const disclosure = tasks.getByRole('button', { name: '1 subtask' });
    await disclosure.click();
    assert.equal(await first.count(), 0);
    await disclosure.click();
    const tag = first.locator('[data-task-tag="frontend"]');
    await first.locator('[data-task-tag="needs-review"] svg.lucide-trophy').waitFor();
    assert.equal(await page.getByText('Could not load tag styles:', { exact: false }).count(), 0);
    assert.deepEqual(await first.locator('[data-task-tag]').allTextContents(), ['needs-review', 'frontend']);
    const painted = await tag.evaluate((element) => getComputedStyle(element).backgroundColor);
    assert.equal(await page.getByRole('combobox', { name: 'Theme' }).count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Open Workspace' }).count(), 0);
    assert.equal(await page.getByRole('checkbox', { name: 'Show performance' }).count(), 0);
    await changeTheme('dark');
    assert.notEqual(await tag.evaluate((element) => getComputedStyle(element).backgroundColor), painted);
    await changeTheme('system');
    const footer = page.getByRole('contentinfo', { name: 'Application status' });
    const repositories = footer.getByRole('button', { name: 'Repositories', exact: true });
    await repositories.locator('svg[data-brand="git"]').waitFor();
    await repositories.getByText('up to date', { exact: true }).waitFor();
    await repositories.click();
    await page.getByRole('dialog', { name: 'Repository synchronization' }).getByText('No reference repositories.').waitFor();
    await page.keyboard.press('Escape');
    const performance = footer.getByRole('button', { name: 'Performance monitor' });
    assert.equal(await performance.count(), 0);
    await togglePerformance();
    await applicationMenuItem(desktop, 'show-performance', { checked: true });
    await performance.getByText(/RAM App (?:\d+ MiB|\d+\.\d GiB) \| Pi 0 MiB$/).waitFor();
    await performance.click();
    const performanceDetails = page.getByRole('dialog', { name: 'Performance details' });
    await performanceDetails.getByText(/^Renderer \(\d+\)$/).waitFor();
    await performanceDetails.getByText('App RAM', { exact: true }).waitFor();
    await performanceDetails.getByText('Pi RAM', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await tasks.getByRole('button', { name: 'Pin task: Second task', exact: true }).click();
    assert.match(await tasks.getByRole('listitem').first().innerText(), /Second task/);
    async function checkDashboardColumns(width, expected) {
      await windowHandle.evaluate((window, nextWidth) => window.setContentSize(nextWidth, 750), width);
      await page.waitForFunction(({ nextWidth, columns }) => {
        const grid = document.querySelector('ul[aria-label="Workspace tasks"]');
        return window.innerWidth === nextWidth && grid && getComputedStyle(grid).gridTemplateColumns.split(' ').length === columns;
      }, { nextWidth: width, columns: expected });
    }
    await checkDashboardColumns(820, 2);
    await checkDashboardColumns(1100, 3);
    await assert.rejects(page.evaluate((workspaceRoot) => window.workspace.readTask(workspaceRoot, '../first'), await realpath(root)), /Invalid task ID/);
    const search = page.getByRole('searchbox', { name: 'Find tasks' });
    await page.keyboard.press('ControlOrMeta+f');
    assert.equal(await search.evaluate((input) => input === document.activeElement), true);
    await search.fill('retired');
    await page.getByText('0 of 2 tasks', { exact: true }).waitFor();
    await page.getByText('No matching tasks.').waitFor();
    await search.press('Escape');
    assert.equal(await search.inputValue(), '');
    await search.fill('FRONTEND first');
    assert.equal(await tasks.getByRole('listitem').count(), 2, 'Search keeps the parent of the only match visible');
    await search.press('Enter');
    assert.equal(await page.getByRole('tab', { name: 'First task' }).getAttribute('aria-selected'), 'true');
    await dashboard.click();
    await search.press('Escape');
    await first.click();
    await page.getByRole('button', { name: 'Jira links' }).click();
    await page.getByRole('navigation', { name: 'Jira links' }).getByRole('link', { name: 'Task: DEMO-1' }).waitFor();
    await page.keyboard.press('Escape');
    await assert.rejects(page.evaluate(() => window.workspace.openWebLink('file:///etc/hosts')), /Invalid web link/);
    const toolbarTags = page.getByRole('group', { name: 'Task tags', exact: true });
    const firstToolbarTag = toolbarTags.locator('[data-task-tag]').first();
    const editTags = toolbarTags.getByRole('button', { name: 'Edit tags' });
    await toolbarTags.locator('[data-task-tag="frontend"]').waitFor();
    const toolbar = await toolbarTags.evaluate(({ parentElement }) => {
      const { left, right } = parentElement.getBoundingClientRect();
      const { paddingLeft, paddingRight } = getComputedStyle(parentElement);
      return { start: left + parseFloat(paddingLeft), end: right - parseFloat(paddingRight) };
    });
    const editBounds = await editTags.boundingBox();
    const firstTagBounds = await firstToolbarTag.boundingBox();
    const jiraBounds = await page.getByRole('button', { name: 'Jira links' }).boundingBox();
    assert.equal(editBounds.x, toolbar.start);
    assert.ok(editBounds.x < firstTagBounds.x);
    assert.ok(Math.abs(jiraBounds.x + jiraBounds.width - toolbar.end) < 1, 'Jira is right-aligned');
    assert.equal(await page.getByLabel('New tag').count(), 0);
    await editTags.click();
    await page.getByLabel('New tag').fill('verified');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByRole('button', { name: 'Remove tag verified' }).waitFor();
    await page.keyboard.press('Escape');
    await dashboard.click();
    await first.locator('[data-task-tag="verified"]').waitFor();
    await first.click();
    await toolbarTags.locator('[data-task-tag="verified"]').waitFor();
    await page.getByRole('button', { name: 'Edit tags' }).click();
    await page.getByRole('button', { name: 'Remove tag verified' }).click();
    await page.getByRole('button', { name: 'Remove tag verified' }).waitFor({state:'detached'});
    await page.keyboard.press('Escape');
    const zones = page.getByRole('tabpanel').getByRole('region', { name: 'Zone', exact: true });
    await zones.getByRole('tab', { name: 'first', exact: true }).waitFor();
    assert.equal(await zones.count(), 1);
    const terminalFrame = await zones.first().locator('.terminal-frame').elementHandle();
    async function checkTerminalInsets() {
      await page.waitForFunction((frame) => {
        const screen = frame.querySelector('.xterm-screen')?.getBoundingClientRect();
        if (!screen?.width || !screen.height) return false;
        const bounds = frame.getBoundingClientRect();
        const left = screen.left - bounds.left;
        const right = bounds.right - screen.right;
        return left >= 5 && left <= 10 && Math.abs(left - right) < 0.5 && bounds.bottom - screen.bottom >= 5;
      }, terminalFrame);
    }
    await checkTerminalInsets();
    const controls = zones.first().getByRole('group', { name: 'Zone layout' });
    assert.equal(await controls.evaluate((node) => getComputedStyle(node).opacity), '0');
    await zones.first().locator('.zone-header').hover();
    assert.equal(await controls.evaluate((node) => getComputedStyle(node).opacity), '1');
    await zones.first().getByRole('button', { name: 'Split side by side' }).click();
    assert.equal(await zones.count(), 2);
    const divider = page.getByRole('separator', { name: 'Resize zones' });
    const bounds = await divider.boundingBox();
    await page.mouse.move(bounds.x + 4, bounds.y + 20);
    await page.mouse.down();
    await page.mouse.move(bounds.x + 140, bounds.y + 20, { steps: 5 });
    await page.mouse.up();
    assert.ok(Number(await divider.getAttribute('aria-valuenow')) > 55);
    await divider.press('Home');
    assert.equal(await divider.getAttribute('aria-valuenow'), '15');
    await divider.press('ArrowRight');
    assert.equal(await divider.getAttribute('aria-valuenow'), '20');
    await divider.dblclick();
    assert.equal(await divider.getAttribute('aria-valuenow'), '50');
    await checkTerminalInsets();
    await zones.nth(1).getByRole('button', { name: 'Briefing', exact: true }).click();
    await page.getByRole('heading', { name: 'Briefing for first' }).waitFor();
    await zones.nth(1).getByRole('button', { name: 'Split top and bottom' }).click();
    assert.equal(await zones.count(), 3);
    await zones.nth(2).getByRole('button', { name: 'Files', exact: true }).click();
    const files = zones.nth(2);
    await files.getByRole('button', { name: 'hello.md', exact: true }).click();
    const markdown = files.getByRole('article', { name: 'Markdown preview' });
    await markdown.getByRole('heading', { name: 'Local Markdown' }).waitFor();
    const diagram = await markdown.getByRole('img', { name: 'Mermaid diagram' }).elementHandle();
    await page.waitForFunction((image) => image.complete && image.naturalWidth > 0, diagram);
    const preview = await markdown.elementHandle();
    const readPreviewLayout = () => preview.evaluate((article) => ({
      textLimit: getComputedStyle(article).getPropertyValue('--markdown-text-width').trim(),
      textWidth: article.querySelector('p').getBoundingClientRect().width,
      wideWidths: Array.from(article.querySelectorAll('.markdown-wide'), (block) => {
        block.scrollLeft = 50;
        return { width: block.clientWidth, scrolls: block.scrollLeft > 0 };
      }),
      width: article.clientWidth - parseFloat(getComputedStyle(article).paddingLeft) - parseFloat(getComputedStyle(article).paddingRight),
      pageScrolls: article.scrollWidth > article.clientWidth,
    }));
    const original = await readPreviewLayout();
    assert.equal(original.textLimit, '80ch');
    assert.deepEqual(original.wideWidths, [{ width: original.width, scrolls: true }, { width: original.width, scrolls: true }]);
    assert.equal(original.pageScrolls, false);
    const settingsPath = path.join(root, '.the-workspace/settings.json');
    const settings = JSON.parse(await readFile(settingsPath, 'utf8'));
    await writeFile(settingsPath, JSON.stringify({ ...settings, app: { markdownTextWidthCh: 25 } }));
    await page.waitForFunction((article) => getComputedStyle(article).getPropertyValue('--markdown-text-width').trim() === '25ch', preview);
    const narrowed = await readPreviewLayout();
    assert.ok(narrowed.textWidth < original.textWidth);
    assert.deepEqual(narrowed.wideWidths, original.wideWidths);
    assert.equal(await diagram.evaluate((image) => image.isConnected), true);
    async function addComment(zone, comment) {
      await zone.getByRole('button', { name: 'Comment on selection' }).click();
      await zone.getByRole('textbox', { name: 'Review comment' }).fill(comment);
      await zone.getByRole('button', { name: 'Add comment', exact: true }).click();
      await zone.getByText(comment, { exact: true }).waitFor();
    }
    const listItem = markdown.getByRole('listitem');
    await listItem.locator('strong').evaluate(async (element) => {
      element.scrollIntoView({ block: 'center' });
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    await listItem.locator('strong').evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      element.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    const selectionMenu = files.getByRole('group', { name: 'Selection actions' });
    await selectionMenu.waitFor();
    const menuBounds = await selectionMenu.boundingBox();
    const selectedBounds = await listItem.locator('strong').boundingBox();
    assert.ok(menuBounds.y + menuBounds.height <= selectedBounds.y, 'Selection actions should appear above the quote');
    await addComment(files, 'Review the Markdown fragment');
    const notesPanel = files.getByRole('complementary', { name: 'Review panel' });
    const rail = await notesPanel.boundingBox();
    const previewBounds = await markdown.boundingBox();
    assert.ok(rail.x >= previewBounds.x + previewBounds.width - 1, 'Review notes should open beside the preview');
    await markdown.locator('li.review-mark').waitFor();
    assert.equal(await files.getByRole('list', { name: 'Task review notes' }).locator('blockquote').textContent(), 'this item');
    await files.getByRole('button', { name: 'Review notes (1)', exact: true }).click();
    const row = markdown.locator('tbody tr').filter({ hasText: /^B\s*2$/ });
    await row.getByRole('cell', { name: 'B', exact: true }).click();
    await addComment(files, 'This comment belongs to row B');
    await row.locator('xpath=self::tr[contains(@class,"review-mark")]').waitFor();
    await files.getByRole('button', { name: 'Review notes (2)', exact: true }).click();
    const sortByOne = markdown.getByRole('button', { name: 'One', exact: true });
    await sortByOne.click();
    assert.deepEqual(await markdown.locator('tbody tr td:first-child').allTextContents(), ['A', 'B', 'C']);
    await sortByOne.click();
    assert.deepEqual(await markdown.locator('tbody tr td:first-child').allTextContents(), ['C', 'B', 'A']);
    assert.equal(await row.evaluate((node) => node.classList.contains('review-mark')), true);
    assert.match(await readFile(path.join(root, 'tasks/first/hello.md'), 'utf8'), /\| C \| 10 \|\n\| B \| 2 \|/);
    await files.getByRole('button', { name: 'Source', exact: true }).click();
    await files.locator('.monaco-editor').waitFor();
    await files.getByRole('button', { name: 'example.ts', exact: true }).click();
    const code = files.locator('.view-lines');
    try { await code.getByText(/example/).first().waitFor(); }
    catch (error) { throw new Error(`Monaco failed: ${JSON.stringify(rendererErrors)}; ${await files.innerText()}`, { cause: error }); }
    await code.getByText(/example/).first().click();
    await page.keyboard.type('SHOULD_NOT_EDIT');
    assert.doesNotMatch(await code.textContent(), /SHOULD_NOT_EDIT/);
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+End');
    await addComment(files, 'Review the code fragment');
    const notes = files.getByRole('list', { name: 'Task review notes' });
    const quotes = await notes.locator('blockquote').allTextContents();
    assert.deepEqual(quotes.map((quote) => quote.replace(/\s+/g, ' ')), ['this item', 'B 2', 'export const example = 42;']);
    await notes.getByRole('listitem').nth(1).getByRole('button', { name: 'Remove comment' }).click();
    assert.deepEqual(await notes.locator('blockquote').allTextContents(), ['this item', 'export const example = 42;']);
    assert.equal(await notes.getByRole('button', { name: 'Remove comment' }).count(), 2);
    await files.getByRole('button', { name: 'Review notes (2)', exact: true }).click();
    await assert.rejects(page.evaluate((workspaceRoot) => window.workspace.readFile(workspaceRoot, '../outside'), await realpath(root)), /outside the workspace/);

    const editor = await files.locator('.monaco-editor').elementHandle();
    async function assertSameEditor() {
      assert.equal(await files.getByRole('button', { name: 'example.ts', exact: true }).getAttribute('aria-current'), 'true');
      assert.equal(await editor.evaluate((node) => node.isConnected), true);
    }
    await files.getByRole('button', { name: 'Split side by side' }).click();
    assert.equal(await zones.count(), 4);
    await assertSameEditor();
    const nestedDivider = page.getByRole('separator', { name: 'Resize zones' }).last();
    const nested = await nestedDivider.boundingBox();
    const available = (await files.boundingBox()).width + (await zones.nth(3).boundingBox()).width;
    await page.mouse.move(nested.x + 4, nested.y + 20);
    await page.mouse.down();
    await page.mouse.move(nested.x + 4 + Math.round(available * 0.2), nested.y + 20);
    await page.mouse.up();
    assert.equal(await nestedDivider.getAttribute('aria-valuenow'), '70');
    await assertSameEditor();
    await zones.nth(3).getByRole('button', { name: 'Close zone' }).click();
    assert.equal(await zones.count(), 3);
    await assertSameEditor();

    const dividers = page.getByRole('separator', { name: 'Resize zones' });
    await dividers.last().press('ArrowUp');
    const priorBounds = await files.boundingBox();
    const maximize = files.getByRole('button', { name: 'Maximize zone' });
    await maximize.press('Enter');
    assert.equal(await zones.count(), 1);
    assert.equal(await dividers.count(), 0);
    const maximized = zones.first();
    await maximized.getByRole('tab', { name: 'Files' }).waitFor();
    const fullBounds = await maximized.boundingBox();
    const container = await maximized.evaluate((node) => {
      const { width, height } = node.parentElement.getBoundingClientRect();
      return { width, height };
    });
    assert.deepEqual({ width: fullBounds.width, height: fullBounds.height }, container);
    assert.equal(await editor.evaluate((node) => node.isConnected), true);
    await maximized.getByRole('button', { name: 'Restore layout' }).press('Enter');
    assert.equal(await zones.count(), 3);
    assert.equal(await dividers.last().getAttribute('aria-valuenow'), '45');
    assert.deepEqual(await files.boundingBox(), priorBounds);
    await assertSameEditor();

    const addModule = files.getByRole('group', { name: 'Zone layout' }).getByRole('button', { name: 'Add module' });
    const modulePicker = page.getByRole('dialog', { name: 'Add module' });
    await addModule.press('Enter');
    await modulePicker.waitFor();
    assert.deepEqual(await modulePicker.getByRole('button').allTextContents(), ['Pi terminal', 'Shell', 'Briefing', 'Journal', 'Files', 'Git changes', 'Browser', 'Canvas']);
    await page.keyboard.press('Escape');
    await modulePicker.waitFor({ state: 'hidden' });
    await addModule.click();
    await modulePicker.getByRole('button', { name: 'Briefing', exact: true }).click();
    await modulePicker.waitFor({ state: 'hidden' });
    await files.getByRole('tab', { name: 'Briefing', selected: true }).waitFor();
    assert.deepEqual(await files.getByRole('tab').allTextContents(), ['Files', 'Briefing']);
    assert.equal(await zones.count(), 3, 'Adding a module uses the target zone without splitting');
    assert.equal(await editor.evaluate((node) => node.isConnected), true, 'Adding a module preserves the existing editor');
    await files.getByRole('button', { name: 'Close Briefing' }).click();
    await assertSameEditor();

    const merged = zones.nth(1);
    const fileTab = merged.getByRole('tab', { name: 'Files' });
    const briefingTab = merged.getByRole('tab', { name: 'Briefing' });
    await files.getByRole('tab', { name: 'Files' }).dragTo(briefingTab);
    assert.deepEqual(await merged.getByRole('tab').allTextContents(), ['Briefing', 'Files']);
    assert.equal(await fileTab.getAttribute('aria-selected'), 'true');
    assert.equal(await zones.count(), 3, 'Moving a module does not collapse the source zone');
    await files.getByRole('heading', { name: 'Empty zone' }).waitFor();
    await fileTab.press('ArrowLeft');
    assert.equal(await briefingTab.getAttribute('aria-selected'), 'true');
    assert.equal(await merged.getByRole('tabpanel', { name: 'Files' }).count(), 0);
    assert.equal(await editor.evaluate((node) => node.isConnected), true, 'Switching tabs keeps the editor mounted');
    await fileTab.dragTo(files.getByRole('heading', { name: 'Empty zone' }));
    await files.getByRole('tab', { name: 'Files', selected: true }).waitFor();
    await assertSameEditor();
    await briefingTab.dragTo(files.getByRole('tab', { name: 'Files' }));
    await files.getByRole('button', { name: 'Close Briefing' }).click();
    await files.getByRole('tab', { name: 'Files', selected: true }).waitFor();
    await assertSameEditor();
    assert.equal(await zones.count(), 3, 'Closing one of several tabs leaves the zone in place');
    await merged.getByRole('button', { name: 'Briefing', exact: true }).click();

    await dashboard.click();
    await tasks.getByRole('button', { name: /^Second task/ }).click();
    await zones.getByRole('tab', { name: 'second', exact: true }).waitFor();
    assert.equal(await zones.count(), 1);
    const screenTabs = page.getByRole('tablist', { name: 'Workspace screens' }).getByRole('tab');
    const firstTab = page.getByRole('tab', { name: 'First task' });
    const secondTab = page.getByRole('tab', { name: 'Second task' });
    await secondTab.dragTo(firstTab, { targetPosition: { x: 8, y: 12 } });
    assert.deepEqual(await screenTabs.allTextContents(), ['The Workspace', 'Second task', 'First task']);
    await secondTab.press('Alt+ArrowRight');
    assert.deepEqual(await screenTabs.allTextContents(), ['The Workspace', 'First task', 'Second task']);
    await dashboard.click();
    await first.click();
    assert.equal(await page.getByRole('tab', { name: 'First task' }).count(), 1);
    await page.getByRole('heading', { name: 'Briefing for first' }).waitFor();
    assert.equal(await zones.count(), 3);

    await page.getByRole('button', { name: 'Close tab: Second task', exact: true }).click();
    assert.equal(await page.getByRole('tab', { name: 'Second task' }).count(), 0);
    assert.equal(await page.getByRole('tab', { name: 'First task' }).getAttribute('aria-selected'), 'true');
    await page.getByRole('tab', { name: 'First task' }).press('Delete');
    assert.equal(await dashboard.getAttribute('aria-selected'), 'true');
    assert.equal(await dashboard.evaluate((tab) => tab === document.activeElement), true);
    assert.equal(await page.getByRole('tablist').getByRole('button', { name: /^Close tab:/ }).count(), 0);
    await first.click();
    assert.equal(await zones.count(), 3, 'Reopening a task restores its last layout');
    const filesTab = files.getByRole('tab', { name: 'Files' });
    await briefingTab.dragTo(filesTab);
    await filesTab.click();
    await files.getByRole('button', { name: 'Maximize zone' }).click();
    await page.getByRole('button', { name: 'Close tab: First task' }).click();
    assert.equal(await dashboard.getAttribute('aria-selected'), 'true');

    await first.click();
    await dashboard.click();
    await tasks.getByRole('button', { name: /^Second task/ }).click();
    await dashboard.click();
    await page.getByRole('tab', { name: 'Second task' }).press('Alt+ArrowLeft');
    assert.deepEqual(await screenTabs.allTextContents(), ['The Workspace', 'Second task', 'First task']);
    await firstTab.click();
    const normalBounds = await desktop.evaluate(({ BrowserWindow, screen }) => {
      const window = BrowserWindow.getAllWindows()[0];
      const { x, y, width, height } = screen.getPrimaryDisplay().workArea;
      window.setBounds({ x: x + 20, y: y + 20, width: Math.min(1040, width - 40), height: Math.min(710, height - 40) });
      return window.getNormalBounds();
    });
    await desktop.close();
    const tabsFile = path.join(root, '.the-workspace/app/open-tabs.json');
    const saved = JSON.parse(await readFile(tabsFile, 'utf8'));
    assert.deepEqual(saved, { version: 1, taskIds: ['second', 'first'], selectedTaskId: 'first' });
    await writeFile(tabsFile, JSON.stringify({ ...saved, taskIds: [...saved.taskIds, 'missing-task'] }));
    desktop = await launch();
    const restarted = await desktop.firstWindow();
    const restartedWindow = await desktop.browserWindow(restarted);
    assert.deepEqual(await restartedWindow.evaluate((view) => view.getNormalBounds()), normalBounds);
    const restoredTabs = restarted.getByRole('tablist', { name: 'Workspace screens' });
    await restoredTabs.getByRole('tab', { name: 'First task', selected: true }).waitFor();
    assert.deepEqual(await restoredTabs.getByRole('tab').allTextContents(), ['The Workspace', 'Second task', 'First task']);
    const backgroundPanel = await restoredTabs.getByRole('tab', { name: 'Second task' }).getAttribute('aria-controls');
    assert.equal(await restarted.locator(`[id="${backgroundPanel}"]`).getByRole('region', { name: 'Zone', includeHidden: true }).count(), 0,
      'Background task screens are not mounted during restore');
    const restoredZones = restarted.getByRole('region', { name: 'Zone', exact: true });
    await restoredZones.getByRole('tab', { name: 'Files', selected: true }).waitFor();
    assert.equal(await restoredZones.count(), 1, 'The saved maximized zone is restored');
    assert.deepEqual(await restoredZones.getByRole('tab').allTextContents(), ['Files', 'Briefing']);
    await restoredZones.getByRole('button', { name: 'Restore layout' }).click();
    assert.equal(await restoredZones.count(), 3);
    assert.equal(await restarted.getByRole('separator', { name: 'Resize zones' }).last().getAttribute('aria-valuenow'), '45');
    await restarted.getByRole('tab', { name: 'The Workspace' }).click();
    await restarted.getByRole('button', { name: 'Close tab: Second task' }).click();
    await restarted.getByRole('button', { name: 'Unpin task: Second task', exact: true }).waitFor();
    assert.match(await restarted.getByRole('list', { name: 'Workspace tasks' }).getByRole('listitem').first().innerText(), /Second task/);

    await desktop.close();
    assert.deepEqual(JSON.parse(await readFile(tabsFile, 'utf8')), { version: 1, taskIds: ['first'], selectedTaskId: null });
    await writeFile(tabsFile, JSON.stringify({ version: 1, taskIds: ['first', 'missing-task'], selectedTaskId: 'missing-task' }));
    desktop = await launch();
    const stale = await desktop.firstWindow();
    await stale.getByRole('list', { name: 'Workspace tasks' }).waitFor();
    assert.equal(await stale.getByRole('tab', { name: 'The Workspace' }).getAttribute('aria-selected'), 'true');
    assert.equal(await stale.getByRole('tab', { name: 'First task' }).count(), 1);
    await desktop.close();
    await movePath(root, path.join(scratch, 'moved workspace'));
    desktop = await launch();
    const missing = await desktop.firstWindow();
    await missing.getByRole('alert').filter({ hasText: 'Could not reopen the last workspace' }).waitFor();
    assert.equal((await applicationMenuItem(desktop, 'open-workspace')).label, 'Open Workspace…');
  } finally {
    try { await desktop?.close(); }
    finally { await rm(scratch, { recursive: true, force: true }); }
  }
});

test('opens an initialized workspace and shows tasks created by the bundled CLI', { timeout: 30_000 }, async () => {
  const scratch = await realpath(await mkdtemp(path.join(tmpdir(), 'workspace-install-')));
  const root = path.join(scratch, 'Fresh Workspace');
  let desktop;
  try {
    const env = { ...process.env, WORKSPACE_HC_BIN: path.join(scratch, 'missing-hc') };
    for (const key of ['THE_WORKSPACE_TASKS_DIR', 'WORK_SPACE_WORK_DIR', 'THE_WORKSPACE_REPOS_DIR', 'WORK_SPACE_REPOS_DIR']) delete env[key];
    await exec(process.execPath, [path.join(appDir, 'tools/init-workspace.mjs'), root], { cwd: scratch, env });
    desktop = await launchDesktop(path.join(scratch, 'profile'), env);
    await desktop.evaluate(({ dialog }, directory) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] }); }, root);
    const page = await desktop.firstWindow();
    page.setDefaultTimeout(6000);
    await openWorkspaceFromMenu(desktop);
    await page.getByText('No active tasks.', { exact: true }).waitFor();
    const readSettings = () => page.evaluate(directory => window.workspace.getWorkspaceSettings(directory), root);
    const settings = await readSettings();
    assert.equal(settings.piScrollSensitivity, 6);
    assert.equal(settings.tagRules.length, 6);
    await rm(path.join(root, '.the-workspace/settings.json'));
    assert.deepEqual(await readSettings(), settings, 'the app uses the same defaults without a settings file');
    await exec('bash', ['tools/run-with-node.sh', 'node', '.agents/skills/the-workspace/scripts/task.mjs',
      'create', 'fresh-task', '--title', 'Fresh task', '--goal', 'Verify the installed workspace.'], { cwd: root, env });
    await page.getByText('Fresh task', { exact: true }).waitFor();
  } finally {
    try { await desktop?.close(); }
    finally { await rm(scratch, { recursive: true, force: true }); }
  }
});

test('the pinned dashboard uses the shared zone layout and owns the Tasks module', { timeout: 20_000 }, async () => {
  const scratch = await realpath(await mkdtemp(path.join(tmpdir(), 'workspace-dashboard-')));
  const root = path.join(scratch, 'workspace');
  let desktop;
  try {
    await createFixture(root);
    desktop = await launchDesktop(path.join(scratch, 'profile'), { ...process.env, WORKSPACE_HC_BIN: path.join(scratch, 'missing-hc') });
    await desktop.evaluate(({ dialog }, fixture) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [fixture] }); }, root);
    const page = await desktop.firstWindow();
    page.setDefaultTimeout(6000);
    await openWorkspaceFromMenu(desktop);

    const screenTabs = page.getByRole('tablist', { name: 'Workspace screens' });
    const dashboard = screenTabs.getByRole('tab', { name: 'The Workspace' });
    const zones = page.getByRole('region', { name: 'Zone', exact: true });
    const search = page.getByRole('searchbox', { name: 'Find tasks' });
    await zones.getByRole('tab', { name: 'Tasks', selected: true }).waitFor();
    assert.equal(await dashboard.getAttribute('draggable'), 'false');
    assert.equal(await screenTabs.getByRole('button', { name: 'Close tab: The Workspace' }).count(), 0);
    await dashboard.press('Delete');
    assert.equal(await dashboard.getAttribute('aria-selected'), 'true');

    await search.fill('first');
    await zones.getByRole('button', { name: 'Split side by side' }).click();
    await zones.first().getByRole('tab', { name: 'Tasks' }).dragTo(zones.last().getByRole('heading', { name: 'Empty zone' }));
    await zones.last().getByRole('tab', { name: 'Tasks', selected: true }).waitFor();
    assert.equal(await search.inputValue(), 'first');
    await zones.first().getByRole('button', { name: 'Add module' }).click();
    const picker = page.getByRole('dialog', { name: 'Add module' });
    assert.deepEqual(await picker.getByRole('button').allTextContents(), ['Tasks', 'Files']);
    await page.keyboard.press('Escape');

    await search.press('Enter');
    await screenTabs.getByRole('tab', { name: 'First task', selected: true }).waitFor();
    await zones.getByRole('button', { name: 'Add module' }).click();
    await picker.getByRole('button', { name: 'Files', exact: true }).waitFor();
    assert.equal(await picker.getByRole('button', { name: 'Tasks', exact: true }).count(), 0);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'New general tab' }).click();
    const create = page.getByRole('dialog', { name: 'New general tab' });
    await create.getByLabel('Tab name').fill('Notes');
    await create.getByRole('button', { name: 'Create tab' }).click();
    const localNote = path.join(root, 'general-notes.md');
    await writeFile(localNote, '# General tab notes');
    await zones.getByRole('button', { name: 'Add module' }).click();
    await picker.getByRole('button', { name: 'Files', exact: true }).waitFor();
    assert.equal(await picker.getByRole('button', { name: 'Tasks', exact: true }).count(), 0);
    await picker.getByRole('button', { name: 'Files', exact: true }).click();
    await zones.getByRole('button', { name: 'general-notes.md', exact: true }).click();
    await zones.getByRole('heading', { name: 'General tab notes' }).waitFor();
    await desktop.evaluate(({ dialog }, missing) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [missing] }); }, path.join(scratch, 'missing-workspace'));
    await openWorkspaceFromMenu(desktop);
    await page.getByRole('alert').filter({ hasText: 'missing-workspace' }).waitFor();
    assert.equal(await screenTabs.getByRole('tab', { name: 'Notes' }).getAttribute('aria-selected'), 'true');
    await desktop.evaluate(({ dialog }) => { dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] }); });
    await openWorkspaceFromMenu(desktop);
    await page.getByRole('alert').filter({ hasText: 'missing-workspace' }).waitFor({ state: 'hidden' });
    await dashboard.click();
    assert.equal(await search.inputValue(), 'first', 'Switching screens keeps the module mounted');
    await zones.last().getByRole('button', { name: 'Maximize zone' }).click();
    await page.reload();
    await zones.getByRole('button', { name: 'Restore layout' }).click();
    assert.equal(await zones.count(), 2);
    await zones.last().getByRole('tab', { name: 'Tasks', selected: true }).waitFor();
    assert.equal(await screenTabs.getByRole('tab').first().textContent(), 'The Workspace');
    await writeFile(localNote, '# General tab notes from disk');
    await screenTabs.getByRole('tab', { name: 'Notes', exact: true }).click();
    await zones.getByRole('heading', { name: 'General tab notes from disk' }).waitFor();
    await zones.getByRole('button', { name: 'Recent previews' }).click();
    await page.getByRole('dialog', { name: 'Recent previews' }).getByRole('button', { name: /File\s+general-notes\.md/ }).waitFor();
  } finally {
    try { await desktop?.close(); }
    finally { await rm(scratch, { recursive: true, force: true }); }
  }
});

test('a zone shows, opens and closes tabs that do not fit in its header', { timeout: 20_000 }, async () => {
  const scratch = await realpath(await mkdtemp(path.join(tmpdir(), 'workspace-zone-tabs-')));
  const root = path.join(scratch, 'workspace');
  let desktop;
  try {
    await createFixture(root);
    desktop = await launchDesktop(path.join(scratch, 'profile'), { ...process.env, WORKSPACE_HC_BIN: path.join(scratch, 'missing-hc') });
    await desktop.evaluate(({ dialog }, fixture) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [fixture] }); }, root);
    const page = await desktop.firstWindow();
    page.setDefaultTimeout(5000);
    const window = await desktop.browserWindow(page);
    const resize = (width) => window.evaluate((view, size) => view.setContentSize(size, 700), width);
    await resize(640);
    await openWorkspaceFromMenu(desktop);
    await page.getByRole('searchbox', { name: 'Find tasks' }).waitFor();

    const titles = Array.from({ length: 6 }, (_, i) => `Project workspace ${i + 1}`);
    const modules = titles.map(title => ({ id: randomUUID(), value: 'tasks', title }));
    await page.evaluate(({ root, modules, id }) => {
      localStorage.setItem(`workspace-dashboard-layout:v1:${root}`, JSON.stringify({ tree: { kind: 'zone', id, modules, activeId: modules[0].id } }));
    }, { root, modules, id: randomUUID() });
    await page.reload();

    const zone = page.getByRole('region', { name: 'Zone', exact: true });
    const tabs = zone.getByRole('tablist', { name: 'Zone modules' });
    const overflow = zone.getByRole('button', { name: /hidden tabs? — show zone tabs/ });
    const menu = page.getByRole('dialog', { name: 'Zone tabs' });
    const first = tabs.getByRole('tab', { name: titles[0] });
    const last = tabs.getByRole('tab', { name: titles.at(-1) });
    const revealed = (tab) => tab.evaluate(el => {
      const bounds = el.parentElement.getBoundingClientRect();
      const viewport = el.closest('[role="tablist"]').getBoundingClientRect();
      return bounds.left >= viewport.left - 1 && bounds.right <= viewport.right + 1;
    });
    await overflow.waitFor();
    assert.equal(await overflow.evaluate(el => getComputedStyle(el).opacity), '1');
    const visibleTabs = await Promise.all((await tabs.getByRole('tab').all()).map(revealed));
    assert.equal(await overflow.textContent(), `+${visibleTabs.filter(visible => !visible).length}`);
    assert.equal(await revealed(first), true);
    assert.equal(await revealed(last), false);
    await tabs.evaluate(el => { el.scrollLeft = el.scrollWidth; });
    assert.equal(await revealed(last), true, 'The existing strip is still scrollable');
    assert.equal(await revealed(first), false);
    await tabs.evaluate(el => { el.scrollLeft = 0; });

    await overflow.press('Enter');
    await menu.waitFor();
    assert.deepEqual(await menu.locator('[data-zone-tab-choice]').allTextContents(), titles);
    for (const title of titles) assert.equal(await menu.getByRole('button', { name: `Close ${title}`, exact: true }).count(), 1);
    assert.equal(await menu.getByRole('button', { name: titles[0], exact: true }).getAttribute('aria-current'), 'true');
    await menu.getByRole('button', { name: titles.at(-1), exact: true }).press('Enter');
    await menu.waitFor({ state: 'hidden' });
    assert.equal(await last.getAttribute('aria-selected'), 'true');
    assert.equal(await last.evaluate(el => el === document.activeElement), true);
    assert.equal(await revealed(last), true);

    const fittingWidth = await tabs.evaluate(el => innerWidth + el.scrollWidth - el.parentElement.clientWidth + 16);
    await resize(fittingWidth);
    await overflow.waitFor({ state: 'hidden' });
    assert.equal(await tabs.getByRole('tab').count(), 6);
    assert.equal(await first.getAttribute('aria-selected'), 'false');
    await resize(640);
    await overflow.waitFor();
    assert.equal(await revealed(last), true);
    assert.equal(await revealed(first), false);

    await overflow.press('Enter');
    await menu.getByRole('button', { name: titles[0], exact: true }).and(page.locator(':focus')).waitFor();
    await page.keyboard.press('Tab');
    assert.equal(await menu.getByRole('button', { name: `Close ${titles[0]}`, exact: true }).evaluate(el => el === document.activeElement), true);
    await page.keyboard.press('Enter');
    await first.waitFor({ state: 'detached' });
    assert.equal(await last.getAttribute('aria-selected'), 'true', 'Closing a hidden tab does not select it');
    assert.equal(await menu.getByRole('button', { name: titles[0], exact: true }).count(), 0);
    assert.equal(await menu.getByRole('button', { name: titles[1], exact: true }).evaluate(el => el === document.activeElement), true);
    await menu.getByRole('button', { name: `Close ${titles.at(-1)}`, exact: true }).click();
    await last.waitFor({ state: 'detached' });
    await tabs.getByRole('tab', { name: titles.at(-2), selected: true }).waitFor();
    assert.equal(await menu.isVisible(), true);
    for (const title of titles.slice(1, -2)) {
      await menu.getByRole('button', { name: `Close ${title}`, exact: true }).click();
      await tabs.getByRole('tab', { name: title, exact: true }).waitFor({ state: 'detached' });
      if (await overflow.count() === 0) break;
    }
    await menu.waitFor({ state: 'hidden' });
    await overflow.waitFor({ state: 'hidden' });
    await tabs.getByRole('tab', { selected: true }).and(page.locator(':focus')).waitFor();
  } finally {
    try { await desktop?.close(); }
    finally { await rm(scratch, { recursive: true, force: true }); }
  }
});

async function assertTitlebarCount(button, expected, emptyButton) {
  const count = button.locator('.titlebar-shortcut-count');
  assert.equal(await count.textContent(), String(expected));
  const iconBox = await button.locator('svg').boundingBox();
  const countBox = await count.boundingBox();
  assert.ok(iconBox.x + iconBox.width < countBox.x, 'The count sits to the right of the icon');
  assert.equal(await count.evaluate(el => getComputedStyle(el).fontSize), '12px');
  assert.equal((await button.boundingBox()).height, 28);
  const appearance = el => {
    const { backgroundColor, borderRadius, boxShadow, color, height } = getComputedStyle(el);
    return { backgroundColor, borderRadius, boxShadow, color, height };
  };
  const page = button.page();
  const initialTheme = await page.locator('html').getAttribute('data-theme');
  const white = 'rgb(255, 255, 255)';
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    const idle = await button.evaluate(appearance);
    if (theme === 'light') assert.equal(idle.backgroundColor, white);
    else {
      assert.notEqual(idle.backgroundColor, white, 'Dark mode does not use a white badge');
      const titlebar = await page.locator('.window-titlebar').evaluate(appearance);
      assert.notEqual(idle.backgroundColor, titlebar.backgroundColor, 'The badge stands out from the dark title bar');
    }
    await button.hover();
    const hovered = await button.evaluate(appearance);
    assert.equal(hovered.backgroundColor, idle.backgroundColor, `The ${theme} badge keeps its background on hover`);
    assert.notEqual(hovered.boxShadow, idle.boxShadow, `Hover adds an inset border in ${theme} mode`);
    if (emptyButton) {
      await emptyButton.hover();
      assert.deepEqual(await emptyButton.evaluate(appearance), hovered, `Hover uses the same style with or without a count in ${theme} mode`);
    }
    await page.mouse.move(0, 0);
  }
  await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, initialTheme);
}

test('The Inbox sidebar stays shared across tabs while cases are added, opened, snoozed and finished', { timeout: 30_000 }, async () => {
  const scratch = await realpath(await mkdtemp(path.join(tmpdir(), 'workspace-inbox-')));
  const root = path.join(scratch, 'workspace');
  const profile = path.join(scratch, 'profile');
  const env = { ...process.env, WORKSPACE_HC_BIN: path.join(scratch, 'missing-hc') };
  let desktop;
  try {
    await createFixture(root);
    desktop = await launchDesktop(profile, env);
    await desktop.evaluate(({ dialog, shell }, root) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
      shell.openExternal = async href => { globalThis.inboxOpened = href; };
    }, root);
    const page = await desktop.firstWindow();
    page.setDefaultTimeout(5000);
    await openWorkspaceFromMenu(desktop);
    const shortcut = page.getByRole('button', { name: 'Pin Inbox', exact: true });
    const bell = page.getByRole('button', { name: 'Agent alerts', exact: true });
    await shortcut.locator('svg.lucide-inbox').waitFor();
    assert.equal(await shortcut.textContent(), '');
    const background = el => getComputedStyle(el).backgroundColor;
    const hovered = [];
    for (const button of [shortcut, bell]) {
      const idle = await button.evaluate(background);
      await button.hover();
      hovered.push(await button.evaluate(background));
      assert.notEqual(hovered.at(-1), idle, 'The title-bar shortcut highlights on hover');
    }
    assert.equal(hovered[0], hovered[1], 'Inbox and bell share the same highlight');
    await page.getByRole('button', { name: /^First task/ }).click();
    const manualTitle = 'Confirm next week’s rollout checklist';
    await page.getByText('You’re all caught up', { exact: true }).waitFor({ state: 'attached' });
    await page.evaluate(({ root, title }) => window.workspace.addInboxItem(root, { title }), { root, title: manualTitle });
    await shortcut.locator('[data-inbox-documents]').waitFor();
    await assertTitlebarCount(shortcut, 1, bell);
    await shortcut.click();
    const inbox = page.getByRole('region', { name: 'Inbox', exact: true });
    const add = inbox.getByRole('button', { name: 'Add', exact: true });
    const form = page.getByRole('dialog', { name: 'Add case' });
    const openForm = async () => { await add.click(); await form.waitFor(); };
    const addCase = async (title, url) => {
      await openForm();
      const heading = form.getByRole('textbox', { name: 'Title', exact: true });
      const link = form.getByRole('textbox', { name: 'Link (optional)', exact: true });
      await page.waitForFunction(() => document.activeElement?.getAttribute('name') === 'title');
      assert.ok((await heading.boundingBox()).y < (await link.boundingBox()).y, 'Title is above the optional link');
      assert.ok((await form.boundingBox()).y >= (await add.boundingBox()).y, 'The form drops below the Add control');
      await heading.fill(title);
      if (url) await link.fill(url);
      await form.getByRole('button', { name: 'Save', exact: true }).click();
      await form.waitFor({ state: 'hidden' });
      await inbox.getByRole('heading', { name: title }).waitFor();
    };
    await openForm();
    await page.keyboard.press('Escape');
    await form.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.activeElement?.textContent.trim() === 'Add');
    const pr = 'https://github.com/example/workspace/pull/42';
    const slack = 'https://example.slack.com/archives/CHANNEL/p123';
    await addCase('Review the onboarding changes', pr);
    const dashboard = page.getByRole('tab', { name: 'The Workspace', exact: true });
    await dashboard.click();
    await inbox.getByRole('heading', { name: 'Review the onboarding changes' }).waitFor();
    assert.equal(await page.getByRole('region', { name: 'Inbox', exact: true }).count(), 1);
    assert.equal(await page.getByRole('tab', { name: 'Inbox', exact: true }).count(), 0);
    assert.equal(await inbox.getByRole('heading', { name: 'Inbox', exact: true }).count(), 0);
    await addCase('Reply to the rollout question', slack);
    assert.equal(await shortcut.locator('.titlebar-shortcut-count').count(), 0, 'Cases added while the Inbox is visible do not count');
    const list = inbox.getByRole('list', { name: 'Cases' });
    const prRow = list.getByRole('listitem').filter({ hasText: 'Review the onboarding changes' });
    const slackRow = list.getByRole('listitem').filter({ hasText: 'Reply to the rollout question' });
    const manualRow = list.getByRole('listitem').filter({ hasText: manualTitle });
    assert.equal(await list.getByRole('listitem').count(), 3);
    assert.equal(await manualRow.getByRole('link').count(), 0);
    const editManual = manualRow.getByRole('button', { name: 'Edit', exact: true });
    const manualFooter = manualRow.getByRole('group');
    const opacity = locator => locator.evaluate(el => getComputedStyle(el).opacity);
    await page.mouse.move(0, 0);
    assert.equal(await opacity(manualFooter), '1');
    await manualRow.getByRole('heading').hover();
    await editManual.click();
    const editor = page.getByRole('dialog', { name: 'Edit case' });
    const editorTitle = editor.getByRole('textbox', { name: 'Title' });
    const editorLink = editor.getByRole('textbox', { name: 'Link (optional)' });
    assert.equal(await editorTitle.inputValue(), 'Confirm next week’s rollout checklist');
    await editorLink.fill('https://example.org/checklist');
    await editor.getByRole('button', { name: 'Save', exact: true }).click();
    await manualRow.getByRole('link', { name: 'example.org' }).waitFor();
    await editor.waitFor({ state: 'hidden' });
    await manualRow.hover();
    await editManual.click();
    assert.equal(await editorLink.inputValue(), 'https://example.org/checklist');
    await editorLink.fill('');
    await editor.getByRole('button', { name: 'Save', exact: true }).click();
    await editor.waitFor({ state: 'hidden' });
    await manualRow.getByRole('link').waitFor({ state: 'detached' });
    const moveManual = manualRow.getByRole('button', { name: 'Move to end' });
    await manualRow.hover();
    await moveManual.click();
    await list.getByRole('listitem').last().getByRole('heading', { name: 'Confirm next week’s rollout checklist' }).waitFor();
    await moveManual.waitFor();
    assert.equal(await list.getByRole('listitem').count(), 3);
    assert.equal(await prRow.locator('[data-slot="card"]').evaluate(el => getComputedStyle(el).borderTopWidth), '1px');
    assert.equal(await list.getByText('Saved for follow-up').count(), 0);
    const footer = prRow.getByRole('group', { name: 'Actions for Review the onboarding changes' });
    const title = await prRow.getByRole('heading').boundingBox();
    assert.ok((await footer.boundingBox()).y > title.y + title.height, 'Actions sit below the title');
    assert.equal(await footer.evaluate(el => getComputedStyle(el).borderTopWidth), '0px');
    assert.equal(await footer.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
    if (process.env.WORKSPACE_TEST_INBOX_SCREENSHOT) {
      const screenshot = process.env.WORKSPACE_TEST_INBOX_SCREENSHOT;
      await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
      await page.screenshot({ path: `${screenshot}-light.png` });
      await openForm();
      await page.screenshot({ path: `${screenshot}-form.png` });
      await page.keyboard.press('Escape');
      await form.waitFor({ state: 'hidden' });
      await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
      await page.screenshot({ path: `${screenshot}-dark.png` });
      await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    }
    assert.ok((await footer.boundingBox()).width >= (await prRow.boundingBox()).width - 2, 'The footer spans the narrow card');
    assert.ok(await prRow.evaluate(el => [...el.querySelectorAll('button')].every(button => button.getBoundingClientRect().right <= el.getBoundingClientRect().right)), 'Actions stay inside the sidebar');
    await prRow.hover();
    await prRow.getByRole('link', { name: 'github.com' }).click();
    assert.equal(await desktop.evaluate(() => globalThis.inboxOpened), pr);
    assert.equal(await prRow.count(), 1, 'Opening the source is not completion');
    await slackRow.hover();
    await slackRow.getByRole('button', { name: /^Snooze:/ }).click();
    const snoozeMenu = page.getByRole('dialog', { name: 'Snooze until' });
    await snoozeMenu.waitFor();
    assert.deepEqual(await snoozeMenu.getByRole('button').allTextContents(), [
      'In 30 mins', 'In 1 hour', 'In 3 hours', 'Tomorrow at 07:00', 'Monday at 07:00', 'Custom…',
    ]);
    await snoozeMenu.getByRole('button', { name: 'In 1 hour' }).click();
    await manualRow.hover();
    await manualRow.getByRole('button', { name: /^Snooze:/ }).click();
    await snoozeMenu.getByRole('button', { name: 'Custom…' }).click();
    await snoozeMenu.getByRole('button', { name: 'Back' }).click();
    await snoozeMenu.getByRole('button', { name: 'Custom…' }).click();
    const date = snoozeMenu.getByLabel('Date', { exact: true });
    const time = snoozeMenu.getByLabel('Time', { exact: true });
    await time.fill('16:35');
    const expectedWake = await date.inputValue();
    await snoozeMenu.getByRole('button', { name: 'Snooze', exact: true }).click();
    await manualRow.waitFor({ state: 'hidden' });
    await inbox.getByRole('radio', { name: /^Snoozed/ }).click();
    await manualRow.getByText(`Returns ${expectedWake} 16:35:00`).waitFor();
    await manualRow.hover();
    await manualRow.getByRole('button', { name: 'Wake now' }).click();
    await inbox.getByRole('radio', { name: /^Needs attention/ }).click();
    await slackRow.waitFor({ state: 'hidden' });
    await prRow.hover();
    await prRow.getByRole('button', { name: 'Done', exact: true }).click();
    await inbox.getByRole('button', { name: 'Undo', exact: true }).click();
    await prRow.waitFor();
    await page.getByRole('tab', { name: /^First task/ }).click();
    await prRow.waitFor();
    await slackRow.waitFor({ state: 'hidden' });
    await prRow.hover();
    await prRow.getByRole('button', { name: 'Done', exact: true }).click();
    await prRow.waitFor({ state: 'hidden' });
    await dashboard.click();
    await inbox.getByRole('radiogroup', { name: 'Inbox status' }).getByRole('radio', { name: /^Done/ }).click();
    await prRow.waitFor();
    await desktop.close();
    desktop = await launchDesktop(profile, env);
    const reopened = await desktop.firstWindow();
    await reopened.getByRole('heading', { name: 'Review the onboarding changes' }).waitFor();
    await reopened.getByRole('region', { name: 'Inbox', exact: true }).getByRole('radio', { name: /^Snoozed/ }).click();
    await reopened.getByText(/^Returns /).waitFor();
    await reopened.getByRole('heading', { name: 'Reply to the rollout question' }).hover();
    await reopened.getByRole('button', { name: 'Wake now' }).click();
    await reopened.getByRole('region', { name: 'Inbox', exact: true }).getByRole('radio', { name: /^Needs attention/ }).click();
    await reopened.getByRole('heading', { name: 'Reply to the rollout question' }).waitFor();
    const restoredManual = reopened.getByRole('list', { name: 'Cases' }).getByRole('listitem').last();
    await restoredManual.getByRole('heading', { name: 'Confirm next week’s rollout checklist' }).waitFor();
    await reopened.clock.install({ time: new Date(2030, 0, 2, 10) });
    await restoredManual.hover();
    await restoredManual.getByRole('button', { name: 'Edit', exact: true }).click();
    const deadlineEditor = reopened.getByRole('dialog', { name: 'Edit case' });
    await deadlineEditor.getByLabel('Deadline (optional)').fill('2030-01-02T12:00');
    await deadlineEditor.getByRole('button', { name: 'Save', exact: true }).click();
    await restoredManual.locator('[data-tone="info"]').getByText('2030-01-02 12:00:00').waitFor();
    await reopened.clock.fastForward('01:00:00');
    await restoredManual.locator('[data-tone="warning"]').waitFor();
    await reopened.clock.fastForward('55:00');
    await restoredManual.locator('[data-tone="danger"]').waitFor();
    await reopened.clock.fastForward('05:00');
    await restoredManual.getByText(/Overdue/).waitFor();
  } finally {
    try { await desktop?.close(); }
    finally { await rm(scratch, { recursive: true, force: true }); }
  }
});

test('Jira settings use protected credentials and sync status tags without a restart', { timeout: 25_000, skip: process.platform !== 'darwin' }, async () => {
  const scratch = await mkdtemp(path.join(tmpdir(), 'workspace-jira-smoke-'));
  const root = path.join(scratch, 'workspace');
  const profile = path.join(scratch, 'profile');
  const config = { site: 'https://example.atlassian.net', email: 'demo@example.test' };
  const cloudId = 'f8b70cfe-d4f3-4f6a-9b7d-2e68a389ce30';
  const apiToken = 'fixture-token-must-not-be-written';
  const ciphertext = 'test-ciphertext';
  const protectedFile = path.join(profile, 'jira-credentials.enc');
  let desktop;
  const launch = async () => {
    const next = await launchDesktop(profile, { ...process.env, WORKSPACE_HC_BIN: path.join(scratch, 'missing-hc') });
    await next.evaluate(({ dialog, net, safeStorage }, { root, config, cloudId, apiToken, ciphertext }) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
      globalThis.keychainReady = false;
      globalThis.jiraRequests = 0;
      globalThis.jiraHttpStatus = 200;
      globalThis.tenantRequests = 0;
      safeStorage.isAsyncEncryptionAvailable = async () => globalThis.keychainReady;
      safeStorage.encryptStringAsync = async value => {
        const data = JSON.parse(value);
        if (data.site !== config.site || data.email !== config.email || data.apiToken !== apiToken || data.tokenType !== 'scoped' || 'cloudId' in data) throw new Error('Unexpected credentials');
        return Buffer.from(ciphertext);
      };
      safeStorage.decryptStringAsync = async value => {
        if (value.toString() !== ciphertext) throw new Error('Expected ciphertext');
        return { shouldReEncrypt: false, result: JSON.stringify({ ...config, apiToken }) };
      };
      net.fetch = async (url, options) => {
        if (url === `${config.site}/_edge/tenant_info`) {
          if (options.credentials !== 'omit' || options.headers.authorization) throw new Error('Secrets must not be forwarded to discovery');
          globalThis.tenantRequests++;
          return Response.json({ cloudId });
        }
        const auth = `Basic ${Buffer.from(`${config.email}:${apiToken}`).toString('base64')}`;
        if (url !== `https://api.atlassian.com/ex/jira/${cloudId}/rest/api/3/issue/DEMO-1?fields=status` || options.headers.authorization !== auth) throw new Error('Unexpected Jira request');
        globalThis.jiraRequests++;
        if (globalThis.jiraHttpStatus !== 200) return new Response(null, { status: globalThis.jiraHttpStatus });
        return Response.json({ fields: { status: { name: 'Ready for Review' } } });
      };
    }, { root, config, cloudId, apiToken, ciphertext });
    return next;
  };
  try {
    await createFixture(root);
    const tagsFile = path.join(root, '.the-workspace/fixture-tags.json');
    await writeFile(tagsFile, JSON.stringify(['frontend', 'status:To Do', 'status:In Progress']));
    const cli = path.join(root, '.agents/skills/the-workspace/scripts/task.mjs');
    await writeFile(cli, (await readFile(cli, 'utf8')).replace('https://example.invalid/', 'https://example.atlassian.net/'));
    desktop = await launch();
    const page = await desktop.firstWindow();
    page.setDefaultTimeout(6000);
    const openSettings = () => desktop.evaluate(({ Menu, BrowserWindow }) => {
      const appMenu = Menu.getApplicationMenu().items[0].submenu;
      const item = appMenu.getMenuItemById('open-settings');
      item.click({}, BrowserWindow.getAllWindows()[0], {});
      return { label: item.label, accelerator: item.accelerator };
    });
    await page.getByRole('status').filter({ hasText: 'Backend ready' }).waitFor();
    assert.deepEqual(await openSettings(), { label: 'Settings…', accelerator: 'CmdOrCtrl+,' });
    const form = page.getByRole('dialog', { name: 'Jira Cloud' });
    await form.getByRole('button', { name: 'Cancel' }).click();
    await openWorkspaceFromMenu(desktop);
    const card = page.getByRole('list', { name: 'Workspace tasks' });
    await card.getByText('In Progress', { exact: true }).waitFor();
    const jiraStatus = page.getByRole('button', { name: 'Jira synchronization' });
    await jiraStatus.locator('svg[data-brand="jira"]').waitFor();
    await jiraStatus.getByText('not configured', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Settings', exact: true }).count(), 0);
    await openSettings();
    assert.equal(await form.getByLabel(/Cloud ID/).count(), 0);
    assert.equal(await form.getByLabel('API token type').inputValue(), 'scoped');
    await form.getByLabel('Jira site URL').fill('https://example.atlassian.net.external.test');
    await form.getByLabel('Atlassian account email').fill(config.email);
    await form.getByLabel('API token', { exact: true }).fill(apiToken);
    await form.getByRole('button', { name: 'Save Jira settings' }).click();
    await form.getByRole('alert').filter({ hasText: 'Enter a Jira Cloud URL' }).waitFor();
    await form.getByLabel('Jira site URL').fill(config.site);
    await form.getByLabel('API token', { exact: true }).fill(apiToken);
    await form.getByRole('button', { name: 'Save Jira settings' }).click();
    await form.getByRole('alert').filter({ hasText: 'Keychain protection is unavailable' }).waitFor();
    await assert.rejects(readFile(protectedFile), { code: 'ENOENT' });
    assert.equal(await desktop.evaluate(() => globalThis.jiraRequests), 0);
    await desktop.evaluate(() => { globalThis.keychainReady = true; });
    await form.getByLabel('API token', { exact: true }).fill(apiToken);
    await form.getByRole('button', { name: 'Save Jira settings' }).click();
    await card.getByText('Ready for Review', { exact: true }).waitFor();
    assert.equal(await card.getByText('In Progress', { exact: true }).count(), 0);
    assert.deepEqual(JSON.parse(await readFile(tagsFile, 'utf8')), ['frontend', 'status:Ready for Review']);
    assert.equal(await readFile(protectedFile, 'utf8'), ciphertext);
    assert.equal(await desktop.evaluate(() => globalThis.tenantRequests), 1);
    assert.deepEqual(await page.evaluate(() => window.workspace.getJiraSettings()), { ...config, tokenType: 'scoped' });
    await jiraStatus.locator('[aria-live]:empty').waitFor({ state: 'attached' });
    assert.equal(await jiraStatus.innerText(), '');
    await jiraStatus.click();
    const jiraDetails = page.getByRole('dialog', { name: 'Jira sync details' });
    await jiraDetails.getByText('1 / 1', { exact: true }).waitFor();
    const localTimestamp = String.raw`\d{4}-\d{2}-\d{2} [0-2]\d:[0-5]\d:[0-5]\d`;
    await jiraDetails.getByText(new RegExp(`^Next check: ${localTimestamp}$`)).waitFor();
    const times = jiraDetails.locator('dd').filter({ hasText: new RegExp(`^${localTimestamp}$`) });
    assert.equal(await times.count(), 2, 'Both Jira check timestamps use a 24-hour ISO-style format');
    const refreshed = jiraDetails.getByRole('button', { name: 'Refresh now' });
    await desktop.evaluate(() => { globalThis.jiraHttpStatus = 403; });
    await refreshed.click();
    await jiraStatus.getByText('needs attention', { exact: true }).waitFor();
    await jiraDetails.getByText('DEMO-1: Jira returned HTTP 403.').waitFor();
    await desktop.evaluate(() => { globalThis.jiraHttpStatus = 200; });
    await refreshed.click();
    await jiraStatus.locator('[aria-live]:empty').waitFor({ state: 'attached' });
    assert.equal(await jiraStatus.innerText(), '');
    assert.equal(await desktop.evaluate(() => globalThis.jiraRequests), 3);
    await page.keyboard.press('Escape');
    await openSettings();
    await form.getByRole('button', { name: 'Disconnect Jira' }).click();
    await form.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => window.workspace.getJiraSettings()), null);
    await assert.rejects(readFile(protectedFile), { code: 'ENOENT' });
    await jiraStatus.getByText('not configured', { exact: true }).waitFor();

    // On macOS the application menu remains available with no open windows.
    // Playwright can lose the page before Electron clears the window in its closed handler.
    await Promise.all([page.waitForEvent('close', { timeout: 6000 }),
      desktop.evaluate(({ BrowserWindow }) => new Promise(resolve => {
        const main = BrowserWindow.getAllWindows()[0];
        main.once('closed', () => resolve(true));
        main.close();
      }))]);
    const [reopened] = await Promise.all([desktop.waitForEvent('window', { timeout: 6000 }), openSettings()]);
    await reopened.getByRole('dialog', { name: 'Jira Cloud' }).waitFor({ timeout: 6000 });
  } finally {
    await desktop?.close();
    await rm(scratch, { recursive: true, force: true });
  }
});

test('Jira status popover keeps focus and yields the native Browser surface', { timeout: 30_000 }, async () => {
  const scratch = await mkdtemp(path.join(tmpdir(), 'workspace-jira-popover-'));
  const root = path.join(scratch, 'workspace');
  const captures = process.env.WORKSPACE_TEST_JIRA_SCREENSHOTS;
  const measurements = {};
  let desktop;
  let requests = 0;
  const site = createHttpServer((request, response) => {
    if (request.url !== '/') { response.writeHead(404).end(); return; }
    requests++;
    response.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>Jira visual fixture</title><p>Browser fixture</p>');
  });
  try {
    await createFixture(root);
    await new Promise((resolve, reject) => site.listen(0, '127.0.0.1', resolve).once('error', reject));
    const origin = `http://127.0.0.1:${site.address().port}/`;
    desktop = await launchDesktop(path.join(scratch, 'profile'), { ...process.env, WORKSPACE_HC_BIN: path.join(scratch, 'missing-hc') });
    await desktop.evaluate(({ dialog }, root) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
    }, root);
    const page = await desktop.firstWindow();
    page.setDefaultTimeout(6000);
    const window = await desktop.browserWindow(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openWorkspaceFromMenu(desktop);
    await applicationMenuItem(desktop, 'show-performance', { click: true, checked: true });
    await applicationMenuItem(desktop, 'show-performance', { checked: false });
    await page.getByRole('button', { name: /^First task/ }).click();
    const zones = page.getByRole('region', { name: 'Zone', exact: true });
    await zones.first().getByRole('button', { name: 'Split side by side' }).click();
    const right = zones.nth(1);
    await right.getByRole('button', { name: 'Browser', exact: true }).click();
    const address = right.getByRole('combobox', { name: 'Browser address' });
    await address.fill(origin);
    await address.press('Enter');
    await right.getByRole('tab', { name: 'Jira visual fixture' }).waitFor();
    const nativeBrowser = await window.evaluateHandle((window, origin) => window.contentView.children.find(view => view.webContents?.getURL() === origin), origin);
    const nativeVisibility = (visible) => nativeBrowser.evaluate(async (view, visible) => {
      const deadline = Date.now() + 3000;
      while (view.getVisible() !== visible && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
      return view.getVisible();
    }, visible);
    const trigger = page.getByRole('button', { name: 'Jira synchronization' });
    const content = page.getByRole('dialog', { name: 'Jira sync details' });
    await trigger.getByText('not configured').waitFor();
    if (captures) await mkdir(captures, { recursive: true });
    for (const [size, width] of [['narrow', 664], ['wide', 1324]]) {
      await window.evaluate((window, width) => window.setContentSize(width, 650), width);
      await page.waitForFunction(width => innerWidth === width, width);
      for (const theme of ['light', 'dark']) {
        await applicationMenuItem(desktop, `theme-${theme}`, { click: true });
        await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
        // Remove the ephemeral fixture port from the renderer pixels, without navigating the Browser.
        if (captures) await address.evaluate((field) => { field.value = 'http://127.0.0.1/'; });
        assert.equal(await nativeVisibility(true), true);
        await page.mouse.move(100, 100);
        await page.evaluate(() => document.activeElement?.blur());
        const name = `${size}-${theme}`;
        const shot = (state) => page.screenshot({ path: path.join(captures, `${name}-${state}.png`), animations: 'disabled', scale: 'css' });
        if (captures) await shot('closed');
        const bounds = await nativeBrowser.evaluate(view => view.getBounds());
        await trigger.press('Enter');
        await content.waitFor();
        assert.equal(await content.evaluate(node => node.contains(document.activeElement)), true);
        assert.equal(await content.getByRole('button', { name: 'Refresh now' }).isDisabled(), true);
        assert.equal(await nativeVisibility(false), false);
        const panel = await content.boundingBox();
        const anchor = await trigger.boundingBox();
        assert.ok(Math.abs(anchor.y - panel.y - panel.height - 5) <= 0.5, 'The panel opens 5px above its trigger');
        const expectedX = Math.min(anchor.x, width - panel.width);
        assert.ok(Math.abs(panel.x - expectedX) <= 0.5, 'The panel aligns with its trigger or shifts to fit the window');
        if (captures) {
          measurements[name] = { zone: await right.boundingBox(), panel, anchor, dpr: await page.evaluate(() => devicePixelRatio), css: await content.evaluate(node => {
            const { padding, gap, boxShadow, borderRadius, backgroundColor, color } = getComputedStyle(node);
            return { padding, gap, boxShadow, borderRadius, backgroundColor, color };
          }) };
          await shot('open');
        }
        await page.keyboard.press('Escape');
        await content.waitFor({ state: 'hidden' });
        await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Jira synchronization');
        assert.equal(await nativeVisibility(true), true);
        assert.deepEqual(await nativeBrowser.evaluate(view => view.getBounds()), bounds);
        await trigger.click();
        await content.waitFor();
        assert.equal(await nativeVisibility(false), false);
        await address.click();
        await content.waitFor({ state: 'hidden' });
        assert.equal(await address.evaluate(node => node === document.activeElement), true);
        assert.equal(await nativeVisibility(true), true);
        assert.deepEqual(await nativeBrowser.evaluate(view => view.getBounds()), bounds);
        assert.equal(requests, 1, 'Opening and closing the popover does not reload the Browser page');
      }
    }
    if (captures) await writeFile(path.join(captures, 'measurements.json'), JSON.stringify(measurements, null, 2) + '\n');
  } finally {
    await desktop?.close();
    if (site.listening) await new Promise(resolve => site.close(resolve));
    await rm(scratch, { recursive: true, force: true });
  }
});

async function withWorkspaceLinkFixture(run, { general = false, upgrade = false, legacyRestart = false, nestedTask = false } = {}) {
  const scratch = await realpath(await mkdtemp('/tmp/ws-terminal-link-'));
  const root = path.join(scratch, 'workspace');
  const profile = path.join(scratch, 'profile');
  const wrapper = path.join(scratch, 'pi-fixture');
  const fixture = path.join(scratch, 'fixture.ts');
  const env = { ...process.env, HC_SESSION: path.basename(scratch), XDG_RUNTIME_DIR: path.join(scratch, 'run') };
  for (const key of Object.keys(env)) {
    if (key.startsWith('WORKSPACE_DELEGATION_') || ['HC_SOCKET', 'HC_TERMINAL_ID', 'HC_TERMINAL_SOCKET'].includes(key)) delete env[key];
  }
  for (const key of ['CONFIG', 'DATA', 'STATE', 'CACHE']) env[`XDG_${key}_HOME`] = path.join(scratch, key.toLowerCase());
  const get = (...args) => exec(hcBinary, args, { env, timeout: 8000 }).then(({ stdout }) => JSON.parse(stdout));
  const launch = () => launchDesktop(profile, { ...env, WORKSPACE_HC_BIN: hcBinary, WORKSPACE_PI_BIN: wrapper });
  const quote = value => `'${value.replaceAll("'", "'\\''")}'`;
  let desktop;
  let started = false;
  try {
    await mkdir(env.XDG_RUNTIME_DIR, { mode: 0o700 });
    await createFixture(root, { nestedTask });
    if (nestedTask) await mkdir(path.join(root, 'tasks/first/tasks/first-child'), { recursive: true });
    await writeFile(fixture, `
      import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
      export default function(pi) {
        const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
        let turn = 0;
        pi.on('agent_settled', (_event, ctx) => ctx.ui.setStatus('terminal-link-test', 'Fixture turn ' + (++turn)));
        pi.registerProvider('fixture', {
          baseUrl: 'http://127.0.0.1', apiKey: 'fixture', api: 'fixture-terminal-link',
          models: [{ id: 'terminal-link-test', name: 'Terminal Link Test', reasoning: false, input: ['text'], cost, contextWindow: 32000, maxTokens: 2048 }],
          streamSimple(model, { messages }) {
            const stream = createAssistantMessageEventStream();
            const user = messages.findLast(({ role }) => role === 'user')?.content;
            const prompt = typeof user === 'string' ? user : user?.map(block => block.text ?? '').join('') ?? '';
            const unsafe = prompt.match(/raw (workspace:\\/\\/terminal\\/[a-f0-9]+\\/t[a-z0-9]+)/)?.[1];
            const [, kind, target] = /^link (task|terminal|pi) (.+)$/.exec(prompt.trim()) ?? [];
            const start = /^start( here)? (\\S+) ([\\s\\S]+)$/.exec(prompt.trim());
            const latest = messages.at(-1);
            const label = prompt.match(/case (\\w+)/)?.[1];
            const assignment = 'Task assignment:\\n\\n';
            const text = prompt === 'Restart test prompt' ? 'Saved restart test answer' : unsafe ? '[Inspect ' + label + '](' + unsafe + ')' : latest.role === 'toolResult'
              ? latest.content[0].text : prompt.startsWith(assignment) ? 'Received: ' + prompt.slice(assignment.length) : undefined;
            const block = text === undefined ? { type: 'toolCall', id: 'link-fixture-' + turn,
              name: start ? 'workspace_start_task' : 'workspace_link', arguments: start ? { taskId: start[2], prompt: start[3], ...(start[1] && { placement: 'source-tab' }) } : { kind, target } }
              : { type: 'text', text };
            const stopReason = text === undefined ? 'toolUse' : 'stop';
            const message = { role: 'assistant', content: [block], stopReason, timestamp: Date.now(), api: model.api, provider: model.provider, model: model.id,
              usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { ...cost, total: 0 } } };
            stream.push({ type: 'start', partial: { ...message, content: [] } });
            if (text === undefined) {
              stream.push({ type: 'toolcall_start', contentIndex: 0, partial: message });
              stream.push({ type: 'toolcall_end', contentIndex: 0, toolCall: block, partial: message });
            } else {
              stream.push({ type: 'text_start', contentIndex: 0, partial: { ...message, content: [{ type: 'text', text: '' }] } });
              stream.push({ type: 'text_delta', contentIndex: 0, delta: text, partial: message });
              stream.push({ type: 'text_end', contentIndex: 0, text, partial: message });
            }
            stream.push({ type: 'done', reason: stopReason, message });
            stream.end(message);
            return stream;
          },
        });
      }
    `);
    const piHome = await offlinePiHome(scratch);
    const updateMarker = path.join(scratch, 'pi-updated');
    const updatedVersion = path.join(scratch, 'pi-launched-version');
    const updatedPi = process.env.WORKSPACE_TEST_UPDATED_PI_BIN || piBinary;
    await writeFile(wrapper, `#!/bin/sh\nexport PI_CODING_AGENT_DIR=${quote(piHome)}\nselected=${quote(piBinary)}\n${upgrade ? `if [ -f ${quote(updateMarker)} ]; then selected=${quote(updatedPi)}; "$selected" --version > ${quote(updatedVersion)}; fi\n` : ''}exec "$selected" --offline --no-approve --model fixture/terminal-link-test --no-extensions --no-skills --no-themes --no-prompt-templates -e ${quote(fixture)} "$@"\n`, { mode: 0o700 });
    const core = await get('server', 'start', '--json');
    started = true;
    assert.equal(core.live, 0, 'Only use an isolated test core');
    desktop = await launch();
    await desktop.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, root);
    const page = await desktop.firstWindow();
    page.setDefaultTimeout(6000);
    const extension = path.join(profile, 'pi-extensions', 'workspace-response-preview.ts');
    const restartSource = legacyRestart ? await readFile(extension, 'utf8') : undefined;
    if (restartSource) {
      // The fixture uses a real Pi with the previous Workspace wire protocol.
      assert.match(restartSource, /request\?\.command === 'prepare-restart'/);
      await writeFile(extension, restartSource.replaceAll("'prepare-restart'", "'fixture-prepare-restart'")
        .replaceAll("request?.command === 'restart'", "request?.command === 'fixture-restart'")
        .replaceAll("request.command === 'restart'", "request.command === 'fixture-restart'"));
    }
    await openWorkspaceFromMenu(desktop);
    if (general) {
      await page.getByRole('button', { name: 'New general tab' }).click();
      await page.getByRole('textbox', { name: 'Tab name' }).fill('Hub');
      await page.getByRole('button', { name: 'Create tab', exact: true }).click();
    } else await page.getByRole('button', { name: /^First task/ }).click();
    const pi = page.getByRole('tabpanel', { name: general ? 'Pi' : 'first', exact: true });
    await pi.locator('.xterm-rows').getByText(/terminal-link-test/).last().waitFor();
    let turn = 0;
    const ask = async (text) => {
      await pi.locator('[data-terminal-input]').focus();
      await page.keyboard.insertText(text);
      await page.keyboard.press('Enter');
      await pi.locator('.xterm-rows').getByText(`Fixture turn ${++turn}`, { exact: true }).waitFor();
    };
    async function clickLink(label) {
      await page.mouse.move(0, 0);
      await clickTerminalLink(page, pi, label);
    }
    async function restart() {
      await desktop.close();
      desktop = await launch();
      return desktop.firstWindow();
    }
    await run({ root, env, core, desktop, page, pi, get, ask, clickLink, restart, piHome,
      launchedVersion: async () => (await readFile(updatedVersion, 'utf8')).trim(),
      switchInstalledPi: async () => {
        if (restartSource) await writeFile(extension, restartSource);
        await writeFile(updateMarker, 'updated');
        return (await exec(updatedPi, ['--version'], { env, timeout: 8000 })).stdout.trim();
      } });
  } finally {
    await desktop?.close();
    try { if (started) await get('server', 'stop', '--json'); }
    finally { await rm(scratch, { recursive: true, force: true }); }
  }
}

for (const { general, legacyRestart } of [{ general: false, legacyRestart: false }, { general: true, legacyRestart: false }, { general: false, legacyRestart: true }]) {
  test(`Restart Pi from the ${general ? 'General' : 'task'} module menu replaces the process and keeps the saved conversation${legacyRestart ? ' with the legacy integration' : ''}`,
    { timeout: 45_000, skip: !hcBinary || !piBinary }, () => withWorkspaceLinkFixture(async ({ desktop, page, pi, get, ask, piHome, launchedVersion, switchInstalledPi }) => {
      const module = page.getByRole('tab', { name: general ? 'Pi' : 'first', exact: true });
      const moduleId = await module.getAttribute('id');
      const live = async () => (await get('ls', '--json')).terminals.filter(term => term.state === 'live');
      const [old] = await live();
      const original = await get('get', old.address, '--json');
      const answer = pi.locator('.xterm-rows').getByText('Saved restart test answer', { exact: true });
      await ask('Restart test prompt');
      await answer.waitFor();
      const sessionRoot = path.join(piHome, 'sessions');
      const sessionFiles = async () => (await readdir(sessionRoot, { recursive: true })).filter(file => file.endsWith('.jsonl'));
      const files = await sessionFiles();
      assert.equal(files.length, 1);
      const sessionFile = path.join(sessionRoot, files[0]);
      const header = JSON.parse((await readFile(sessionFile, 'utf8')).split('\n')[0]);
      assert.ok(header.id);
      await desktop.evaluate(({ Menu, dialog }) => {
        globalThis.restartChoice = 0;
        globalThis.restartNotice = null;
        Menu.prototype.popup = function ({ window, callback }) {
          this.items.find(({ label }) => label === 'Restart Pi…')?.click({}, window, {});
          callback();
        };
        dialog.showMessageBox = async (_window, options) => {
          globalThis.restartNotice = options;
          return { response: options.buttons?.length === 2 ? globalThis.restartChoice : 0 };
        };
      });
      const waitForNotice = () => desktop.evaluate(async () => {
        const deadline = Date.now() + 5000;
        while (!globalThis.restartNotice) {
          if (Date.now() >= deadline) throw new Error('Restart did not show a dialog');
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        return globalThis.restartNotice;
      });
      if (!legacyRestart) {
        await pi.locator('[data-terminal-input]').focus();
        await page.keyboard.insertText('An unsent fixture draft');
        await pi.locator('.xterm-rows').getByText('An unsent fixture draft', { exact: true }).waitFor();
        await module.click({ button: 'right' });
        const refusal = await waitForNotice();
        assert.equal(refusal.message, 'Could not restart Pi');
        assert.match(refusal.detail, /unsent draft/);
        assert.equal((await live())[0].address, old.address);
        await pi.locator('[data-terminal-input]').focus();
        await page.keyboard.press('Control+u');
      }
      // This command used to veto the restart because automatic sleep is
      // conservative about any input since the last completed assistant turn.
      await pi.locator('[data-terminal-input]').focus();
      await page.keyboard.insertText('/session');
      await page.keyboard.press('Enter');
      await pi.locator('.xterm-rows').getByText(/Session ID:|Session Info/).first().waitFor();
      await desktop.evaluate(() => { globalThis.restartNotice = null; });
      await module.click({ button: 'right' });
      const notice = await waitForNotice();
      assert.equal(notice.message, legacyRestart ? 'Restart Pi using its saved conversation?' : 'Restart Pi?', notice.detail);
      if (legacyRestart) assert.match(notice.detail, /unsent draft will be lost/);
      assert.equal((await live())[0].address, old.address, 'Cancel leaves the original Pi running');
      const updatedVersion = await switchInstalledPi();
      await desktop.evaluate(() => { globalThis.restartChoice = 1; globalThis.restartNotice = null; });
      const before = await pi.locator('.xterm-rows').elementHandle();
      await module.click({ button: 'right' });
      try {
        await page.waitForFunction(rows => !rows.isConnected, before);
        await answer.waitFor();
        assert.equal(await launchedVersion(), updatedVersion);
      } catch (error) {
        const notice = await desktop.evaluate(() => globalThis.restartNotice);
        throw new Error(notice?.message === 'Could not restart Pi' ? notice.detail : 'The restarted Pi did not restore its terminal', { cause: error });
      }
      assert.equal(await module.getAttribute('id'), moduleId);
      const [fresh, ...others] = await live();
      const replacement = await get('get', fresh.address, '--json');
      assert.deepEqual(others, []);
      assert.notEqual(replacement.pid, original.pid);
      assert.notEqual(fresh.address, old.address);
      assert.equal(replacement.labels['workspace-app-terminal-key'], original.labels['workspace-app-terminal-key']);
      assert.deepEqual(await sessionFiles(), files);
      assert.equal(JSON.parse((await readFile(sessionFile, 'utf8')).split('\n')[0]).id, header.id);
    }, { general, upgrade: true, legacyRestart }));
}

test('Pi links open a read-only Herdr child preview without starting, resizing or ending a terminal', { timeout: 45_000, skip: !hcBinary || !piBinary },
  () => withWorkspaceLinkFixture(async ({ page, get, env, core, ask, clickLink }) => {
    const [{ address: parent }] = (await get('ls', '--json')).terminals;
    const create = async (parent) => {
      const args = ['run', '--bg', '--no-notify', 'sh', '-c', 'echo "watch ready"; while IFS= read -r line; do echo "watch updated"; done'];
      const { stdout } = await exec(hcBinary, args, { env: { ...env, HC_TERMINAL_ID: parent ?? '' }, timeout: 8000 });
      return JSON.parse(stdout).address;
    };
    const child = await create(parent);
    const other = await create();
    const before = await get('get', child, '--json');
    assert.equal(before.parent, parent);
    await ask(`link terminal ${child}`);
    await clickLink(`Open terminal ${child}`);
    const tab = (id) => page.getByRole('tab', { name: `Terminal ${id}`, exact: true });
    const zone = (id) => page.getByRole('region', { name: 'Zone', exact: true }).filter({ has: tab(id) });
    const preview = (id) => page.getByRole('tabpanel', { name: `Terminal ${id}`, exact: true });
    const close = (id) => zone(id).getByRole('button', { name: `Close Terminal ${id}`, exact: true }).click();
    const observer = preview(child);
    await observer.getByText('Read-only', { exact: true }).waitFor();
    await observer.locator('.xterm-rows').getByText('watch ready', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => Object.entries(localStorage)
      .some(([key, value]) => key.startsWith('workspace-task-layout:') && value.includes('workspace://terminal/'))), false);
    await ask(`case again raw workspace://terminal/${core.core.id}/${child}`);
    await clickLink('Inspect again');
    assert.equal(await tab(child).count(), 1);
    assert.equal(await zone(child).getByRole('button', { name: 'End session' }).count(), 0);
    await observer.locator('.xterm-helper-textarea').focus();
    await page.keyboard.press('Control+c');
    await get('keys', child, 'enter', '--json');
    await observer.locator('.xterm-rows').getByText('watch updated', { exact: true }).waitFor();
    const after = await get('get', child, '--json');
    assert.deepEqual([after.pid, after.cols, after.rows, after.state], [before.pid, before.cols, before.rows, 'live']);
    assert.equal((await get('ls', '--json')).terminals.length, 3, 'Opening a preview must never start another terminal');
    await close(child);
    assert.equal((await get('get', child, '--json')).state, 'live');
    await ask(`case unrelated raw workspace://terminal/${core.core.id}/${other}`);
    await clickLink('Inspect unrelated');
    await preview(other).getByRole('status').filter({ hasText: 'was not started by the source Pi session' }).waitFor();
    await close(other);
    const staleCore = (core.core.id.startsWith('0') ? '1' : '0') + core.core.id.slice(1);
    await ask(`case previous raw workspace://terminal/${staleCore}/${child}`);
    await clickLink('Inspect previous');
    await preview(child).getByRole('status').filter({ hasText: 'different or previous Herdr Core' }).waitFor();
  }));

test('workspace_link opens tasks and selects or reattaches the exact live Pi in another task', { timeout: 45_000, skip: !hcBinary || !piBinary },
  () => withWorkspaceLinkFixture(async ({ root, page, desktop, core, get, ask, clickLink }) => {
    const screens = page.getByRole('tablist', { name: 'Workspace screens' });
    const first = screens.getByRole('tab', { name: /^First task/ });
    const second = screens.getByRole('tab', { name: /^Second task/ });
    await ask('link task second');
    assert.equal(await first.getAttribute('aria-selected'), 'true');
    await clickLink('Open task second');
    await screens.getByRole('tab', { name: /^Second task/, selected: true }).waitFor();
    const targetTab = page.getByRole('tab', { name: 'second', exact: true });
    const targetView = page.getByRole('tabpanel', { name: 'second', exact: true });
    await targetView.locator('.xterm-rows').getByText(/terminal-link-test/).last().waitFor();
    const { address } = (await get('ls', '--json')).terminals.find(({ cwd }) => cwd === path.join(root, 'tasks/second'));
    const { pid, turn } = await get('get', address, '--json');
    const href = `workspace://pi/live/${core.core.id}/${address}`;
    await copyPiReference(desktop, targetTab, href);
    await selectDetachMenuItem(desktop, targetTab);
    await first.click();
    await ask(`link pi ${href}`);
    assert.equal(await second.getAttribute('aria-selected'), 'false');
    await clickLink('[ Open in Workspace ]');
    const link = page.getByRole('link', { name: `Open Pi ${address}`, exact: true });
    assert.equal(await link.getAttribute('href'), href);
    await link.click();
    await targetView.locator('.xterm-rows').getByText(/terminal-link-test/).last().waitFor();
    const moduleId = await targetTab.getAttribute('id');
    await first.click();
    await link.click();
    await targetView.waitFor();
    assert.equal(await targetTab.getAttribute('id'), moduleId);
    assert.deepEqual(await get('get', address, '--json').then(({ pid, turn }) => ({ pid, turn })), { pid, turn });
    assert.equal((await get('ls', '--json')).terminals.length, 2);
    await get('kill', address, '--json');
    await first.click();
    await link.click();
    await page.getByRole('alert').filter({ hasText: 'This Pi session is no longer live' }).waitFor();
    assert.equal(await first.getAttribute('aria-selected'), 'true');
    assert.equal((await get('ls', '--json')).terminals.filter(({ state }) => state === 'live').length, 1);
  }));

test('a general Pi starts independent task Pi sessions in the background with their first prompts', { timeout: 45_000, skip: !hcBinary || !piBinary },
  () => withWorkspaceLinkFixture(async ({ root, page, pi, get, ask, restart }) => {
    const second = view => view.getByRole('tablist', { name: 'Workspace screens' }).getByRole('tab', { name: /^Second task/ });
    const live = async () => (await get('ls', '--json')).terminals.filter(term => term.state === 'live');
    const [{ address: hub }] = await live();
    await ask('start retired --fixture retired');
    await pi.locator('.xterm-rows').getByText(/This task cannot use a live terminal/).first().waitFor();
    await ask('start ../second --fixture bad task ID');
    await pi.locator('.xterm-rows').getByText(/Provide an exact task ID/).first().waitFor();
    assert.deepEqual((await live()).map(({ address }) => address), [hub]);

    await ask('start second --fixture first assignment');
    await second(page).waitFor();
    await ask('start second /fixture second assignment');
    await pi.locator('.xterm-rows').getByText(/Open Pi for second/).last().waitFor();
    assert.equal(await second(page).getAttribute('aria-selected'), 'false');
    assert.equal(await pi.locator('[data-terminal-input]').evaluate(input => input === document.activeElement), true);
    const launched = await Promise.all((await live()).filter(term => term.address !== hub).map(term => get('get', term.address, '--json')));
    assert.equal(launched.length, 2);
    for (const term of launched) {
      assert.equal(term.cwd, path.join(root, 'tasks/second'));
      assert.equal(term.parent ?? null, null);
      assert.ok(term.labels['workspace-app-pi-task']);
    }
    await page.waitForFunction(keys => Object.entries(localStorage)
      .some(([key, value]) => key.startsWith('workspace-task-layout:') && keys.every(id => value.includes(id))),
    launched.map(term => term.labels['workspace-app-terminal-key']));
    assert.equal(await page.getByRole('tab', { name: 'second', exact: true }).count(), 0, 'No terminal view is attached before the task is visited');

    const restored = await restart();
    await second(restored).click();
    const view = restored.getByRole('tabpanel', { name: 'second', exact: true }).filter({ visible: true });
    await view.locator('.xterm-rows').getByText('Received: /fixture second assignment', { exact: true }).waitFor();
    await restored.getByRole('tab', { name: 'second', exact: true }).first().click();
    await view.locator('.xterm-rows').getByText('Received: --fixture first assignment', { exact: true }).waitFor();
    assert.deepEqual((await live()).map(term => term.address).sort(), [hub, ...launched.map(term => term.address)].sort());
  }, { general: true }));

test('source-tab starts an independent Pi inside the caller’s task tab using the nested task directory', { timeout: 45_000, skip: !hcBinary || !piBinary },
  () => withWorkspaceLinkFixture(async ({ root, page, pi, get, ask, clickLink, restart }) => {
    const screens = view => view.getByRole('tablist', { name: 'Workspace screens' }).getByRole('tab');
    const live = async () => (await get('ls', '--json')).terminals.filter(term => term.state === 'live');
    const [{ address: caller }] = await live();
    await ask('start here second not a nested task');
    await pi.locator('.xterm-rows').getByText(/must be nested under/).first().waitFor();
    assert.deepEqual((await live()).map(({ address }) => address), [caller]);

    await ask('start here first-child Nested assignment');
    const peerTab = page.getByRole('tab', { name: 'first-child', exact: true });
    await peerTab.waitFor();
    assert.equal(await screens(page).count(), 2, 'The nested task does not get a screen tab');
    assert.equal(await peerTab.getAttribute('aria-selected'), 'false');
    assert.equal(await pi.locator('[data-terminal-input]').evaluate(input => input === document.activeElement), true);
    const [peer] = (await live()).filter(term => term.address !== caller);
    const info = await get('get', peer.address, '--json');
    assert.equal(info.cwd, path.join(root, 'tasks/first/tasks/first-child'));
    assert.equal(info.parent ?? null, null);
    assert.ok(info.labels['workspace-app-pi-task']);
    assert.equal(info.labels['workspace-app-delegation'], undefined);

    const verify = async view => {
      await view.getByRole('tabpanel', { name: 'first-child', exact: true }).locator('.xterm-rows')
        .getByText('Received: Nested assignment', { exact: true }).waitFor();
      assert.equal(await screens(view).count(), 2);
    };
    await clickLink('Open Pi for first-child');
    await verify(page);
    await verify(await restart());
    assert.deepEqual((await live()).map(term => term.address).sort(), [caller, peer.address].sort());
  }, { nestedTask: true }));

test('named general tabs reconnect to the original terminal after a profile move', { timeout: 35_000, skip: !hcBinary }, async () => {
  const scratch = await mkdtemp(path.join('/tmp', 'ws-general-'));
  const root = path.join(scratch, 'workspace');
  const wrapper = path.join(scratch, 'pi-fixture');
  const env = { ...process.env, HC_SESSION: path.basename(scratch), XDG_RUNTIME_DIR: path.join(scratch, 'run') };
  for (const key of ['HC_SOCKET', 'HC_TERMINAL_ID', 'HC_TERMINAL_SOCKET']) delete env[key];
  for (const key of ['CONFIG', 'DATA', 'STATE', 'CACHE']) env[`XDG_${key}_HOME`] = path.join(scratch, key.toLowerCase());
  const hc = async (...args) => JSON.parse((await exec(hcBinary, args, { env, timeout: 8000 })).stdout);
  let profile = path.join(scratch, 'profile');
  const launch = () => launchDesktop(profile, { ...env, WORKSPACE_HC_BIN: hcBinary, WORKSPACE_PI_BIN: wrapper });
  let desktop;
  let coreStarted = false;
  try {
    await mkdir(env.XDG_RUNTIME_DIR, { mode: 0o700 });
    await createFixture(root);
    await writeFile(path.join(root, 'root-note.md'), '# Workspace note');
    await writeFile(wrapper, `#!/usr/bin/env node
      const { readFileSync } = require('node:fs');
      const { createInterface } = require('node:readline');
      const path = ${JSON.stringify(path.join(scratch, 'status-'))} + process.pid;
      process.stdout.write('Launch cwd ' + process.cwd() + '\\nLaunch pid ' + process.pid + '\\n');
      let previous;
      setInterval(() => {
        let state;
        try { state = readFileSync(path, 'utf8').trim(); } catch { return; }
        if (state && state !== previous) process.stdout.write('\\x1b]7501;state=' + (previous = state) + '\\x1b\\\\');
      }, 50);
      createInterface({ input: process.stdin }).on('line', (line) => {
        if (line === 'show pid') process.stdout.write('reattached-' + process.pid + '\\n');
      });
    `, { mode: 0o700 });
    const core = await hc('server', 'start', '--json');
    coreStarted = true;
    assert.equal(core.live, 0, 'The test must never run against a user core');
    desktop = await launch();
    await desktop.evaluate(({ dialog, Menu }, fixture) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [fixture] });
      // Hidden windows cannot interact with OS popups. Exercise the native menu template and select its first item.
      Menu.prototype.popup = function ({ window, callback }) {
        const actions = this.items.filter(({ type }) => type !== 'separator');
        globalThis.tabMenu = actions.map(({ label }) => label);
        globalThis.tabMenuIcons = actions.map(({ icon }) => Boolean(icon && !icon.isEmpty()));
        if (!globalThis.cancelTabMenu) this.items[0].click({}, window, {});
        callback();
      };
    }, root);
    const page = await desktop.firstWindow();
    page.setDefaultTimeout(6000);
    await openWorkspaceFromMenu(desktop);
    await page.getByRole('button', { name: /^First task/ }).click();
    const rename = page.getByRole('dialog', { name: 'Rename tab' });
    await page.getByRole('button', { name: 'End session' }).waitFor();
    await page.getByRole('tab', { name: 'first', exact: true }).click({ button: 'right' });
    await rename.getByLabel('Tab name').fill('Task agent');
    assert.deepEqual(await desktop.evaluate(() => globalThis.tabMenu), ['Rename Tab…', 'Set Tab Color…', openPiHistoryLabel, copyPiReferenceLabel, restartPiLabel, 'Detach Session']);
    if (process.platform === 'darwin') assert.deepEqual(await desktop.evaluate(() => globalThis.tabMenuIcons), [true, true, true, true, true]);
    await rename.getByRole('button', { name: 'Save name' }).click();
    await page.getByRole('tab', { name: 'Task agent', exact: true }).waitFor();
    await page.getByRole('button', { name: 'New general tab' }).click();
    const create = page.getByRole('dialog', { name: 'New general tab' });
    await create.getByLabel('Tab name').fill('Quick questions');
    await create.getByRole('button', { name: 'Create tab' }).click();
    const screenTabs = page.getByRole('tablist', { name: 'Workspace screens' });
    const tab = screenTabs.getByRole('tab', { name: /^Quick questions/, selected: true });
    await tab.waitFor();
    const panelId = await tab.getAttribute('aria-controls');
    const panel = page.locator(`[id="${panelId}"]`);
    const zones = panel.getByRole('region', { name: 'Zone', exact: true });
    const piTab = zones.getByRole('tab', { name: 'Pi', exact: true });
    const report = async (terminal, state) => {
      const text = await terminal.locator('.xterm-rows').getByText(/^Launch pid \d+$/).innerText();
      await writeFile(path.join(scratch, `status-${text.slice('Launch pid '.length)}`), state);
    };
    const terminalId = await piTab.getAttribute('aria-controls');
    const primaryTerminal = panel.locator(`[id="${terminalId}"]`);
    const launchPid = primaryTerminal.locator('.xterm-rows').getByText(/^Launch pid \d+$/);
    const canonical = await realpath(root);
    const generalTerminals = async () => (await hc('ls', '--json')).terminals.filter(({ cwd }) => cwd === canonical);
    await zones.locator('.xterm-rows').getByText(`Launch cwd ${canonical}`, { exact: true }).waitFor();
    const [{ address: firstAddress }] = await generalTerminals();
    const pidText = await launchPid.innerText();
    await report(primaryTerminal, 'working');
    await piTab.getByText('Agent working', { exact: true }).waitFor();
    await report(primaryTerminal, 'idle');
    await piTab.getByText('Agent idle', { exact: true }).waitFor();
    await tab.getByText('Agent idle', { exact: true }).waitFor();
    const pid = Number(pidText.slice('Launch pid '.length));
    const terminalInput = await primaryTerminal.locator('[data-terminal-input]').elementHandle();
    const renamedPi = zones.getByRole('tab', { name: 'Main agent', exact: true });
    await piTab.press('Shift+F10');
    assert.equal(await rename.getByLabel('Tab name').inputValue(), 'Pi');
    await rename.getByLabel('Tab name').fill('   ');
    assert.equal(await rename.getByRole('button', { name: 'Save name' }).isEnabled(), false);
    await page.keyboard.press('Escape');
    await piTab.click({ button: 'right' });
    await rename.getByLabel('Tab name').fill(' Main agent ');
    await rename.getByRole('button', { name: 'Save name' }).click();
    await renamedPi.getByText('Agent idle', { exact: true }).waitFor();
    await renamedPi.click({ button: 'right' });
    await rename.getByRole('button', { name: 'Use default name' }).click();
    await piTab.click({ button: 'right' });
    await rename.getByLabel('Tab name').fill('Main agent');
    await rename.getByLabel('Tab name').press('Enter');
    assert.equal(await renamedPi.getAttribute('aria-controls'), terminalId);
    assert.equal(await terminalInput.evaluate((input) => input.isConnected), true, 'Renaming keeps the same terminal view');
    assert.equal(await panel.getByRole('group', { name: 'Task tags' }).count(), 0);
    assert.equal(await panel.getByRole('button', { name: 'Jira links' }).count(), 0);
    await zones.getByRole('button', { name: 'Split side by side' }).click();
    const extra = zones.filter({ has: page.getByRole('button', { name: 'Files', exact: true }) });
    await extra.getByRole('button', { name: 'Files', exact: true }).click();
    await panel.getByRole('button', { name: 'root-note.md' }).waitFor();
    assert.equal(await panel.getByRole('button', { name: 'Task', exact: true }).count(), 0);
    assert.equal(await panel.getByRole('button', { name: 'Briefing', exact: true }).count(), 0);
    const filesTab = zones.getByRole('tab', { name: 'Files', exact: true });
    const filesZone = zones.filter({ has: page.getByRole('tab', { name: 'Files', exact: true }) });
    await filesZone.getByRole('button', { name: 'Add module' }).click();
    await page.getByRole('dialog', { name: 'Add module' }).getByRole('button', { name: 'Pi terminal', exact: true }).click();
    const secondPi = filesZone.getByRole('tab', { name: 'Pi', exact: true });
    const secondTerminal = filesZone.getByRole('tabpanel', { name: 'Pi', exact: true });
    await secondTerminal.locator('.xterm-rows').getByText(/^Launch pid \d+$/).waitFor();
    await report(secondTerminal, 'working');
    const expectSecond = async (label) => {
      try { await secondPi.getByText(label, { exact: true }).waitFor({ timeout: 3000 }); }
      catch (error) {
        const { terminals } = await hc('ls', '--json');
        throw new Error(JSON.stringify(await Promise.all(terminals.map(({ address }) => hc('get', address, '--json')))), { cause: error });
      }
    };
    await expectSecond('Agent working');
    await report(secondTerminal, 'idle');
    await expectSecond('Agent idle');
    assert.equal(await tab.getByText('Agent idle', { exact: true }).count(), 1, 'The general tab deduplicates states');
    await report(secondTerminal, 'error');
    await secondPi.getByText('Agent error', { exact: true }).waitFor();
    await filesTab.click();
    await filesTab.press('ArrowRight');
    assert.equal(await secondPi.evaluate((tab) => document.activeElement === tab), true, 'Arrow navigation stays in the tabs');
    await secondPi.press('Enter');
    const secondInput = await secondTerminal.locator('[data-terminal-input]').elementHandle();
    await page.waitForFunction((input) => document.activeElement === input, secondInput, { timeout: 5000 });
    const taskScreenTab = screenTabs.getByRole('tab', { name: /^First task/ });
    const generalScreenTab = screenTabs.getByRole('tab', { name: /^Quick questions/ });
    await taskScreenTab.click();
    await generalScreenTab.click();
    await page.waitForFunction((input) => document.activeElement === input, terminalInput, { timeout: 5000 });
    await filesZone.getByRole('button', { name: 'Maximize zone' }).click();
    await taskScreenTab.click();
    await generalScreenTab.click();
    await page.waitForFunction((input) => document.activeElement === input, secondInput, { timeout: 5000 });
    await filesZone.getByRole('button', { name: 'Restore layout' }).click();
    await filesTab.click();
    assert.equal(await filesTab.locator('[data-signal]').count(), 0);
    await tab.getByText('Agent error', { exact: true }).waitFor();
    assert.equal(await tab.getByText('Agent idle', { exact: true }).count(), 0, 'Idle does not accompany other statuses on the screen tab');
    const [{ address: secondAddress }] = (await generalTerminals()).filter(({ address }) => address !== firstAddress);
    await copyPiReference(desktop, renamedPi, `workspace://pi/live/${core.core.id}/${firstAddress}`, () => renamedPi.press('Shift+F10'));
    await copyPiReference(desktop, secondPi, `workspace://pi/live/${core.core.id}/${secondAddress}`);
    assert.equal(await filesTab.getAttribute('aria-selected'), 'true', 'Copying the inactive Pi tab does not select it');
    await renamedPi.getByText('Agent idle', { exact: true }).waitFor();
    assert.equal(await screenTabs.getByRole('tab', { name: /^First task/ }).getByText('Agent error', { exact: true }).count(), 0);
    await desktop.evaluate(() => { globalThis.cancelTabMenu = true; });
    await tab.click({ button: 'right' });
    assert.deepEqual(await desktop.evaluate(() => globalThis.tabMenu), ['Rename Tab…', 'Set Tab Color…']);
    assert.equal(await page.getByRole('dialog', { name: 'Rename tab' }).count(), 0);
    await desktop.evaluate(() => { globalThis.cancelTabMenu = false; });
    await tab.click({ button: 'right' });
    await rename.getByLabel('Tab name').fill('Research');
    await rename.getByRole('button', { name: 'Save name' }).click();
    await screenTabs.getByRole('tab', { name: /^Research/, selected: true }).press('Alt+ArrowLeft');
    assert.equal(await launchPid.innerText(), pidText, 'Changing the title must not recreate the process');
    const savedProfileId = await desktop.evaluate(({ app }) => app.getPath('userData'));
    await desktop.close();

    const previousProfile = profile;
    profile = path.join(scratch, 'moved-profile');
    await movePath(previousProfile, profile);
    // Simulate a launch that ignored the saved identity and opened a duplicate.
    desktop = await launch();
    const wrongPage = await desktop.firstWindow();
    const wrongPid = wrongPage.getByRole('tabpanel', { name: 'Main agent', exact: true }).locator('.xterm-rows').getByText(/^Launch pid \d+$/);
    assert.notEqual(await wrongPid.innerText(), pidText);
    await desktop.close();
    await writeFile(path.join(profile, 'terminal-profile-id.json'), JSON.stringify(savedProfileId), { mode: 0o600 });
    desktop = await launch();
    const reopened = await desktop.firstWindow();
    reopened.setDefaultTimeout(6000);
    const restoredTabs = reopened.getByRole('tablist', { name: 'Workspace screens' });
    const restored = restoredTabs.getByRole('tab', { name: /^Research/, selected: true });
    await restored.waitFor();
    assert.deepEqual(await restoredTabs.locator('[role="tab"] .truncate').allTextContents(), ['Research', 'First task']);
    await reopened.getByRole('button', { name: 'root-note.md' }).waitFor();
    await restored.getByText('Agent error', { exact: true }).waitFor();
    await reopened.getByRole('tab', { name: 'Pi', exact: true }).getByText('Agent error', { exact: true }).waitFor();
    const terminal = reopened.getByRole('tabpanel', { name: 'Main agent', exact: true });
    await terminal.locator('.xterm-rows').getByText(pidText, { exact: true }).waitFor();
    await terminal.locator('[data-terminal-input]').focus();
    await reopened.keyboard.insertText('show pid');
    await reopened.keyboard.press('Enter');
    await terminal.locator('.xterm-rows').getByText(`reattached-${pid}`, { exact: true }).waitFor();
    await restoredTabs.getByRole('tab', { name: 'The Workspace' }).click();
    await desktop.close();
    desktop = await launch();
    const background = await desktop.firstWindow();
    const backgroundTab = background.getByRole('tab', { name: /^Research/ });
    await backgroundTab.getByText('Agent error', { exact: true }).waitFor({ timeout: 6000 });
    assert.equal(await backgroundTab.getAttribute('aria-selected'), 'false');
    assert.equal(await background.locator('.xterm').count(), 0, 'Background activity restores without attaching terminal views');
    await background.getByRole('button', { name: 'Close tab: Research', exact: true }).click();
    assert.equal(await backgroundTab.count(), 0);
    assert.doesNotThrow(() => process.kill(pid, 0), 'Closing the tab leaves the terminal running');
    await desktop.close();
    desktop = await launch();
    const finalPage = await desktop.firstWindow();
    await finalPage.getByRole('tab', { name: /^First task/ }).waitFor({ timeout: 6000 });
    const finalTabs = finalPage.getByRole('tablist', { name: 'Workspace screens' });
    assert.deepEqual(await finalTabs.locator('[role="tab"] .truncate').allTextContents(), ['First task']);
    assert.equal(await finalTabs.getByRole('tab', { name: 'The Workspace' }).getAttribute('aria-selected'), 'true');
  } finally {
    try { await desktop?.close(); }
    finally {
      try { if (coreStarted) await hc('server', 'stop', '--json'); }
      finally { await rm(scratch, { recursive: true, force: true }); }
    }
  }
});

test('Pi and a worker outside the workspace survive Electron closing, exchange peer reports, and request a restart', { timeout: 60_000, skip: !hcBinary || !piBinary }, async () => {
  const scratch = await mkdtemp(path.join('/tmp', 'ws-delegate-'));
  const root = path.join(scratch, 'workspace');
  const reviewDir = path.join(scratch, 'external review');
  const wrapper = path.join(scratch, 'pi-fixture');
  const fixture = path.join(scratch, 'provider.ts');
  const history = path.join(scratch, 'parent.jsonl');
  const release = path.join(scratch, 'release-child');
  const handled = path.join(scratch, 'parent-handled');
  const profile = path.join(scratch, 'profile');
  const restartEndpoint = path.join(profile, 'app-restart.json');
  const restartDialog = path.join(scratch, 'restart-dialog.json');
  let relaunchedPid;
  const env = { ...process.env, HC_SESSION: path.basename(scratch) };
  for (const key of ['HC_SOCKET', 'HC_TERMINAL_ID', 'HC_TERMINAL_SOCKET', 'WORKSPACE_DELEGATION_TASKS_DIR']) delete env[key];
  for (const key of ['CONFIG', 'DATA', 'STATE', 'CACHE']) env[`XDG_${key}_HOME`] = path.join(scratch, key.toLowerCase());
  env.XDG_RUNTIME_DIR = path.join(scratch, 'run');
  let desktop;
  let coreStarted = false;
  const hc = async (...args) => (await exec(hcBinary, args, { env, timeout: 8000 })).stdout;
  const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
  const launch = () => launchDesktop(profile, { ...env, WORKSPACE_HC_BIN: hcBinary, WORKSPACE_PI_BIN: wrapper });
  try {
    await mkdir(env.XDG_RUNTIME_DIR, { mode: 0o700 });
    await createFixture(root);
    await mkdir(reviewDir);
    const reviewCwd = await realpath(reviewDir);
    await writeFile(fixture, `
      import { existsSync, writeFileSync } from 'node:fs';
      import { createAssistantMessageEventStream, getCurrentSystemPrompt } from '@earendil-works/pi-ai';
      export default function(pi) {
        const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
        pi.registerProvider('fixture', {
          baseUrl: 'http://127.0.0.1', apiKey: 'fixture', api: 'fixture-delegation',
          models: [
            { id: 'offline-test', name: 'Offline Test', reasoning: false, input: ['text'], cost, contextWindow: 32000, maxTokens: 2048 },
            { id: 'offline-reviewer', name: 'Offline Reviewer', reasoning: true, input: ['text'], cost, contextWindow: 32000, maxTokens: 2048 },
          ],
          streamSimple(model, context) {
            const stream = createAssistantMessageEventStream();
            const emit = (content, stopReason) => {
              const message = { role: 'assistant', content, stopReason, timestamp: Date.now(), api: model.api, provider: model.provider, model: model.id,
                usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { ...cost, total: 0 } } };
              stream.push({ type: 'start', partial: { ...message, content: [] } });
              if (stopReason === 'toolUse') {
                stream.push({ type: 'toolcall_start', contentIndex: 0, partial: message });
                stream.push({ type: 'toolcall_end', contentIndex: 0, toolCall: content[0], partial: message });
              } else {
                stream.push({ type: 'text_start', contentIndex: 0, partial: { ...message, content: [{ type: 'text', text: '' }] } });
                stream.push({ type: 'text_delta', contentIndex: 0, delta: content[0].text, partial: message });
                stream.push({ type: 'text_end', contentIndex: 0, content: content[0].text, partial: message });
              }
              stream.push({ type: 'done', reason: stopReason, message });
              stream.end(message);
            };
            const say = (text) => emit([{ type: 'text', text }], 'stop');
            const messages = JSON.stringify(context.messages);
            const lastUser = JSON.stringify(context.messages.findLast(({ role }) => role === 'user')?.content ?? '');
            const restart = lastUser.match(/Restart example (cancel|approve)/)?.[1];
            const peer = lastUser.match(/Peer smoke (draft|ok): (workspace:\\/\\/pi\\/live\\/[a-f0-9]{32}\\/t[a-z0-9]+)/);
            if (restart) {
              const id = 'restart-' + restart;
              if (context.messages.some(({ toolCallId }) => toolCallId === id)) say('Ready to restart: ' + restart);
              else emit([{ type: 'toolCall', id, name: 'app_restart', arguments: { reason: restart } }], 'toolUse');
            } else if (peer) {
              const id = 'peer-' + peer[1];
              if (context.messages.some(({ toolCallId }) => toolCallId === id)) say('Peer tool finished: ' + peer[1]);
              else emit([{ type: 'toolCall', id, name: 'workspace_delegate', arguments: { mode: 'peer', target: peer[2], task: 'Read-only peer fixture request' } }], 'toolUse');
            } else if (messages.includes('Read-only peer fixture request')) {
              say('Unique independent reply');
            } else if (process.env.WORKSPACE_DELEGATION_ID) {
              if (process.cwd() !== ${JSON.stringify(reviewCwd)}) {
                say('Worker started in the wrong directory');
              } else if (model.id !== 'offline-reviewer' || pi.getThinkingLevel() !== 'low') {
                say('Worker did not start with the preset model and explicit thinking override');
              } else if (lastUser.includes('What did you see in the paused check?')) {
                say('The paused check found two missing labels.');
              } else if (lastUser.includes('What did you see in the manual check?')) {
                say('The manual check found one missing label.');
              } else if (messages.includes('Do phase three')) {
                say(messages.includes('Unique worker report') && messages.includes('Worker carried context into phase two')
                  ? 'Worker carried context across all phases' : 'Worker lost the earlier phases');
              } else if (messages.includes('Do phase two')) {
                say(messages.includes('Unique worker report') ? 'Worker carried context into phase two' : 'Worker lost the first phase');
              } else {
                const timer = setInterval(() => {
                  if (existsSync(${JSON.stringify(release)})) { clearInterval(timer); say('Unique worker report'); }
                }, 25);
              }
            } else if (messages.includes('Manual exchange in subagent') && messages.includes('What did you see in the manual check?') && messages.includes('The manual check found one missing label.')) {
              say('Parent handled the manual exchange');
            } else if (messages.includes('Worker carried context across all phases')) {
              writeFileSync(${JSON.stringify(handled)}, 'received');
              say('Parent handled the final report');
            } else if (messages.includes('Unique worker report')) {
              const phase = messages.includes('Worker carried context into phase two') ? 'three' : 'two';
              if (messages.includes('continue-' + phase)) say('Parent is waiting for phase ' + phase);
              else {
                const id = messages.match(/Subagent ID: ([0-9a-f-]+)/)?.[1];
                emit([{ type: 'toolCall', id: 'continue-' + phase, name: 'workspace_delegate', arguments: { mode: 'continue', id, task: 'Do phase ' + phase } }], 'toolUse');
              }
            } else if (!context.messages.some(({ role }) => role === 'toolResult')) {
              const prompt = getCurrentSystemPrompt(context.messages);
              if (!prompt?.includes('"taskType":"code-review"') || !prompt?.includes('Check the diff for regressions.')) {
                say('The workspace delegation preset was missing from the lead prompt');
              } else {
                emit([{ type: 'toolCall', id: 'delegate-fixture', name: 'workspace_delegate', arguments: { mode: 'spawn', name: 'Fixture reviewer', task: 'Return the offline report', taskType: 'code-review', cwd: ${JSON.stringify(reviewDir)}, argv: ['--thinking', 'low'] } }], 'toolUse');
              }
            } else say('Parent is ready for a report');
            return stream;
          },
        });
        pi.on('agent_start', () => process.stdout.write('\\x1b]7501;state=working\\x07'));
        pi.on('agent_settled', () => process.stdout.write('\\x1b]7501;state=done\\x07'));
      }
    `);
    await writeFile(wrapper, `#!/bin/sh\nexport PI_CODING_AGENT_DIR=${quote(path.join(scratch, 'pi-home'))}\nif [ "$WORKSPACE_DELEGATION_ID" = "" ] && [ "\${PWD##*/}" = first ]; then\n  set -- --session ${quote(history)} "$@"\nfi\nif [ -z "$WORKSPACE_DELEGATION_ID" ]; then set -- --model fixture/offline-test "$@"; fi\nexec ${quote(piBinary)} --offline --no-approve --no-extensions --no-skills --no-themes --no-prompt-templates -e ${quote(fixture)} "$@"\n`, { mode: 0o700 });
    const core = JSON.parse(await hc('server', 'start', '--json'));
    coreStarted = true;
    assert.equal(core.live, 0);
    desktop = await launch();
    await desktop.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
    }, root);
    const page = await desktop.firstWindow();
    await openWorkspaceFromMenu(desktop);
    await page.getByRole('button', { name: /^First task/ }).click();
    const parent = page.getByRole('region', { name: 'Zone', exact: true }).filter({ has: page.getByRole('tab', { name: 'first', exact: true }) });
    await parent.locator('.xterm-rows').getByText(/offline-test/).last().waitFor();
    const settingsFile = path.join(root, '.the-workspace', 'settings.json');
    const settings = JSON.parse(await readFile(settingsFile, 'utf8'));
    await writeFile(settingsFile, JSON.stringify({ ...settings, app: { agentDelegationPresets: [
      { taskType: 'code-review', model: 'fixture/offline-reviewer', thinking: 'high', description: 'Check the diff for regressions.' },
    ] } }));
    await parent.locator('[data-terminal-input]').focus();
    await page.keyboard.insertText('Delegate once.');
    await page.keyboard.press('Enter');
    const leadTab = parent.getByRole('tab', { name: 'first', exact: true });
    const childTab = page.getByRole('tab', { name: 'Fixture reviewer', exact: true });
    const childZone = page.getByRole('region', { name: 'Zone', exact: true }).filter({ has: childTab });
    const goToParent = async () => {
      await childZone.getByRole('button', { name: 'Parent agent', exact: true }).click();
      await page.getByRole('dialog', { name: 'Parent agent' }).getByRole('button', { name: 'Go to parent agent' }).click();
    };
    const parentMenu = () => parent.getByRole('button', { name: 'Subagents', exact: true });
    const childEntry = () => page.getByRole('dialog', { name: 'Subagents' }).getByRole('button', { name: 'Fixture reviewer', exact: true });
    const focus = async (name) => {
      const panel = page.getByRole('tabpanel', { name, exact: true });
      await page.waitForFunction((element) => document.activeElement === element, await panel.locator('[data-terminal-input]').elementHandle());
    };
    try { await parent.getByRole('tab', { name: 'Fixture reviewer' }).waitFor({ timeout: 6000 }); }
    catch (error) { throw new Error(`Delegation not shown. Pi: ${await parent.locator('.xterm-rows').first().innerText()}`, { cause: error }); }
    assert.equal(await page.getByRole('region', { name: 'Subagents' }).count(), 0);
    assert.equal(await leadTab.getAttribute('aria-selected'), 'true', 'A new child opens in a background tab');
    const taskTab = page.getByRole('tab', { name: /^First task/ });
    await childTab.getByText('Agent working', { exact: true }).waitFor();
    const canonicalRoot = await realpath(root);
    await page.waitForFunction(async (root) => (await window.workspace.getAgentActivity(root)).some(
      ({ session, activity }) => session.kind === 'pi-session' && activity.state === 'done' && activity.completionId), canonicalRoot);
    await leadTab.getByText('Agent idle', { exact: true }).waitFor();
    await taskTab.getByText('Agent working', { exact: true }).waitFor();
    const list = () => page.evaluate((folder) => window.workspace.listSubagents(folder, 'first'), canonicalRoot);
    const [child] = await list();
    const childInfo = () => hc('get', child.address, '--json').then(JSON.parse);
    const before = await childInfo();
    assert.equal(before.parent, child.parent);
    assert.equal(before.cwd, reviewCwd);
    assert.deepEqual(await page.evaluate((folder) => window.workspace.listSubagents(folder, 'second'), canonicalRoot), []);
    const leadInfo = () => hc('get', child.parent, '--json').then(JSON.parse);
    const originalLead = await leadInfo();
    await parentMenu().click();
    await childEntry().hover();
    const referencedChild = childTab.and(page.locator('[data-referenced]'));
    await referencedChild.waitFor();
    assert.equal(await childTab.getAttribute('aria-selected'), 'false', 'Highlight does not enter the child terminal');
    await page.keyboard.press('Escape');
    await referencedChild.waitFor({ state: 'detached' });
    await parentMenu().click();
    await childEntry().click();
    await focus('Fixture reviewer');
    await goToParent();
    await focus('first');
    await copyPiReference(desktop, childTab, `workspace://pi/live/${core.core.id}/${child.address}`);
    await copyPiReference(desktop, leadTab, `workspace://pi/live/${core.core.id}/${child.parent}`);
    await selectDetachMenuItem(desktop, childTab);
    assert.equal(await childTab.count(), 0);
    await taskTab.getByText('Agent working', { exact: true }).waitFor();
    assert.equal((await childInfo()).pid, before.pid);
    await parentMenu().click();
    await childEntry().hover();
    assert.equal(await page.locator('[data-referenced]').count(), 0, 'Hover does not reopen a detached child tab');
    await childEntry().click();
    await focus('Fixture reviewer');
    assert.equal(await parent.getByRole('tab', { name: 'Fixture reviewer' }).count(), 1);

    await parent.getByRole('button', { name: 'Split side by side' }).click();
    await childTab.dragTo(page.getByRole('heading', { name: 'Empty zone' }));
    assert.equal(await parent.getByRole('tab', { name: 'Fixture reviewer' }).count(), 0);
    await parent.getByRole('button', { name: 'Maximize zone' }).click();
    await parentMenu().click();
    await childEntry().click();
    await focus('Fixture reviewer');
    assert.equal(await childTab.count(), 1, 'A moved child is focused in its own zone, not reopened');
    await goToParent();
    await focus('first');
    await selectDetachMenuItem(desktop, leadTab);
    assert.equal(await leadTab.count(), 0);
    await goToParent();
    await focus('first');
    assert.equal(await childZone.getByRole('tab', { name: 'first', exact: true }).count(), 1);
    assert.equal((await leadInfo()).pid, originalLead.pid, 'Reopening the lead attaches to the original process');
    assert.deepEqual((await list()).map(({ address }) => address), [child.address]);
    const piTerminals = JSON.parse(await hc('ls', '--json')).terminals.filter(({ address }) => [child.address, child.parent].includes(address));
    assert.equal(piTerminals.length, 2);
    await desktop.close();
    desktop = undefined;
    await writeFile(release, 'finish');
    const waitForLeadReply = async (answer) => {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const entries = await readFile(history, 'utf8');
        if (entries.includes(answer)) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const screen = await hc('read', child.address, '--lines', '30');
      throw new Error(`Missing lead reply: ${answer}. Child: ${screen}\nParent: ${await hc('read', child.parent, '--lines', '30')}`);
    };
    await waitForLeadReply('Parent handled the final report');
    desktop = await launch();
    const reopened = await desktop.firstWindow();
    await reopened.getByRole('tab', { name: /^First task/, selected: true }).waitFor();
    const restored = reopened.getByRole('region', { name: 'Zone', exact: true }).filter({ has: reopened.getByRole('tab', { name: 'Fixture reviewer' }) });
    await restored.getByRole('tab', { name: 'first', exact: true }).waitFor();
    await restored.getByRole('button', { name: 'Subagents', exact: true }).waitFor();
    assert.equal((await childInfo()).pid, before.pid);
    assert.equal(await readFile(handled, 'utf8'), 'received', 'The parent must react to the result without Electron');
    const entries = (await readFile(history, 'utf8')).trim().split('\n').map(JSON.parse);
    const reports = entries.filter((entry) => entry.type === 'custom_message' && entry.customType === 'workspace-delegation-result');
    assert.equal(reports.length, 3);
    assert.deepEqual(reports.map(({ details }) => [details.id, details.terminal, details.state]), Array(3).fill([child.id, child.address, 'done']));
    assert.equal(new Set(reports.map(({ details }) => details.assignmentId)).size, 3);
    assert.match(reports[2].content, /Worker carried context across all phases/);
    const href = `workspace://pi/conversation/${entries[0].id}`;
    await reopened.waitForFunction(async ({ root, href }) => (await window.workspace.getInbox(root)).items.some(item => item.conversationHref === href), { root: canonicalRoot, href });
    const turnCards = await reopened.evaluate(async root => (await window.workspace.getInbox(root)).items.filter(item => item.conversationHref), canonicalRoot);
    assert.deepEqual(turnCards.map(item => item.conversationHref), [href], 'Several lead turns and subagent reports produce just one conversation case');
    const pinInbox = reopened.getByRole('button', { name: 'Pin Inbox', exact: true });
    await pinInbox.click();
    const inbox = reopened.getByRole('region', { name: 'Inbox', exact: true });
    const conversationLink = inbox.getByRole('link', { name: 'Delegate once.', exact: true });
    assert.equal(await conversationLink.getAttribute('href'), href);
    const turnCard = inbox.getByRole('listitem').filter({ has: reopened.getByRole('link', { name: 'Delegate once.', exact: true }) });
    await turnCard.getByText('First task', { exact: true }).waitFor();
    for (const name of ['Move to end', 'Snooze: Delegate once.', 'Done']) await turnCard.getByRole('button', { name, exact: true }).waitFor();
    await conversationLink.click();
    await conversationLink.waitFor();
    assert.equal((await leadInfo()).pid, originalLead.pid, 'Opening the conversation reuses the live Pi process');
    await turnCard.getByRole('button', { name: 'Done', exact: true }).click();
    await turnCard.waitFor({ state: 'hidden' });
    await pinInbox.click();
    assert.equal(JSON.parse(await hc('ls', '--json')).terminals.length, 2, 'Follow-ups do not launch extra processes');
    const workerTab = restored.getByRole('tab', { name: 'Fixture reviewer', exact: true });
    await workerTab.getByText('Turn complete', { exact: true }).waitFor();
    const reopenedTask = reopened.getByRole('tab', { name: /^First task/ });
    await reopenedTask.getByText('Turn complete', { exact: true }).waitFor();

    // Lose both processes and reopen the saved parent via the fixture wrapper. The inactive tab
    // must keep its label without spawning anything until it is selected.
    const savedTab = await workerTab.getAttribute('id');
    await hc('kill', child.address, '--json');
    await hc('kill', child.parent, '--json');
    await reopened.reload();
    await workerTab.waitFor();
    assert.equal(await workerTab.getAttribute('id'), savedTab);
    assert.equal(await workerTab.getAttribute('aria-selected'), 'false');
    assert.deepEqual(await reopened.evaluate(folder => window.workspace.listSubagents(folder, 'first'), canonicalRoot), []);
    await workerTab.click();
    await workerTab.locator('..').getByRole('button', { name: 'Parent agent', exact: true }).waitFor();
    const [resumedChild] = await reopened.evaluate(folder => window.workspace.listSubagents(folder, 'first'), canonicalRoot);
    assert.equal(resumedChild.id, child.id);
    assert.notEqual(resumedChild.parent, child.parent);
    const resumedLead = () => hc('get', resumedChild.parent, '--json').then(JSON.parse);
    const newLead = await resumedLead();
    assert.equal(newLead.cwd, originalLead.cwd);
    assert.notEqual(newLead.pid, originalLead.pid);
    assert.notEqual(resumedChild.address, child.address);
    await reopened.getByRole('tabpanel', { name: 'Fixture reviewer', exact: true }).locator('.xterm-rows').getByText(/Worker carried context across all phases/).last().waitFor();
    await restored.getByRole('tab', { name: 'first', exact: true }).click();
    await restored.getByRole('button', { name: 'Split side by side' }).click();
    await workerTab.dragTo(reopened.getByRole('heading', { name: 'Empty zone' }));
    const splitWorkerTab = reopened.getByRole('tab', { name: 'Fixture reviewer', exact: true });
    await splitWorkerTab.getByText('Agent idle', { exact: true }).waitFor();
    await reopened.getByRole('tab', { name: 'first', exact: true }).getByText('Agent idle', { exact: true }).waitFor();
    await reopened.getByRole('tab', { name: 'The Workspace' }).click();
    const reopenedCard = reopened.getByRole('list', { name: 'Workspace tasks' }).getByRole('button', { name: /^First task/ });
    await reopenedCard.getByText('Agent idle', { exact: true }).first().waitFor();
    assert.equal(await reopenedCard.getByText('Turn complete', { exact: true }).count(), 0);
    await reopenedTask.click();
    const workerInput = reopened.getByRole('tabpanel', { name: 'Fixture reviewer', exact: true }).locator('[data-terminal-input]');
    const parentTrigger = splitWorkerTab.locator('..').getByRole('button', { name: 'Parent agent', exact: true });
    const forwardingToggle = reopened.getByRole('dialog', { name: 'Parent agent' }).getByRole('button', { name: 'Forward manual exchanges' });
    const crossedOut = parentTrigger.locator('svg[data-slot="parent-agent-off"]');
    const askWorker = async (text) => {
      await splitWorkerTab.click();
      await workerInput.focus();
      await reopened.keyboard.insertText(text);
      await reopened.keyboard.press('Enter');
    };
    await parentTrigger.click();
    await crossedOut.waitFor();
    await reopened.getByRole('button', { name: 'Forward manual exchanges', pressed: false }).waitFor();
    await reopened.keyboard.press('Escape');
    await askWorker('What did you see in the paused check?');
    await reopened.getByRole('tabpanel', { name: 'Fixture reviewer', exact: true }).locator('.xterm-rows').getByText(/The paused check found two missing labels/).last().waitFor({ timeout: 5000 })
      .catch(async error => { throw new Error(await hc('read', resumedChild.address, '--lines', '20'), { cause: error }); });
    await parentTrigger.click();
    await forwardingToggle.click();
    await crossedOut.waitFor({ state: 'detached' });
    await reopened.keyboard.press('Escape');
    await askWorker('What did you see in the manual check?');
    await waitForLeadReply('Parent handled the manual exchange');
    const updatedEntries = (await readFile(history, 'utf8')).trim().split('\n').map(JSON.parse);
    const exchanges = updatedEntries.filter(({ customType }) => customType === 'workspace-delegation-manual-turn');
    assert.equal(exchanges.length, 1, 'Assignments and paused turns are not forwarded as manual exchanges');
    assert.deepEqual(exchanges[0].details, { id: child.id, terminal: resumedChild.address });
    assert.match(exchanges[0].content, /User in subagent terminal:\nWhat did you see in the manual check\?\n\nSubagent reply:\nThe manual check found one missing label\./);
    const workerTabId = await splitWorkerTab.getAttribute('id');
    const workerEnd = splitWorkerTab.locator('..').getByRole('button', { name: 'End session' });
    await workerEnd.waitFor();
    reopened.once('dialog', (dialog) => dialog.accept());
    await workerEnd.click();
    await reopened.locator(`[id="${workerTabId}"]`).waitFor({ state: 'detached' });
    assert.deepEqual(await reopened.evaluate((folder) => window.workspace.listSubagents(folder, 'first'), canonicalRoot), []);
    assert.equal((await resumedLead()).pid, newLead.pid);

    await reopened.getByRole('tab', { name: 'The Workspace' }).click();
    await reopened.getByRole('button', { name: /^Second task/ }).click();
    const peerPanel = reopened.getByRole('tabpanel', { name: 'second', exact: true });
    await peerPanel.locator('.xterm-rows').getByText(/offline-test/).last().waitFor();
    const otherAddress = JSON.parse(await hc('ls', '--json')).terminals.find(({ cwd, address }) => cwd?.endsWith('/tasks/second') && address !== child.parent)?.address;
    assert.ok(otherAddress, 'A second, independent Pi is already running');
    const otherTerminal = JSON.parse(await hc('get', otherAddress, '--json'));
    const peerRef = `workspace://pi/live/${core.core.id}/${otherTerminal.address}`;
    await copyPiReference(desktop, reopened.getByRole('tab', { name: 'second', exact: true }), peerRef);
    const senderInput = reopened.getByRole('tabpanel', { name: 'first', exact: true }).locator('[data-terminal-input]');
    const peerInput = peerPanel.locator('[data-terminal-input]');
    await peerInput.focus();
    await reopened.keyboard.insertText('Draft kept in the peer editor');
    await reopenedTask.click();
    await senderInput.focus();
    await reopened.keyboard.insertText(`Peer smoke draft: ${peerRef}`);
    await reopened.keyboard.press('Enter');
    await reopened.getByText(/target Pi has an unsent draft/).last().waitFor();
    await reopened.getByRole('tab', { name: /^Second task/ }).click();
    await peerPanel.getByText('Draft kept in the peer editor', { exact: true }).waitFor();
    await peerInput.focus();
    await reopened.keyboard.press('Control+u');
    await reopenedTask.click();
    await senderInput.focus();
    await reopened.keyboard.insertText(`Peer smoke ok: ${peerRef}`);
    await reopened.keyboard.press('Enter');
    await reopened.getByText(/Unique independent reply/).last().waitFor();
    const peerReports = (await readFile(history, 'utf8')).trim().split('\n').map(JSON.parse)
      .filter(({ customType }) => customType === 'workspace-peer-result');
    assert.equal(peerReports.length, 1);
    assert.equal(peerReports[0].details.terminal, otherTerminal.address);
    assert.equal(peerReports[0].details.state, 'done');
    const afterPeer = JSON.parse(await hc('get', otherTerminal.address, '--json'));
    assert.equal(afterPeer.pid, otherTerminal.pid);
    assert.equal(afterPeer.parent, null);
    assert.equal(afterPeer.labels['workspace-app-delegation'], undefined);
    assert.deepEqual(await reopened.evaluate((folder) => window.workspace.listSubagents(folder, 'first'), canonicalRoot), []);
    assert.equal(JSON.parse(await hc('ls', '--json')).terminals.filter(({ state }) => state === 'live').length, 2);

    const { pid: oldDesktopPid, port } = JSON.parse(await readFile(restartEndpoint, 'utf8'));
    assert.equal(oldDesktopPid, desktop.process().pid);
    const unauthorized = await fetch(`http://127.0.0.1:${port}/restart`, { method: 'POST', body: 'invalid' });
    assert.equal(unauthorized.status, 403);
    await desktop.evaluate(({ dialog }, { history, restartDialog }) => {
      dialog.showMessageBox = async (_window, options) => {
        const { readFileSync, writeFileSync } = process.getBuiltinModule('node:fs');
        const reason = options.detail.split('\n')[0];
        const finalReplySaved = readFileSync(history, 'utf8').includes('Ready to restart: ' + reason);
        writeFileSync(restartDialog, JSON.stringify({ reason, finalReplySaved, defaultId: options.defaultId }));
        return { response: reason === 'approve' ? 1 : 0, checkboxChecked: false };
      };
    }, { history, restartDialog });
    async function waitForFile(file, predicate) {
      const timeout = Date.now() + 8000;
      while (Date.now() < timeout) {
        const data = await readFile(file, 'utf8').then(JSON.parse, () => undefined);
        if (data && predicate(data)) return data;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert.fail(`Timed out waiting for ${path.basename(file)}`);
    }
    await reopened.getByRole('tabpanel', { name: 'first', exact: true }).locator('[data-terminal-input]').focus();
    await reopened.keyboard.insertText('Restart example cancel');
    await reopened.keyboard.press('Enter');
    assert.deepEqual(await waitForFile(restartDialog, ({ reason }) => reason === 'cancel'), { reason: 'cancel', finalReplySaved: true, defaultId: 0 });
    assert.equal(JSON.parse(await readFile(restartEndpoint, 'utf8')).pid, oldDesktopPid);
    await reopened.keyboard.insertText('Restart example approve');
    await reopened.keyboard.press('Enter');
    assert.equal((await waitForFile(restartDialog, ({ reason }) => reason === 'approve')).finalReplySaved, true);
    const replacement = await waitForFile(restartEndpoint, ({ pid }) => pid !== oldDesktopPid);
    relaunchedPid = replacement.pid;
    const replacementReply = await fetch(`http://127.0.0.1:${replacement.port}/restart`, { method: 'POST' });
    assert.equal(replacementReply.status, 403, 'The replacement Electron process serves the same profile');
    assert.equal((await resumedLead()).pid, newLead.pid, 'Approved app restart does not replace Pi');
  } finally {
    if (relaunchedPid) {
      try { process.kill(relaunchedPid, 'SIGTERM'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
    }
    try { await desktop?.close(); }
    finally {
      try { if (coreStarted) await hc('server', 'stop', '--json'); }
      finally { await rm(scratch, { recursive: true, force: true }); }
    }
  }
});

test('MCP Apps open for Pi and detached subagents; attached subagents also get previews, Browser, history and drafts', { timeout: 60_000, skip: !hcBinary || !piBinary || !adapterSource }, async () => {
  const scratch = await mkdtemp(path.join('/tmp', 'ws-mcp-apps-'));
  const root = path.join(scratch, 'workspace');
  const piHome = path.join(scratch, 'pi-home');
  const wrapper = path.join(scratch, 'pi-fixture');
  const browser = path.join(scratch, 'fixture-browser');
  const launchLog = path.join(scratch, 'browser-launched');
  const releaseChild = path.join(scratch, 'release-child');
  const workerTools = path.join(scratch, 'worker-tools.json');
  const workerSite = createHttpServer((_request, response) => response.writeHead(200, { 'content-type': 'text/html' })
    .end('<title>Worker Browser fixture</title><h1>Worker opened this page</h1>'));
  const env = { ...process.env, HC_SESSION: path.basename(scratch), XDG_RUNTIME_DIR: path.join(scratch, 'run') };
  for (const key of ['HC_SOCKET', 'HC_TERMINAL_ID', 'MCP_UI_VIEWER']) delete env[key];
  for (const key of ['CONFIG', 'DATA', 'STATE', 'CACHE']) env[`XDG_${key}_HOME`] = path.join(scratch, key.toLowerCase());
  const hc = async (...args) => JSON.parse((await exec(hcBinary, args, { env, timeout: 8000 })).stdout);
  const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
  let desktop;
  let coreStarted = false;
  try {
    await new Promise((resolve, reject) => workerSite.listen(0, '127.0.0.1', resolve).once('error', reject));
    const workerUrl = `http://127.0.0.1:${workerSite.address().port}`;
    await Promise.all([createFixture(root), mkdir(piHome), mkdir(env.XDG_RUNTIME_DIR, { mode: 0o700 })]);
    const settingsFile = path.join(root, '.the-workspace/settings.json');
    const settings = JSON.parse(await readFile(settingsFile, 'utf8'));
    await writeFile(settingsFile, JSON.stringify({ ...settings, app: { ...settings.app, mcpApps: {
      ignoredApps: ['charts/ignored_chart'], deferredApps: ['charts/deferred_chart'],
    } } }));
    await writeFile(path.join(piHome, 'settings.json'), JSON.stringify({ packages: [adapterSource], extensions: ['-builtin:mcp'], compaction: { keepRecentTokens: 0 } }));
    await writeFile(path.join(piHome, 'mcp-adapter.json'), JSON.stringify({ mcpServers: { charts: {
      command: process.execPath, args: [path.join(__dirname, 'fixtures', 'mcp-app-server.mjs')],
    } } }));
    const fixture = path.join(scratch, 'fixture.ts');
    await writeFile(fixture, `
      import { existsSync, writeFileSync } from 'node:fs';
      import * as ai from '@earendil-works/pi-ai';
      const { createAssistantMessageEventStream } = ai;
      export default function (pi) {
        pi.registerCommand('fixture-question', { handler: async (state) => {
          writeFileSync(${JSON.stringify(workerTools)}, JSON.stringify(pi.getAllTools().map(({ name }) => name)));
          pi.events.emit('rpiv:ask-user:blocked', { toolCallId: 'worker-fixture-question', active: state === 'open' });
        } });
        async function chart(label) {
          const tool = label === 'Slow' ? 'slow_chart' : label === 'Ignored data' ? 'ignored_chart'
            : label.startsWith('Deferred ') ? 'deferred_chart' : 'chart';
          const request = { version: 1, server: 'charts', tool, args: { label } };
          pi.events.emit('pi-mcp-adapter:runtime-tool-call:v1', request);
          return await request.result;
        }
        pi.registerCommand('fixture-chart', { handler: async (label, ctx) => {
          const outcome = await chart(label);
          ctx.ui.notify(outcome?.ok ? JSON.stringify(outcome.result.content.map(block => block.text)).replace(/http:\\/\\/[^ ]+/g, '[local URL]') : String(outcome?.error ?? 'Adapter unavailable'));
        } });
        pi.registerTool({ name: 'fixture_chart', label: 'Fixture chart', description: 'Open a chart', parameters: { type: 'object' },
          async execute() {
            const outcome = await chart('Worker');
            return { content: [{ type: 'text', text: outcome?.ok ? 'Chart tool completed' : String(outcome?.error ?? 'Adapter unavailable') }] };
          } });
        pi.on('session_before_compact', ({ preparation }) => ({ compaction: {
          summary: 'Worker compaction fixture', firstKeptEntryId: preparation.firstKeptEntryId, tokensBefore: preparation.tokensBefore,
        } }));
        pi.on('agent_start', () => process.stdout.write('\\x1b]7501;state=working\\x07'));
        pi.on('agent_settled', () => process.stdout.write('\\x1b]7501;state=done\\x07'));
        const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
        pi.registerProvider('fixture', {
          baseUrl: 'http://127.0.0.1', apiKey: 'fixture', api: 'fixture-mcp-app',
          models: [{ id: 'offline-test', name: 'Offline Test', reasoning: false, input: ['text'], cost, contextWindow: 32000, maxTokens: 2048 }],
          streamSimple(model, context) {
            const stream = createAssistantMessageEventStream();
            const finish = (content, stopReason) => {
              const message = { role: 'assistant', content: [content], stopReason, timestamp: Date.now(), api: model.api, provider: model.provider, model: model.id,
                usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { ...cost, total: 0 } } };
              stream.push({ type: 'start', partial: { ...message, content: [] } });
              if (stopReason === 'toolUse') stream.push({ type: 'toolcall_end', contentIndex: 0, toolCall: content, partial: message });
              else stream.push({ type: 'text_end', contentIndex: 0, content: content.text, partial: message });
              stream.push({ type: 'done', reason: stopReason, message });
              stream.end(message);
            };
            const child = Boolean(process.env.WORKSPACE_DELEGATION_ID);
            const user = JSON.stringify(context.messages.findLast(({ role }) => role === 'user')?.content ?? '');
            if (child && user.includes('Open worker browser')) {
              const id = 'worker-browser';
              const tools = ai.getCurrentTools?.(context.messages) ?? context.tools ?? [];
              if (!tools.some(tool => tool.name === 'workspace_browser') && tools.some(tool => tool.name === 'tool_search')
                && !context.messages.some(message => message.toolCallId === 'worker-search')) {
                finish({ type: 'toolCall', id: 'worker-search', name: 'tool_search', arguments: { query: 'workspace_browser', limit: 1 } }, 'toolUse');
                return stream;
              }
              if (context.messages.some(({ toolCallId }) => toolCallId === id)) finish({ type: 'text', text: 'The browser tool returned' }, 'stop');
              else finish({ type: 'toolCall', id, name: 'workspace_browser', arguments: { action: 'open', url: ${JSON.stringify(workerUrl)} } }, 'toolUse');
              return stream;
            }
            const call = child ? 'child-chart' : 'delegate-chart';
            if (context.messages.some(({ toolCallId }) => toolCallId === call)) finish({ type: 'text', text: 'Chart ready' }, 'stop');
            else if (!child) finish({ type: 'toolCall', id: call, name: 'workspace_delegate', arguments: { mode: 'spawn', name: 'Chart worker', task: 'Open the fixture chart' } }, 'toolUse');
            else {
              const timer = setInterval(() => {
                if (!existsSync(${JSON.stringify(releaseChild)})) return;
                clearInterval(timer);
                finish({ type: 'toolCall', id: call, name: 'fixture_chart', arguments: {} }, 'toolUse');
              }, 25);
            }
            return stream;
          },
        });
      }`);
    await writeFile(browser, `#!/bin/sh\ntouch ${quote(launchLog)}\n`, { mode: 0o700 });
    await writeFile(wrapper, `#!/bin/sh\nexport PI_CODING_AGENT_DIR=${quote(piHome)} BROWSER=${quote(browser)}\nexec ${quote(piBinary)} --offline --no-approve --model fixture/offline-test --no-skills --no-prompt-templates -e ${quote(fixture)} "$@"\n`, { mode: 0o700 });
    const core = await hc('server', 'start', '--json');
    coreStarted = true;
    assert.equal(core.live, 0);
    desktop = await launchDesktop(path.join(scratch, 'profile'), { ...env, WORKSPACE_HC_BIN: hcBinary, WORKSPACE_PI_BIN: wrapper });
    await desktop.evaluate(({ dialog, shell }, fixture) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [fixture] });
      globalThis.mcpExternalLinks = [];
      shell.openExternal = async href => { globalThis.mcpExternalLinks.push(href); };
    }, root);
    const page = await desktop.firstWindow();
    page.setDefaultTimeout(6500);
    await openWorkspaceFromMenu(desktop);
    await page.getByRole('button', { name: /^First task/ }).click();
    const zones = page.getByRole('region', { name: 'Zone', exact: true });
    const input = zones.first().locator('[data-terminal-input]');
    await zones.first().getByRole('button', { name: 'Split side by side' }).click();
    const right = zones.nth(1);
    await right.getByRole('button', { name: 'Briefing', exact: true }).click();
    const briefing = right.getByRole('tab', { name: 'Briefing', exact: true });
    await briefing.waitFor();
    await zones.first().locator('.xterm-rows').getByText('MCP: 1 server enabled', { exact: false }).waitFor();
    async function chart(label) {
      await input.focus();
      await page.keyboard.insertText(`/fixture-chart ${label}`);
      await page.keyboard.press('Enter');
    }
    const module = right.getByRole('region', { name: 'MCP Apps', exact: true });
    const rows = zones.first().locator('.xterm-rows');
    await page.evaluate(() => {
      document.documentElement.dataset.theme = 'dark';
      globalThis.sawMcpApp = false;
      globalThis.mcpPolicyObserver = new MutationObserver(records => {
        const selector = 'section[aria-label="MCP Apps"]';
        for (const { addedNodes } of records) for (const node of addedNodes) {
          if (node instanceof Element && (node.matches(selector) || node.querySelector(selector))) globalThis.sawMcpApp = true;
        }
      });
      globalThis.mcpPolicyObserver.observe(document.body, { childList: true, subtree: true });
    });
    for (const label of ['Ignored data', 'Deferred data']) {
      await chart(label);
      await rows.getByText(`Result ${label}`, { exact: false }).waitFor();
      assert.equal(await module.count(), 0);
      assert.equal(await input.evaluate(el => document.activeElement === el), true);
    }
    assert.equal(await page.evaluate(() => {
      globalThis.mcpPolicyObserver.disconnect();
      return globalThis.sawMcpApp;
    }), false, 'Desktop display rules never mount ignored or immediately dismissed views');
    await chart('Deferred chart');
    const deferredHost = module.frameLocator('iframe[title="charts · deferred_chart"]');
    await deferredHost.frameLocator('#mcp-app').frameLocator('#mcp-app').getByText('Result Deferred chart', { exact: true }).waitFor();
    await module.getByRole('button', { name: 'Close MCP App 1: charts · deferred_chart' }).click();
    await module.waitFor({ state: 'hidden' });
    await chart('Data only');
    await module.waitFor();
    assert.equal(await input.evaluate(el => document.activeElement === el), true, 'Opening a view keeps Pi focused');
    await module.waitFor({ state: 'hidden' });
    await zones.first().locator('.xterm-rows').getByText('Result Data only', { exact: false }).waitFor();
    assert.equal(await input.evaluate(el => document.activeElement === el), true, 'A server-requested close keeps Pi focused');
    await chart('Alpha');
    try { await module.waitFor(); } catch (error) {
      throw new Error(`MCP App did not open. Pi terminal:\n${await zones.first().locator('.xterm-rows').innerText()}`, { cause: error });
    }
    assert.equal(await zones.count(), 2);
    assert.equal(await briefing.count(), 1);
    assert.equal(await input.evaluate((el) => document.activeElement === el), true);
    const host = (index) => module.frameLocator('iframe[title="charts · chart"]').nth(index);
    const appFrame = (index) => host(index).frameLocator('#mcp-app').frameLocator('#mcp-app');
    const first = appFrame(0);
    await first.getByText('Result Alpha', { exact: true }).waitFor();
    assert.deepEqual(await first.locator('body').evaluate(() => window.fixtureDisplayContext), {
      displayMode: 'inline', availableDisplayModes: ['inline'],
    });
    for (const mode of ['fullscreen', 'pip']) {
      assert.equal(await first.locator('body').evaluate((_, requestedMode) => window.requestFixtureDisplayMode(requestedMode), mode), 'inline');
    }
    assert.equal(await zones.count(), 2);
    await host(0).getByText('Tool result received', { exact: true }).waitFor();
    await host(0).getByRole('button', { name: 'Back to Pi' }).click();
    await page.waitForFunction(() => document.activeElement?.matches('[data-terminal-input]'));
    assert.equal(await input.evaluate((el) => document.activeElement === el), true);
    assert.equal(await first.locator('body').evaluate(() => typeof window.workspace), 'undefined');
    await first.getByRole('textbox', { name: 'Local state' }).fill('keep Alpha state');
    await first.locator('html[data-host-theme="dark"]').waitFor({ state: 'attached' });
    await host(0).locator('html[data-theme="dark"]').waitFor({ state: 'attached' });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    await first.locator('html[data-host-theme="light"]').waitFor({ state: 'attached' });
    await host(0).locator('html[data-theme="light"]').waitFor({ state: 'attached' });
    assert.equal(await first.getByRole('textbox', { name: 'Local state' }).inputValue(), 'keep Alpha state');

    const link = first.getByRole('button', { name: 'Open link', exact: true });
    const linkResult = first.locator('#link-result');
    const external = `${workerUrl}/external`;
    const externalLinks = () => desktop.evaluate(() => globalThis.mcpExternalLinks);
    assert.equal(await link.evaluate((_, url) => window.requestFixtureLink(url), external), false, 'An app script cannot open a link without a user gesture');
    await link.evaluate(button => { button.dataset.url = 'file:///etc/hosts'; });
    await link.click();
    await first.getByText('Link blocked', { exact: true }).waitFor();
    assert.deepEqual(await externalLinks(), []);
    await link.evaluate((button, url) => { button.dataset.url = url; }, external);
    await link.click();
    await first.getByText('Link opened', { exact: true }).waitFor();
    assert.deepEqual(await externalLinks(), [external]);
    assert.equal(await link.evaluate((_, url) => window.requestFixtureLink(url), external), false, 'The same click cannot open another link');
    await linkResult.evaluate(result => { result.textContent = ''; });
    const internal = `${workerUrl}/unshared`;
    await link.evaluate((button, url) => { button.dataset.url = url; }, internal);
    await link.click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] });
    const browserPanel = page.getByRole('region', { name: 'Workspace Browser', exact: true })
      .filter({ has: page.getByRole('button', { name: 'Share with Pi', exact: true }) });
    const address = browserPanel.getByRole('combobox', { name: 'Browser address' });
    async function waitForAddress(url) {
      await address.and(page.locator(`input[value=${JSON.stringify(url)}]`)).waitFor();
    }
    await waitForAddress(internal);
    assert.deepEqual(await externalLinks(), [external]);
    await page.getByRole('button', { name: 'Close Worker Browser fixture', exact: true }).click();
    const anchor = first.getByRole('link', { name: 'Issue link' });
    const anchorUrl = `${workerUrl}/anchor`;
    await anchor.evaluate((el, href) => { el.href = href; }, anchorUrl);
    await anchor.click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] });
    await waitForAddress(anchorUrl);
    assert.deepEqual(await externalLinks(), [external]);
    await page.getByRole('button', { name: 'Close Worker Browser fixture', exact: true }).click();
    await chart('Beta');
    const secondChoice = module.getByRole('tab', { name: '2. charts · chart', exact: true });
    await secondChoice.waitFor();
    assert.equal(await secondChoice.getAttribute('aria-selected'), 'false');
    assert.equal(await page.getByRole('tab', { name: 'MCP Apps', exact: true }).count(), 1);
    assert.equal(await input.evaluate((el) => document.activeElement === el), true);
    await first.getByText('Result Alpha', { exact: true }).waitFor();
    await secondChoice.click();
    const second = appFrame(1);
    // Beta does not return until its own app has called the details tool.
    await second.getByText('Waiting for data', { exact: true }).waitFor();
    await host(1).getByText('Waiting for tool result…', { exact: true }).waitFor();
    assert.equal(await host(1).getByRole('button', { name: 'Back to Pi' }).count(), 0);
    await second.getByRole('button', { name: 'Load details' }).click();
    await host(1).getByRole('button', { name: 'Allow', exact: true }).waitFor();
    assert.equal(await second.getByText('Details loaded', { exact: true }).count(), 0);
    await host(1).getByRole('button', { name: 'Allow', exact: true }).click();
    await second.getByText('Details loaded', { exact: true }).waitFor();
    await second.getByText('Result Beta', { exact: true }).waitFor();
    const teardownMessage = (phase, label) => page.waitForEvent('console', {
      predicate: (msg) => msg.text() === `Fixture teardown ${phase}: Result ${label}`,
    });
    await Promise.all([teardownMessage('acknowledged', 'Beta'), module.getByRole('button', { name: /^Close MCP App 2:/ }).click()]);
    await secondChoice.waitFor({ state: 'detached' });
    assert.equal(await first.getByRole('textbox', { name: 'Local state' }).inputValue(), 'keep Alpha state');

    await chart('Slow');
    const slowChoice = module.getByRole('tab', { name: '2. charts · slow_chart', exact: true });
    await slowChoice.click();
    const slowHost = module.frameLocator('iframe[title="charts · slow_chart"]');
    const slowApp = slowHost.frameLocator('#mcp-app').frameLocator('#mcp-app');
    await slowHost.getByRole('button', { name: 'Back to Pi' }).waitFor();
    await slowHost.getByText('MCP App not ready', { exact: true }).waitFor({ timeout: 10_000 });
    await slowHost.getByText('The app did not initialize in time.', { exact: false }).waitFor();
    await slowApp.locator('body').evaluate(() => window.startFixtureApp());
    await slowApp.getByText('Result Slow', { exact: true }).waitFor();
    await slowHost.getByText('Tool result received', { exact: true }).waitFor();
    assert.equal(await slowHost.getByText('The app did not initialize in time.', { exact: false }).isVisible(), false);
    await module.getByRole('button', { name: /^Close MCP App 2:/ }).click();
    await slowChoice.waitFor({ state: 'detached' });

    await chart('Error');
    await secondChoice.click();
    await host(1).getByText('Tool failed — see Pi for details', { exact: true }).waitFor();
    await host(1).getByRole('button', { name: 'Back to Pi' }).waitFor();
    await module.getByRole('button', { name: /^Close MCP App 2:/ }).click();
    await secondChoice.waitFor({ state: 'detached' });

    await chart('Gamma');
    await secondChoice.click();
    await appFrame(1).getByText('Result Gamma', { exact: true }).waitFor();
    await Promise.all([
      teardownMessage('acknowledged', 'Alpha'), teardownMessage('requested', 'Gamma'),
      right.getByRole('button', { name: 'Close MCP Apps', exact: true }).click(),
    ]);
    await module.waitFor({ state: 'detached' });
    assert.equal(await briefing.count(), 1);

    await input.focus();
    await page.keyboard.insertText('Delegate a fixture chart');
    await page.keyboard.press('Enter');
    const child = zones.first().getByRole('tab', { name: 'Chart worker', exact: true });
    await child.waitFor();
    assert.equal(await child.getAttribute('aria-selected'), 'false');
    await selectDetachMenuItem(desktop, child, { pi: 'either' });
    await input.focus();
    await writeFile(releaseChild, 'open');
    const childApp = right.getByRole('tab', { name: 'MCP Apps · Chart worker', exact: true });
    await childApp.waitFor();
    await module.waitFor();
    await appFrame(0).getByText('Result Worker', { exact: true }).waitFor();
    assert.equal(await child.count(), 0);
    assert.equal(await input.evaluate((el) => document.activeElement === el), true);
    const foreignTaskApps = await page.evaluate((root) => window.workspace.getSubagentMcpApps(root, 'second'), await realpath(root));
    assert.deepEqual(foreignTaskApps, []);
    await host(0).getByRole('button', { name: 'Back to Pi' }).click();
    await child.waitFor();
    assert.equal(await child.getAttribute('aria-selected'), 'true');
    await Promise.all([teardownMessage('acknowledged', 'Worker'), module.getByRole('button', { name: /^Close MCP App 1:/ }).click()]);
    await childApp.waitFor({ state: 'detached' });
    await assert.rejects(readFile(launchLog), { code: 'ENOENT' });

    const worker = zones.first().getByRole('tabpanel');
    const workerInput = worker.locator('[data-terminal-input]');
    const workerRows = worker.locator('.xterm-rows');
    await workerRows.getByText('Chart ready', { exact: true }).waitFor();
    await clickTerminalLink(page, worker, '[ Open in Workspace ]');
    const preview = right.getByRole('article', { name: 'Pi response' });
    await preview.getByText('Chart ready', { exact: true }).waitFor();
    const previewTab = right.getByRole('tab', { name: 'Pi response', exact: true });
    await previewTab.waitFor();

    async function workerCommand(text) {
      await workerInput.focus();
      await page.keyboard.insertText(text);
      await page.keyboard.press('Enter');
    }
    await workerCommand('Open worker browser');
    await right.getByRole('tab', { name: 'Worker Browser fixture', exact: true }).waitFor();
    await right.getByRole('button', { name: 'Stop sharing' }).waitFor();
    await workerRows.getByText('The browser tool returned', { exact: true }).waitFor();
    await workerCommand('/compact');
    const historyButton = zones.first().getByRole('button', { name: 'Open full conversation history' });
    await historyButton.waitFor();
    await historyButton.click();
    await right.getByRole('region', { name: 'Pi conversation history' }).getByText('Chart ready', { exact: true }).waitFor();

    await workerCommand('/fixture-question open');
    const question = child.getByText('Question awaiting an answer', { exact: true });
    await question.waitFor();
    const toolNames = JSON.parse(await readFile(workerTools, 'utf8'));
    for (const name of ['workspace_browser', 'workspace_notify', 'workspace_inbox_add', 'app_restart']) assert.ok(toolNames.includes(name), `${name} is missing from the worker`);
    assert.ok(!toolNames.includes('workspace_delegate'), 'Workers cannot start another delegation');
    await workerCommand('/fixture-question close');
    await question.waitFor({ state: 'detached' });

    await previewTab.click();
    await preview.getByText('Chart ready', { exact: true }).click();
    await right.getByRole('button', { name: 'Add selection to Pi draft' }).click();
    await page.getByRole('dialog', { name: 'Choose Pi draft' }).getByRole('button', { name: /^Chart worker/ }).click();
    await workerRows.getByText(/\[Text note\]/).waitFor();
    assert.equal(await workerInput.evaluate((el) => document.activeElement === el), true);
    const notifications = await desktop.evaluate(() => globalThis.deliveredNotifications);
    assert.ok(notifications.some(({ title }) => title === 'Chart worker finished its turn'));
  } finally {
    try { await desktop?.close(); }
    finally {
      try { if (coreStarted) await hc('server', 'stop', '--json'); }
      finally {
        await new Promise(resolve => workerSite.close(resolve));
        await rm(scratch, { recursive: true, force: true });
      }
    }
  }
});

test('Pi alerts, saved conversations and authorized peer follow-ups work in Workspace', { timeout: 65_000, skip: !hcBinary || !piBinary || process.platform === 'win32' }, async () => {
  const scratch = await mkdtemp('/tmp/ws-alerts-');
  const root = await realpath(scratch).then(dir => path.join(dir, 'workspace'));
  const profile = path.join(scratch, 'profile');
  const extension = path.join(scratch, 'fixture.ts');
  const wrapper = path.join(scratch, 'pi-fixture');
  const env = { ...process.env, HC_SESSION: path.basename(scratch), XDG_RUNTIME_DIR: path.join(scratch, 'run'), HC_DRAFT_MS: '0' };
  for (const key of ['HC_SOCKET', 'HC_TERMINAL_ID']) delete env[key];
  for (const key of ['CONFIG', 'DATA', 'STATE', 'CACHE']) env[`XDG_${key}_HOME`] = path.join(scratch, key.toLowerCase());
  const hc = async (...args) => JSON.parse((await exec(hcBinary, args, { env, timeout: 8000 })).stdout);
  const quote = value => `'${value.replaceAll("'", "'\\''")}'`;
  let desktop;
  let coreStarted = false;
  try {
    await Promise.all([createFixture(root), mkdir(env.XDG_RUNTIME_DIR, { mode: 0o700 })]);
    await writeFile(extension, `
      import { writeFileSync } from 'node:fs';
      import { join } from 'node:path';
      import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
      export default function(pi) {
        pi.on('tool_result', event => {
          if (event.toolName === 'workspace_resume_pi') {
            writeFileSync(join(${JSON.stringify(scratch)}, event.toolCallId + '.json'), JSON.stringify(event));
          }
        });
        const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
        pi.registerProvider('fixture', {
          baseUrl: 'http://127.0.0.1', apiKey: 'fixture', api: 'fixture-alerts',
          models: [{ id: 'offline-test', name: 'Offline Test', reasoning: false, input: ['text'], cost, contextWindow: 32000, maxTokens: 2048 }],
          streamSimple(model, context) {
            const stream = createAssistantMessageEventStream();
            const messages = JSON.stringify(context.messages);
            const received = process.cwd().endsWith('/first') && messages.includes('Resume fixture peer request');
            const user = context.messages.findLast(({ role }) => role === 'user');
            const { id, tool = 'workspace_notify', ...args } = received ? { id: 'peer-received' }
              : JSON.parse(typeof user.content === 'string' ? user.content : user.content[0].text);
            const replied = received || context.messages.some(({ toolCallId }) => toolCallId === id);
            const answer = received && messages.includes('Alert fixture done add-case') ? 'Original conversation received the follow-up' : 'Alert fixture done ' + id;
            const content = replied ? [{ type: 'text', text: answer }] : [{ type: 'toolCall', id, name: tool, arguments: args }];
            const stopReason = replied ? 'stop' : 'toolUse';
            const message = { role: 'assistant', content, stopReason, timestamp: Date.now(), api: model.api, provider: model.provider, model: model.id,
              usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { ...cost, total: 0 } } };
            stream.push({ type: 'start', partial: { ...message, content: [] } });
            if (replied) {
              stream.push({ type: 'text_start', contentIndex: 0, partial: { ...message, content: [{ type: 'text', text: '' }] } });
              stream.push({ type: 'text_delta', contentIndex: 0, delta: content[0].text, partial: message });
              stream.push({ type: 'text_end', contentIndex: 0, content: content[0].text, partial: message });
            } else {
              stream.push({ type: 'toolcall_start', contentIndex: 0, partial: message });
              stream.push({ type: 'toolcall_end', contentIndex: 0, toolCall: content[0], partial: message });
            }
            stream.push({ type: 'done', reason: stopReason, message });
            stream.end(message);
            return stream;
          },
        });
      }
    `);
    await writeFile(wrapper, `#!/bin/sh\nexport PI_CODING_AGENT_DIR=${quote(await offlinePiHome(scratch))}\nexec ${quote(piBinary)} --offline --no-approve --no-extensions --no-skills --no-prompt-templates --model fixture/offline-test -e ${quote(extension)} "$@"\n`, { mode: 0o700 });
    const core = await hc('server', 'start', '--json');
    coreStarted = true;
    assert.equal(core.live, 0);
    desktop = await launchDesktop(profile, { ...env, WORKSPACE_HC_BIN: hcBinary, WORKSPACE_PI_BIN: wrapper });
    await desktop.evaluate(({ BrowserWindow, dialog, Notification, shell }, root) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
      globalThis.criticalSounds = [];
      globalThis.alertForeground = true;
      globalThis.nativeAlerts = [];
      shell.beep = () => { globalThis.criticalSounds.push('beep'); };
      const processes = process.getBuiltinModule('node:child_process');
      const execFile = processes.execFile;
      processes.execFile = function (file, args, options, callback) {
        if (file !== '/usr/bin/afplay') return execFile.apply(this, arguments);
        globalThis.criticalSounds.push(args[0]);
        callback(null, '', '');
      };
      BrowserWindow.getAllWindows()[0].isFocused = () => globalThis.alertForeground;
      const show = Notification.prototype.show;
      Notification.prototype.show = function () {
        show.call(this);
        if (!this.title.endsWith(' finished its turn')) globalThis.nativeAlerts.push(this);
      };
    }, root);
    const page = await desktop.firstWindow();
    page.setDefaultTimeout(6500);
    await openWorkspaceFromMenu(desktop);
    await page.getByRole('button', { name: /^First task/ }).click();
    const zone = page.getByRole('region', { name: 'Zone', exact: true });
    const terminalTab = zone.getByRole('tab', { name: 'first', exact: true });
    await zone.locator('.xterm-rows').getByText('offline-test', { exact: false }).waitFor();
    const running = async () => (await hc('ls', '--json')).terminals.filter(({ state }) => state === 'live');
    const [source] = await running();
    const dashboard = page.getByRole('tab', { name: 'The Workspace', exact: true });
    const first = page.getByRole('tab', { name: /^First task/ });
    const bell = page.getByRole('button', { name: /^Agent alerts/ });
    const panel = page.getByRole('region', { name: 'Agent alerts' });
    const go = page.getByRole('button', { name: 'Go to source' });
    let serial = 0;
    async function report(args, count) {
      const id = `alert-${++serial}`;
      try {
        await hc('send', '--wait', '--timeout', '5', '--json', source.address, JSON.stringify({ id, ...args }));
        await page.waitForFunction(async ({ root, title, count }) => (await window.workspace.getPiAlerts(root)).alerts
          .some(alert => alert.title === title && alert.count === count), { root, title: args.title, count }, { timeout: 5000 });
      } catch (error) {
        const output = await exec(hcBinary, ['read', source.address], { env, timeout: 3000 });
        throw new Error(`Alert did not reach Workspace: ${output.stdout}`, { cause: error });
      }
    }
    await dashboard.click();
    const rollout = { title: 'Rollout stalled', message: '3 of 5 replicas are ready.', key: 'rollout' };
    await report(rollout, 1);
    assert.equal(await go.count(), 0, 'Info does not show a banner');
    assert.equal(await bell.getAttribute('aria-label'), 'Agent alerts (1 unread)');
    await assertTitlebarCount(bell, 1);
    assert.equal(await bell.getAttribute('data-severity'), 'info');
    const bellIcon = bell.locator('svg');
    assert.equal(await bellIcon.getAttribute('fill'), 'currentColor');
    assert.equal(await bellIcon.evaluate(el => getComputedStyle(el).animationName), 'alert-bell-sway');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await bellIcon.evaluate(el => getComputedStyle(el).animationName), 'none');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    assert.equal(await bell.evaluate(el => getComputedStyle(el).borderTopWidth), '0px');
    const dashboardPanel = page.getByRole('tabpanel', { name: 'The Workspace', exact: true }).first();
    const beforeMenu = await dashboardPanel.boundingBox();
    await bell.click();
    const infoRow = panel.getByRole('button', { name: /Rollout stalled/ });
    await infoRow.locator('svg.lucide-info').waitFor();
    assert.equal((await page.getByRole('dialog', { name: 'Agent alerts' }).boundingBox()).width, 500);
    assert.equal(await infoRow.getAttribute('data-unread'), 'true');
    const unreadBackground = await infoRow.evaluate(el => getComputedStyle(el).backgroundColor);
    const menuHeader = await panel.locator('header').boundingBox();
    assert.ok((await infoRow.boundingBox()).y - (menuHeader.y + menuHeader.height) >= 6, 'The first message is separated from the header');
    assert.deepEqual(await dashboardPanel.boundingBox(), beforeMenu, 'The bell opens a menu without moving the layout');
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'hidden' });
    await page.clock.install();
    await report({ ...rollout, level: 'warning' }, 2);
    const warning = page.locator('[data-alert-banner="warning"]');
    await go.waitFor();
    assert.equal(await dashboard.getAttribute('aria-selected'), 'true', 'Showing an alert does not change screens');
    assert.equal(await bell.getAttribute('aria-label'), 'Agent alerts (1 unread)');
    assert.equal(await bell.getAttribute('data-severity'), 'warning');
    assert.equal(await bell.locator('.titlebar-shortcut-count').textContent(), '1');
    assert.notEqual(await warning.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
    await bell.click();
    await panel.locator('svg.lucide-triangle-alert').waitFor();
    await panel.getByText('2 reports', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await warning.waitFor({ state: 'visible' });
    // Exercise the previous eight-second timeout without slowing the smoke test.
    await page.clock.fastForward(9000);
    await warning.waitFor({ state: 'visible' });
    await go.click();
    await terminalTab.waitFor();
    assert.equal(await first.getAttribute('aria-selected'), 'true');
    await selectDetachMenuItem(desktop, terminalTab);
    await dashboard.click();
    await report({ ...rollout, level: 'warning', message: 'Still waiting on 2 replicas.' }, 3);
    assert.equal(await go.count(), 0, 'A repeat updates the list without another banner');
    assert.equal(await bell.getAttribute('aria-label'), 'Agent alerts');
    await report({ ...rollout, level: 'critical' }, 4);
    await go.waitFor();
    assert.equal(await bell.getAttribute('data-severity'), 'critical');
    const criticalBanner = page.locator('[data-alert-banner="critical"]');
    await criticalBanner.waitFor();
    if (process.platform === 'darwin') {
      assert.deepEqual(await desktop.evaluate(() => globalThis.criticalSounds), ['/System/Library/Sounds/Funk.aiff']);
    } else {
      assert.ok((await desktop.evaluate(() => globalThis.criticalSounds)).includes('beep'));
    }
    await report({ title: 'Another warning', message: 'Keep the critical banner visible.', level: 'warning' }, 1);
    await report({ title: 'Another info', message: 'This also counts as unread.' }, 1);
    assert.equal(await bell.locator('.titlebar-shortcut-count').textContent(), '3', 'Unread info, warning and critical each count once');
    const initialTheme = await page.locator('html').getAttribute('data-theme');
    await bell.click();
    const flame = panel.locator('svg.lucide-flame');
    const triangle = panel.locator('svg.lucide-triangle-alert');
    await flame.waitFor();
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      assert.equal(await flame.evaluate(el => getComputedStyle(el).fill),
        await criticalBanner.evaluate(el => getComputedStyle(el).borderBottomColor), `Critical fill matches the border in ${theme} mode`);
      if (theme === 'light') {
        assert.equal(await triangle.evaluate(el => getComputedStyle(el).stroke),
          await warning.evaluate(el => getComputedStyle(el).borderBottomColor), 'The warning icon matches the light banner border');
      }
    }
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, initialTheme);
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'hidden' });
    await page.locator('[data-alert-banner="warning"]').getByRole('button', { name: 'Dismiss alert banner' }).click();
    assert.equal(await bell.getAttribute('data-severity'), 'critical');
    await go.click();
    await zone.getByRole('button', { name: 'End session' }).waitFor();
    assert.deepEqual((await running()).map(({ address, pid }) => [address, pid]), [[source.address, source.pid]], 'Recover the same process');
    assert.equal(await bell.getAttribute('data-severity'), 'warning', 'The read critical alert no longer colors the bell');
    await bell.click();
    const retainedCritical = panel.getByRole('button', { name: /Rollout stalled/ });
    await retainedCritical.locator('svg.lucide-flame').waitFor();
    await panel.getByRole('button', { name: 'Mark all as read' }).click();
    await page.getByRole('button', { name: 'Agent alerts', exact: true }).waitFor();
    assert.equal(await bell.getAttribute('data-severity'), null);
    assert.equal(await bellIcon.getAttribute('fill'), 'none');
    assert.equal(await bellIcon.evaluate(el => getComputedStyle(el).animationName), 'none');
    const readInfo = panel.getByRole('button', { name: /Another info/ });
    assert.equal(await readInfo.getAttribute('data-unread'), 'false');
    assert.notEqual(await readInfo.evaluate(el => getComputedStyle(el).backgroundColor), unreadBackground);
    await page.keyboard.press('Escape');
    await dashboard.click();
    await desktop.evaluate(() => { globalThis.alertForeground = false; });
    await report({ title: 'Background alert', message: 'Check the rollout.', level: 'warning' }, 1);
    assert.equal(await go.count(), 0);
    assert.deepEqual(await desktop.evaluate(() => globalThis.nativeAlerts.map(alert => ({ title: alert.title, silent: alert.silent }))), [{ title: 'Background alert', silent: true }]);
    await desktop.evaluate(() => globalThis.nativeAlerts[0].emit('click'));
    await terminalTab.waitFor();
    assert.equal(await first.getAttribute('aria-selected'), 'true', 'The native notification opens its source');
    await selectDetachMenuItem(desktop, terminalTab);
    await dashboard.click();
    const title = 'Verify the next rollout';
    const note = 'Compare with Tuesday’s baseline.';
    const url = 'https://example.invalid/rollout';
    const deadline = '2030-01-02T10:00:00+01:00';
    await hc('send', '--wait', '--timeout', '5', '--json', source.address,
      JSON.stringify({ id: 'add-case', tool: 'workspace_inbox_add', title, note, url, deadline }));
    const findCase = payload => window.workspace.getInbox(payload.root).then(({ items }) => items.find(item => item.title === payload.title));
    await page.waitForFunction(findCase, { root, title });
    const saved = await page.evaluate(findCase, { root, title });
    assert.equal(saved.taskId, 'first', 'The app derives task identity from the detached Pi session');
    assert.equal(saved.note, note);
    assert.deepEqual(saved.editable, { url });
    assert.equal(saved.deadlineAt, Date.parse(deadline));
    assert.equal(await dashboard.getAttribute('aria-selected'), 'true', 'Adding an Inbox case does not navigate');
    await page.getByRole('button', { name: 'Pin Inbox', exact: true }).click();
    await page.getByRole('region', { name: 'Inbox', exact: true }).getByText(note, { exact: true }).waitFor();
    await hc('kill', source.address, '--json');
    await dashboard.click();
    await bell.click();
    await retainedCritical.click();
    await page.getByText(/Opened its task instead/).waitFor();
    await page.getByRole('heading', { name: 'Briefing for first' }).waitFor();
    assert.equal((await running()).length, 0, 'An alert never restarts the source process');
    const inbox = page.getByRole('region', { name: 'Inbox', exact: true });
    const conversationLink = inbox.locator('a[href^="workspace://pi/conversation/"]');
    const originalHref = await conversationLink.getAttribute('href');
    assert.ok(originalHref);
    const resumeLast = async () => {
      await zone.getByRole('button', { name: 'Add module', exact: true }).first().click();
      const picker = page.getByRole('dialog', { name: 'Add module', exact: true });
      await picker.getByRole('button', { name: 'Resume Pi', exact: true }).click();
      const submenu = page.getByRole('dialog', { name: 'Resume Pi', exact: true });
      await submenu.getByRole('button', { name: /^First task.*Current task/ }).click({ timeout: 5000 });
      await picker.waitFor({ state: 'hidden', timeout: 8000 });
    };
    await resumeLast();
    await page.waitForFunction(() => [...document.querySelectorAll('.xterm-rows')].some(el => el.textContent.includes('Alert fixture done add-case')));
    const [resumed] = await running();
    assert.ok(resumed?.address && resumed.address !== source.address, 'The menu resumes the saved conversation in a new Herdr terminal');
    await resumeLast();
    assert.deepEqual((await running()).map(t => t.address), [resumed.address], 'A second selection reuses the live terminal');
    await conversationLink.click();
    assert.equal(await conversationLink.getAttribute('href'), originalHref);

    const userData = await desktop.evaluate(({ BrowserWindow, app }) => {
      BrowserWindow.getAllWindows()[0].isVisible = () => true;
      globalThis.alertForeground = true;
      return app.getPath('userData');
    });
    const hash = value => createHash('sha256').update(value).digest('hex');
    const conversationId = originalHref.split('/').at(-1);
    const statePath = path.join(userData, 'inbox-responses', hash(JSON.stringify([root])), `conversation-${hash(conversationId)}.json`);
    const beforeTurn = JSON.parse(await readFile(statePath, 'utf8'));
    async function expectCompletion(previous, state) {
      const timeout = Date.now() + 5000;
      while (Date.now() < timeout) {
        const record = JSON.parse(await readFile(statePath, 'utf8'));
        if (record.version !== previous.version && record.state === state) return record;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      assert.fail(`Expected Inbox conversation state ${state}; got ${JSON.parse(await readFile(statePath, 'utf8')).state}`);
    }
    async function sendTurn(id) {
      const input = page.getByRole('tabpanel', { name: 'first', exact: true }).locator('[data-terminal-input]');
      await input.focus();
      await page.keyboard.insertText(JSON.stringify({ id, title: id, message: 'Check Inbox attention.' }));
      await page.keyboard.press('Enter');
    }
    await sendTurn('visible-turn');
    const attended = await expectCompletion(beforeTurn, 'attended');
    await conversationLink.waitFor({ state: 'hidden' });
    await desktop.evaluate(() => { globalThis.alertForeground = false; });
    await sendTurn('background-turn');
    const background = await expectCompletion(attended, 'ready');
    await conversationLink.waitFor({ state: 'visible' });
    await desktop.evaluate(() => { globalThis.alertForeground = true; });
    await dashboard.click();
    await hc('send', '--wait', '--timeout', '6', '--json', resumed.address,
      JSON.stringify({ id: 'hidden-turn', title: 'Hidden turn', message: 'Check hidden terminal attention.' }));
    await expectCompletion(background, 'ready');
    await hc('kill', resumed.address, '--json');
    await page.getByRole('button', { name: /^Second task/ }).click();
    const callerPanel = page.getByRole('tabpanel', { name: /^Second task/ });
    await callerPanel.locator('.xterm-rows').getByText('offline-test', { exact: false }).waitFor();
    const [caller] = await running();
    async function requestResume(id, sessionId) {
      await hc('send', '--wait', '--timeout', '6', '--json', caller.address, JSON.stringify({ id, tool: 'workspace_resume_pi', sessionId }));
      const marker = path.join(scratch, `${id}.json`);
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        const reply = await readFile(marker, 'utf8').then(JSON.parse, () => undefined);
        if (reply) return reply;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      assert.fail('The resume tool did not return a result');
    }
    const unknown = await requestResume('resume-unknown', 'not-in-this-workspace');
    assert.equal(unknown.isError, true);
    assert.equal((await running()).length, 1);
    const opened = await requestResume('resume-saved', conversationId);
    assert.equal(opened.isError, false);
    const output = opened.content.map(({ text }) => text).join('\n');
    assert.ok(output.includes(originalHref));
    const reference = output.match(/workspace:\/\/pi\/live\/[a-f0-9]{32}\/(t[a-z0-9]+)/);
    assert.ok(reference);
    assert.notEqual(reference[1], resumed.address);
    await first.and(page.locator('[aria-selected="true"]')).waitFor();
    const reopenedRows = page.getByRole('tabpanel', { name: /^First task/ }).locator('.xterm-rows');
    await reopenedRows.getByText('Alert fixture done hidden-turn', { exact: false }).filter({ visible: true }).waitFor();
    const reopened = await requestResume('resume-live', conversationId);
    assert.equal(reopened.isError, false);
    assert.ok(reopened.content.some(({ text }) => text.includes(reference[0])));
    assert.deepEqual((await running()).map(({ address }) => address).sort(), [caller.address, reference[1]].sort());
    await hc('send', '--wait', '--timeout', '6', '--json', caller.address, JSON.stringify({ id: 'resume-peer', tool: 'workspace_delegate',
      mode: 'peer', target: reference[0], task: 'Resume fixture peer request' }));
    await page.getByRole('tabpanel', { name: /^First task/ }).locator('.xterm-rows').getByText('Original conversation received the follow-up', { exact: false }).waitFor();
  } finally {
    try { await desktop?.close(); }
    finally {
      try { if (coreStarted) await hc('server', 'stop', '--json'); }
      finally { await rm(scratch, { recursive: true, force: true }); }
    }
  }
});

test('Workspace Browser opens beside Pi and keeps manual and agent access separate', { timeout: 45_000, skip: !hcBinary || !piBinary }, () => runBrowserFixture());

test('Workspace Browser selects custom options and accepts keyboard and screenshot input', { timeout: 45_000, skip: !hcBinary || !piBinary }, () => runBrowserFixture({ checkInputs: true }));

test('Workspace Browser fills, saves, waits, and verifies scoped forms', { timeout: 60_000, skip: !hcBinary || !piBinary }, () => runBrowserFixture({ checkForms: true }));

test('Workspace Browser scrolls the page and panels, hovers and selects native values', { timeout: 60_000, skip: !hcBinary || !piBinary }, () => runBrowserFixture({ checkActions: true }));

test('Workspace Browser isolates multiple manually shared cards across grants and Pi sessions', { timeout: 65_000, skip: !hcBinary || !piBinary }, () => runBrowserFixture({ checkCards: true }));

test('Workspace Browser opens and shares beside a live General Pi', { timeout: 45_000, skip: !hcBinary || !piBinary }, () => runBrowserFixture({ checkGeneral: true }));

for (const mode of ['task', 'general']) {
  test(`Workspace Browser works for a detached Pi and opens its first ${mode} card in the background`,
    { timeout: 75_000, skip: !hcBinary || !piBinary }, () => runBrowserFixture({ checkBackground: mode }));
}

test('Workspace Browser projects live grants into real Pi provider requests without a tool call or persistent message',
  { timeout: 75_000, skip: !hcBinary || !piBinary }, () => runBrowserFixture({ checkContext: true }));

test('Workspace Browser prevents real Pi idle cache warming from replaying revoked grants',
  { timeout: 75_000, skip: !hcBinary || !piBinary }, () => runBrowserFixture({ checkContext: true, checkCacheContext: true }));

test('Workspace Browser drains submitted work before admitting a different Pi conversation', { timeout: 55_000, skip: !hcBinary || !piBinary }, () => runBrowserFixture({ checkSessionDrain: true }));

test('Workspace Browser reports bounded loopback diagnostics through Pi', { timeout: 75_000, skip: !hcBinary || !piBinary }, () => runBrowserFixture({ checkDiagnostics: true }));

test('Workspace Browser uses Playwright locators on a shared card through Pi', { timeout: 75_000, skip: !hcBinary || !piBinary }, () => runBrowserFixture({ checkPlaywright: true }));

async function runBrowserFixture({ checkInputs = false, checkForms = false, checkActions = false, checkCards = false, checkSessionDrain = false, checkDiagnostics = false, checkGeneral = false, checkBackground, checkContext = false, checkCacheContext = false, checkPlaywright = false } = {}) {
  const scratch = await mkdtemp('/tmp/ws-browser-');
  const root = path.join(scratch, 'workspace');
  const profile = path.join(scratch, 'profile');
  const wrapper = path.join(scratch, 'pi-fixture');
  const extension = path.join(scratch, 'fixture.ts');
  const fakeParentPath = path.join(scratch, 'fake-parent.sock');
  const env = { ...process.env, HC_SESSION: path.basename(scratch), XDG_RUNTIME_DIR: path.join(scratch, 'run') };
  if (checkForms) Object.assign(env, {
    WORKSPACE_DELEGATION_ID: randomUUID(), WORKSPACE_DELEGATION_REPLY: fakeParentPath, WORKSPACE_DELEGATION_FIXTURE_SENTINEL: 'fake-only',
    HC_SOCKET: fakeParentPath, HC_TERMINAL_ID: 't999', HC_TERMINAL_SOCKET: fakeParentPath,
  });
  // A fixture can itself be launched inside a delegated Pi. Neither the test core nor its desktop/Pi may inherit that identity.
  for (const key of Object.keys(env)) {
    if (key.startsWith('WORKSPACE_DELEGATION_') || ['HC_SOCKET', 'HC_TERMINAL_ID', 'HC_TERMINAL_SOCKET', 'WORKSPACE_PI_PREVIEW_SOCKET'].includes(key)) delete env[key];
  }
  for (const key of ['CONFIG', 'DATA', 'STATE', 'CACHE']) env[`XDG_${key}_HOME`] = path.join(scratch, key.toLowerCase());
  const hc = async (...args) => JSON.parse((await exec(hcBinary, args, { env, timeout: 8000 })).stdout);
  const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
  const html = checkPlaywright ? playwrightPage : `<!doctype html><title>Local browser fixture</title>
    <h1>Native Browser Page</h1><label>Name <input id="name"></label>
    <input type="password" aria-label="Private password"><button onclick="document.querySelector('output').textContent = document.querySelector('#name').value">Apply name</button>
    <output></output>`;
  const inputRoutes = checkInputs || checkActions ? await browserInputRoutes() : undefined;
  if (checkActions) {
    const mime = 'text/html; charset=utf-8';
    inputRoutes.set('/actions', { mime, body: actionsPage });
    inputRoutes.set('/action-frame', { mime, body: actionFramePage });
    inputRoutes.set('/modal-frame', { mime, body: modalFramePage });
  }
  const external = 'https://preview.example.test';
  const visited = [];
  let finishSlowPage;
  const diagnosticSite = checkDiagnostics ? diagnosticsSite() : undefined;
  const site = createHttpServer((request, response) => {
    if (diagnosticSite?.route(request, response, site.address().port)) return;
    visited.push(request.url);
    const inputRoute = inputRoutes?.get(request.url);
    if (inputRoute) { response.writeHead(200, { 'content-type': inputRoute.mime }).end(inputRoute.body); return; }
    if (checkPlaywright && request.url === '/fixture-export') {
      response.writeHead(200, { 'content-type': 'text/plain', 'content-disposition': 'attachment; filename="fixture-http.txt"' }).end('http fixture');
      return;
    }
    if (checkForms && request.url === '/form') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(formPage);
      return;
    }
    if (request.url === '/slow-page' && !finishSlowPage) {
      finishSlowPage = () => response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html);
      return;
    }
    if (request.url === '/cross-origin') {
      response.writeHead(302, { location: `http://localhost:${site.address().port}/other` }).end();
      return;
    }
    if (checkCards && request.url === '/card-a-held-by-pi') return;
    const cardTitle = request.url === '/card-b' ? `Second shared card${checkContext ? ` ${titleSecret}` : ''}` : request.url === '/card-private' ? 'Private card sentinel' : '';
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(cardTitle ? html.replace('Local browser fixture', cardTitle) : html);
  });
  let parentConnections = 0;
  const fakeParent = checkForms ? createNetServer((socket) => {
    parentConnections++;
    socket.on('error', () => {});
    socket.once('data', () => socket.end('{"ok":true}\n'));
    socket.setTimeout(1000, () => socket.destroy());
  }) : undefined;
  let desktop;
  let coreStarted = false;
  try {
    if (fakeParent) await new Promise((resolve, reject) => fakeParent.listen(fakeParentPath, resolve).once('error', reject));
    await new Promise((resolve, reject) => site.listen(0, '127.0.0.1', resolve).once('error', reject));
    const origin = `http://127.0.0.1:${site.address().port}`;
    await Promise.all([createFixture(root, { archiveBrowserTask: checkBackground === 'task' }), mkdir(env.XDG_RUNTIME_DIR, { mode: 0o700 })]);
    if (checkCacheContext) {
      await mkdir(path.join(scratch, 'pi-home'), { mode: 0o700 });
      await writeFile(path.join(scratch, 'pi-home', 'settings.json'), JSON.stringify({ cacheWarming: 'idle' }));
    }
    await writeFile(extension, `
      import { existsSync, writeFileSync } from 'node:fs';
      import { join } from 'node:path';
      import { createAssistantMessageEventStream, getCurrentTools } from '@earendil-works/pi-ai';
      export default function(pi) {
        const cost = { input: ${checkCacheContext ? 1_000 : 0}, output: 0, cacheRead: 0, cacheWrite: 0 };
        const fixturePath = name => join(${JSON.stringify(scratch)}, name);
        let providerRequests = 0;
        let probeId;
        if (${checkContext}) pi.on('session_start', (_event, ctx) => writeFileSync(fixturePath('browser-context-session'), ctx.sessionManager.getSessionFile()));
        if (${checkCacheContext}) pi.on('cache_warming_decision', (event, ctx) => {
          writeFileSync(fixturePath(probeId + '.decision'), JSON.stringify({ action: event.action, idle: ctx.isIdle() }));
        });
        if (${checkCards || checkDiagnostics}) pi.on('session_start', () => writeFileSync(join(${JSON.stringify(scratch)}, 'browser-session-started'), ''));
        if (${checkSessionDrain}) pi.on('session_start', () => writeFileSync(join(${JSON.stringify(scratch)}, 'browser-fixture-preview'), process.env.WORKSPACE_PI_PREVIEW_SOCKET));
        pi.on('agent_settled', ({ aborted }) => {
          if (${checkForms || checkDiagnostics} && aborted) writeFileSync(join(${JSON.stringify(scratch)}, 'browser-turn-cancelled'), '');
          if (${checkContext} && probeId) writeFileSync(fixturePath('browser-context-settled'), probeId);
        });
        pi.on('tool_result', (event) => {
          if (event.toolName === 'workspace_browser') writeFileSync(join(${JSON.stringify(scratch)}, event.toolCallId + '.json'), JSON.stringify(event));
        });
        pi.registerProvider('fixture', {
          baseUrl: 'http://127.0.0.1', apiKey: 'fixture', api: 'fixture-browser',
          models: [{ id: 'offline-test', name: 'Offline Test', reasoning: false, input: ['text', 'image'], cost, contextWindow: 32000, maxTokens: 2048,
            ...(${checkCacheContext} && { promptCache: { short: 15, long: 15 } }) }],
          streamSimple(model, context, options) {
            const stream = createAssistantMessageEventStream();
            const user = context.messages.findLast(({ role }) => role === 'user');
            const { id, ...args } = JSON.parse(typeof user.content === 'string' ? user.content : user.content[0].text);
            const warm = ${checkCacheContext} && options?.disableContinuation && options.maxTokens === 1;
            const tools = new Set((getCurrentTools?.(context.messages) ?? context.tools ?? []).map(tool => tool.name));
            if (${checkContext}) {
              const blocks = context.messages.flatMap(({ content }) => typeof content === 'string' ? [content] : (content ?? []).map(block => block.text))
                .filter(text => text?.startsWith('Workspace Browser grants for this Pi'));
              if (warm) writeFileSync(fixturePath(id + '.warm'), JSON.stringify({ blocks }));
              else {
                probeId = id;
                writeFileSync(fixturePath('browser-context-count'), String(++providerRequests));
                const browserTool = tools.has('workspace_browser') || tools.has('tool_search');
                writeFileSync(fixturePath(id + '.provider'), JSON.stringify({ blocks, browserTool }));
              }
            }
            const replied = ${checkContext} || context.messages.some(({ toolCallId }) => toolCallId === id);
            const search = !tools.has('workspace_browser') && tools.has('tool_search') && !context.messages.some(message => message.toolCallId === 'search-' + id);
            const content = replied ? [{ type: 'text', text: 'Browser fixture done ' + id }]
              : search ? [{ type: 'toolCall', id: 'search-' + id, name: 'tool_search', arguments: { query: 'workspace_browser', limit: 1 } }]
              : [{ type: 'toolCall', id, name: 'workspace_browser', arguments: args }];
            const stopReason = replied ? 'stop' : 'toolUse';
            const usageInput = ${checkCacheContext ? 2_000 : 1};
            const message = { role: 'assistant', content, stopReason, timestamp: Date.now(), api: model.api, provider: model.provider, model: model.id,
              usage: { input: usageInput, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: usageInput + 1, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
            stream.push({ type: 'start', partial: { ...message, content: [] } });
            if (replied) {
              stream.push({ type: 'text_start', contentIndex: 0, partial: { ...message, content: [{ type: 'text', text: '' }] } });
              stream.push({ type: 'text_delta', contentIndex: 0, delta: content[0].text, partial: message });
              stream.push({ type: 'text_end', contentIndex: 0, content: content[0].text, partial: message });
            } else {
              stream.push({ type: 'toolcall_start', contentIndex: 0, partial: message });
              stream.push({ type: 'toolcall_end', contentIndex: 0, toolCall: content[0], partial: message });
            }
            function finish() {
              stream.push({ type: 'done', reason: stopReason, message });
              stream.end(message);
            }
            if (replied && args.text === 'Pi filled this') {
              const release = join(${JSON.stringify(scratch)}, 'pointer-release');
              const timer = setInterval(() => {
                if (existsSync(release)) { clearInterval(timer); finish(); }
              }, 20);
            } else finish();
            return stream;
          },
        });
      }
    `);
    await writeFile(wrapper, `#!/bin/sh\nexport PI_CODING_AGENT_DIR=${quote(path.join(scratch, 'pi-home'))}\nexec ${quote(piBinary)} --offline --no-approve --no-extensions --no-skills --no-prompt-templates --model fixture/offline-test -e ${quote(extension)} "$@"\n`, { mode: 0o700 });
    const core = await hc('server', 'start', '--json');
    coreStarted = true;
    assert.equal(core.live, 0, 'Use only the isolated Herdr fixture');
    desktop = await launchDesktop(profile, { ...env, WORKSPACE_HC_BIN: hcBinary, WORKSPACE_PI_BIN: wrapper });
    await desktop.evaluate(({ app, dialog, ipcMain, BrowserWindow }, { root, html, external, checkBackground }) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
      globalThis.browserApprovals = [];
      globalThis.backgroundFixtureExternalRequests = [];
      if (checkBackground) {
        globalThis.backgroundFixtureAttachments = new Set();
        globalThis.backgroundFixtureBrowserStates = new Map();
        // Keep the WebContents wrapper alive throughout this fixture so the
        // send probe remains installed after the renderer has been hidden.
        const contents = globalThis.backgroundFixtureHost = BrowserWindow.getAllWindows()[0].webContents;
        const send = contents.send.bind(contents);
        contents.send = (channel, ...args) => {
          if (channel === 'browser:changed') backgroundFixtureBrowserStates.set(args[0].url, args[0]);
          if (channel === 'workspace:tasks-changed' && globalThis.backgroundFixtureHoldTaskChanges) return;
          return send(channel, ...args);
        };
        for (const channel of ['terminal:attach', 'terminal:detach']) {
          const original = ipcMain._invokeHandlers.get(channel);
          ipcMain.removeHandler(channel);
          ipcMain.handle(channel, async (...args) => {
            const result = await original(...args);
            if (channel === 'terminal:attach') backgroundFixtureAttachments.add(result.attachment);
            else backgroundFixtureAttachments.delete(args[1]);
            return result;
          });
        }
      }
      dialog.showMessageBox = async (owner, { message, defaultId, cancelId }) => {
        globalThis.browserApprovals.push({ message, defaultId, cancelId });
        if (checkBackground && browserApprovals.length === 2) {
          return new Promise(resolve => {
            globalThis.backgroundFixtureApproval = { message, owner: owner.id, allow: () => resolve({ response: 1 }) };
          });
        }
        return { response: globalThis.browserApprovals.length === 1 ? 0 : 1 };
      };
      // Verify a non-loopback HTTPS origin without issuing any external request.
      app.on('session-created', (session) => session.protocol.handle('https', (request) => {
        const fixture = new URL(request.url).origin === external;
        if (fixture) backgroundFixtureExternalRequests.push(request.url);
        return new Response(fixture ? html : '', { headers: { 'content-type': 'text/html' } });
      }));
    }, { root, html, external, checkBackground });
    const page = await desktop.firstWindow();
    page.setDefaultTimeout(6500);
    await openWorkspaceFromMenu(desktop);
    if (checkGeneral || checkBackground === 'general') {
      await page.getByRole('button', { name: 'New general tab' }).click();
      await page.getByRole('textbox', { name: 'Tab name' }).fill('Browser fixture');
      await page.getByRole('button', { name: 'Create tab', exact: true }).click();
    } else await page.getByRole('button', { name: /^First task/ }).click();
    const zones = page.getByRole('region', { name: 'Zone', exact: true });
    const terminal = zones.first();
    await terminal.getByRole('button', { name: 'Split side by side' }).click();
    const right = zones.nth(1);
    await right.getByRole('button', { name: 'Browser', exact: true }).click();
    const browser = right.getByRole('region', { name: 'Workspace Browser' });
    const address = browser.getByRole('combobox', { name: 'Browser address' });
    await address.fill('file:///tmp/not-a-web-page');
    await address.press('Enter');
    await browser.getByRole('alert').getByText(/Enter a web address/).waitFor();
    const tabSpinner = right.getByRole('tab').locator('svg.lucide-loader-circle');
    await address.fill(`${origin}/slow-page`);
    await address.press('Enter');
    await tabSpinner.waitFor();
    assert.equal(await right.getByRole('tab').locator('svg.lucide-globe').count(), 0, 'Spinner replaces the globe while loading');
    const waitForRequest = Date.now() + 3000;
    while (!finishSlowPage && Date.now() < waitForRequest) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(finishSlowPage, 'The browser requested the slow fixture');
    finishSlowPage();
    await right.getByRole('tab', { name: 'Local browser fixture', exact: true }).locator('svg.lucide-globe').waitFor();
    await tabSpinner.waitFor({ state: 'detached' });
    if (!checkInputs && !checkForms && !checkActions && !checkCards && !checkSessionDrain && !checkDiagnostics && !checkGeneral && !checkBackground && !checkContext && !checkPlaywright) {
      await address.fill(`${new URL(external).host}/manual`);
      await address.press('Enter');
    }
    const share = browser.getByRole('button', { name: 'Share with Pi' });
    const stop = browser.getByRole('button', { name: 'Stop sharing' });
    await terminal.locator('.xterm-rows').getByText('offline-test', { exact: false }).waitFor();
    let serial = 0;
    const probes = () => desktop.evaluate(() => globalThis.browserFixtureProbes);
    async function until(predicate, message) {
      const deadline = Date.now() + 3500;
      while (!await predicate()) {
        assert.ok(Date.now() < deadline, message);
        await new Promise(resolve => setTimeout(resolve, 20));
      }
    }
    async function tool(args, inputPage = page, zone = terminal, whileRunning, isRunning) {
      const id = `fixture-${++serial}`;
      const activePanel = zone.getByRole('tabpanel');
      const terminalInput = activePanel.locator('[data-terminal-input]');
      const resultPath = path.join(scratch, `${id}.json`);
      const cancelledPath = path.join(scratch, 'browser-turn-cancelled');
      const previousProbes = whileRunning && !isRunning ? await probes() : undefined;
      if (whileRunning) await rm(cancelledPath, { force: true });
      let cancelled = false;
      await terminalInput.focus();
      await inputPage.keyboard.insertText(JSON.stringify({ id, ...args }));
      await terminalInput.press('Enter');
      if (whileRunning) {
        await until(isRunning ?? (async () => (await probes()) > previousProbes), 'Browser action must reach its active observation');
        await whileRunning(async () => { cancelled = true; await terminalInput.press('Escape'); });
      }
      if (cancelled) {
        await until(() => readFile(cancelledPath).then(() => true, () => false), 'Pi must settle the cancelled turn');
      } else {
        const rows = activePanel.locator('.xterm-rows');
        try { await rows.getByText(`Browser fixture done ${id}`, { exact: true }).waitFor(); }
        catch (error) { throw new Error(`Browser tool did not finish: ${await rows.innerText()}`, { cause: error }); }
      }
      return JSON.parse(await readFile(resultPath, 'utf8'));
    }
    const readGuest = () => desktop.evaluate(async ({ BrowserWindow }) => {
      const guest = BrowserWindow.getAllWindows()[0].contentView.children.find((view) => view.webContents?.getTitle() === 'Local browser fixture');
      if (!guest) return null;
      return { id: guest.webContents.id, url: guest.webContents.getURL(), visible: guest.getVisible(), bounds: guest.getBounds(),
        data: await guest.webContents.executeJavaScript(`({ workspace: typeof window.workspace, require: typeof window.require, output: document.querySelector('output').textContent })`) };
    });
    if (checkPlaywright) {
      const files = Object.fromEntries(['fixture-http.txt', 'fixture-blob.txt'].map(name => [name, path.join(scratch, name)]));
      await desktop.evaluate(({ webContents }, { url, files }) => {
        const source = webContents.getAllWebContents().find(contents => contents.getURL() === url);
        source.session.on('will-download', (event, item, contents) => {
          if (contents !== source || event.defaultPrevented) return;
          const name = item.getFilename();
          if (!Object.hasOwn(files, name) || item.getSavePath() || item.getSaveDialogOptions()?.title !== 'Save Browser download') {
            event.preventDefault();
            return;
          }
          // Supply a path only in the hidden fixture so no native dialog opens on the user's desktop.
          item.setSavePath(files[name]);
        });
      }, { url: `${origin}/slow-page`, files });
      await checkBrowserPlaywright(tool, async () => { await shareWithOnlyPi(page, share); await stop.waitFor(); }, async () => {
        await stop.click();
        await share.waitFor();
      }, async (name, body) => {
        await until(() => readFile(files[name], 'utf8').then(text => text === body, () => false), `Browser did not save ${name}`);
      });
      return;
    }
    if (checkContext) {
      await checkBrowserContext({ page, right, terminal, origin, scratch, hc, until, checkCache: checkCacheContext, detach: tab => selectDetachMenuItem(desktop, tab) });
      return;
    }
    if (checkBackground) {
      await checkBrowserBackground({ desktop, page, terminal, origin, external, scratch, root, hc, until,
        detach: tab => selectDetachMenuItem(desktop, tab), mode: checkBackground });
      return;
    }
    if (checkGeneral) {
      await shareWithOnlyPi(page, share);
      await stop.waitFor();
      const existing = await tool({ action: 'list' });
      assert.equal(existing.isError, false);
      assert.equal(JSON.parse(existing.content[0].text).cards[0].url, `${origin}/slow-page`);
      await stop.click();
      const opened = await tool({ action: 'open', url: `${origin}/general` });
      assert.equal(opened.isError, false, JSON.stringify(opened.content));
      await stop.waitFor();
      assert.equal(await right.getByRole('tab').count(), 2);
      const snapshot = await tool({ action: 'snapshot' });
      assert.equal(snapshot.isError, false, JSON.stringify(snapshot.content));
      assert.equal(JSON.parse(snapshot.content[0].text).url, `${origin}/general`);
      return;
    }
    if (checkSessionDrain) {
      await shareWithOnlyPi(page, share);
      await stop.waitFor();
      await right.getByRole('button', { name: 'Add module' }).click();
      await page.getByRole('dialog', { name: 'Add module' }).getByRole('button', { name: 'Browser', exact: true }).click();
      const firstUrl = `${origin}/slow-page`;
      const secondUrl = `${origin}/card-b`;
      await address.fill(secondUrl);
      await address.press('Enter');
      await right.getByRole('tab', { name: 'Second shared card', exact: true }).waitFor();
      await shareWithOnlyPi(page, share);
      await stop.waitFor();
      const preview = await readFile(path.join(scratch, 'browser-fixture-preview'), 'utf8');
      const endpoint = path.join(path.dirname(preview), 'browser.sock');
      await checkBrowserSessionDrain({ desktop, endpoint, firstUrl, secondUrl, until });
      return;
    }
    async function changeConversation() {
      const started = path.join(scratch, 'browser-session-started');
      await rm(started, { force: true });
      const input = terminal.locator('[data-terminal-input]:visible');
      await input.focus();
      await page.keyboard.insertText('/new');
      await input.press('Enter');
      await until(() => readFile(started).then(() => true, () => false), 'Pi must start its new conversation');
    }
    if (checkDiagnostics) {
      await checkBrowserDiagnostics({ desktop, page, right, origin, external, site: diagnosticSite, until, changeConversation,
        tool: (args, whileRunning, isRunning) => tool(args, page, terminal, whileRunning, isRunning),
      });
      return;
    }
    if (checkCards) {
      const oldCardId = await checkBrowserCards({ page, right, terminal, desktop, origin, root: await realpath(root), visited, changeConversation,
        tool: (args, whileRunning, isRunning) => tool(args, page, terminal, whileRunning, isRunning),
      });
      await desktop.close();
      desktop = await launchDesktop(profile, { ...env, WORKSPACE_HC_BIN: hcBinary, WORKSPACE_PI_BIN: wrapper });
      const restored = await desktop.firstWindow();
      restored.setDefaultTimeout(6500);
      const restoredZones = restored.getByRole('region', { name: 'Zone', exact: true });
      await restoredZones.nth(1).getByRole('button', { name: 'Share with Pi' }).and(restored.locator(':enabled')).waitFor();
      const restoredPi = restoredZones.first();
      const list = await tool({ action: 'list' }, restored, restoredPi);
      assert.equal(list.isError, false, JSON.stringify(list.content));
      assert.deepEqual(JSON.parse(list.content[0].text), { cards: [] }, 'Reopening the isolated desktop does not restore grants');
      const denied = await tool({ action: 'snapshot', cardId: oldCardId }, restored, restoredPi);
      assert.equal(denied.isError, true);
      assert.match(denied.content[0].text, /not shared/);
      return;
    }
    if (checkActions) {
      const denied = await tool({ action: 'scroll', direction: 'down' });
      assert.equal(denied.isError, true);
      assert.match(denied.content[0].text, /Share a Browser/);
    }
    if (checkInputs || checkForms || checkActions) {
      await shareWithOnlyPi(page, share);
      await stop.waitFor();
      const { id } = await readGuest();
      const evaluateGuest = (script) => desktop.evaluate(({ webContents }, { id, script }) => webContents.fromId(id).executeJavaScript(script), { id, script });
      if (checkForms) {
        await desktop.evaluate(({ webContents }, id) => {
          const guest = webContents.fromId(id);
          const execute = guest.executeJavaScriptInIsolatedWorld.bind(guest);
          globalThis.browserFixtureProbes = 0;
          guest.executeJavaScriptInIsolatedWorld = async (...args) => {
            const result = await execute(...args);
            // Only a wait probe returns a boolean; observe an unmet condition before changing it.
            if (result?.value === false) globalThis.browserFixtureProbes++;
            return result;
          };
        }, id);
        await checkBrowserForms({
          origin, evaluateGuest, tool: (args, whileRunning) => tool(args, page, terminal, whileRunning),
          stopSharing: () => stop.click(),
          waitForShare: async () => {
            await right.getByRole('tab', { name: 'Browser form fixture', exact: true }).locator('svg.lucide-globe').waitFor();
            await stop.waitFor();
          },
        });
      } else if (checkActions) {
        const opened = await tool({ action: 'open', url: `${origin}/actions` });
        assert.equal(opened.isError, false, JSON.stringify(opened.content));
        await right.getByRole('tab', { name: 'Browser actions fixture', exact: true }).locator('svg.lucide-globe').waitFor();
        const beforeDomActionInRenderer = (action, script) => desktop.evaluate(({ webContents }, { id, action, script }) => {
          const guest = webContents.fromId(id);
          const execute = guest.executeJavaScriptInIsolatedWorld.bind(guest);
          guest.executeJavaScriptInIsolatedWorld = async (world, scripts, userGesture) => {
            // Exercise the gap after the host's top-layer inspection, at a deterministic point.
            if (scripts.some(({ code }) => code.includes(`{"action":"${action}",`))) {
              guest.executeJavaScriptInIsolatedWorld = execute;
              await guest.executeJavaScript(script);
            }
            return execute(world, scripts, userGesture);
          };
        }, { id, action, script });
        await checkBrowserActions({ origin, tool, evaluateGuest, beforeDomActionInRenderer,
          stopSharing: async () => { await stop.click(); await share.waitFor(); } });
      } else await checkBrowserInputs({ origin, tool, evaluateGuest });
      return;
    }
    assert.equal((await tool({ action: 'snapshot' })).isError, true, 'A manually opened Browser starts unshared');
    const manual = await readGuest();
    assert.equal(manual.url, `${external}/manual`);
    const browserTabs = right.getByRole('tab').filter({ has: page.locator('svg.lucide-globe, svg.lucide-loader-circle') });
    await browserTabs.and(page.getByRole('tab', { name: 'Local browser fixture', exact: true })).waitFor();
    async function setPageTitle(title) {
      await desktop.evaluate(({ webContents }, { id, title }) => webContents.fromId(id).executeJavaScript(`document.title = ${JSON.stringify(title)}`), { id: manual.id, title });
      await browserTabs.and(page.getByRole('tab', { name: title, exact: true })).waitFor();
    }
    const longTitle = 'A long browser page title that should be truncated without hiding its globe icon';
    await setPageTitle(longTitle);
    assert.equal(await browserTabs.getAttribute('title'), longTitle);
    assert.equal(await browserTabs.getByText(longTitle, { exact: true }).evaluate((label) => label.scrollWidth > label.clientWidth && getComputedStyle(label).textOverflow === 'ellipsis'), true);
    await setPageTitle('Local browser fixture');
    await right.getByRole('button', { name: 'Add module' }).click();
    await page.getByRole('button', { name: 'Browser', exact: true }).click();
    const closeButtons = right.getByRole('button', { name: /^Close (Browser|Local browser fixture)$/ });
    assert.equal(await browserTabs.count(), 2, 'Every Open Browser creates a module');
    assert.equal(await browserTabs.last().getAttribute('aria-label'), 'Browser');
    assert.equal(await address.inputValue(), '', 'The second module starts empty');
    await browserTabs.first().click();
    assert.equal((await readGuest()).id, manual.id);
    await browserTabs.last().click();
    await address.fill(`${external}/second`);
    await address.press('Enter');
    await shareWithOnlyPi(page, share);
    await stop.waitFor();
    const secondSnapshot = await tool({ action: 'snapshot' });
    assert.equal(JSON.parse(secondSnapshot.content[0].text).url, `${external}/second`);
    await browserTabs.first().click();
    const background = await tool({ action: 'snapshot' });
    assert.equal(JSON.parse(background.content[0].text).url, `${external}/second`, 'Pi still targets its shared card, not the selected one');
    assert.equal(await browserTabs.first().getAttribute('aria-selected'), 'true', 'Automation does not switch tabs');
    await browserTabs.last().click();
    await stop.click();
    await share.waitFor();
    await closeButtons.last().click();
    await browserTabs.first().click();
    await shareWithOnlyPi(page, share);
    await stop.waitFor();
    assert.equal(JSON.parse((await tool({ action: 'snapshot' })).content[0].text).url, `${external}/manual`);
    assert.equal(await browserTabs.count(), 1);
    assert.deepEqual(await desktop.evaluate(() => globalThis.browserApprovals), [], 'Manual navigation does not ask for Pi approval');
    await browserTabs.first().click();
    await stop.waitFor();
    assert.equal((await tool({ action: 'snapshot' })).isError, false);
    await address.fill(new URL(origin).host);
    await address.press('Enter');
    await share.waitFor();
    assert.equal((await tool({ action: 'snapshot' })).isError, true, 'Manual cross-origin navigation revokes the grant');
    await shareWithOnlyPi(page, share);
    await stop.waitFor();
    const guest = await readGuest();
    assert.deepEqual(guest.data, { workspace: 'undefined', require: 'undefined', output: '' });
    assert.ok(guest.visible && guest.bounds.width > 200);

    const snapshot = await tool({ action: 'snapshot' });
    assert.equal(snapshot.isError, false, JSON.stringify(snapshot.content));
    const { text, controls } = JSON.parse(snapshot.content[0].text);
    assert.match(text, /Native Browser Page/);
    assert.ok(controls.some(({ label, fillable }) => label === 'Password' && fillable));
    await desktop.evaluate(({ webContents }, id) => webContents.fromId(id).executeJavaScript(`
      window.pointerMarks = [];
      new MutationObserver((records) => {
        for (const record of records) for (const marker of record.addedNodes) {
          if (marker.dataset?.workspacePiPointer) window.pointerMarks.push([marker.dataset.workspacePiPointer, getComputedStyle(marker).pointerEvents]);
        }
      }).observe(document.documentElement, { childList: true }); void 0;
    `), guest.id);
    function readPointer() {
      return desktop.evaluate(({ webContents }, id) => webContents.fromId(id).executeJavaScript("document.querySelector('[data-workspace-pi-pointer]')?.dataset.workspacePiPointer ?? null"), guest.id);
    }
    const filling = tool({ action: 'fill', ref: controls.find(({ fillable }) => fillable).ref, text: 'Pi filled this' });
    // Keep the offline model's reply pending beyond the former 1.1 s timeout.
    await desktop.evaluate(({ webContents }, id) => webContents.fromId(id).executeJavaScript(`new Promise((resolve) => {
      const observer = new MutationObserver(start);
      function start() {
        if (!document.querySelector('[data-workspace-pi-pointer="fill"]')) return;
        observer.disconnect();
        clearTimeout(deadline);
        setTimeout(resolve, 1250);
      }
      const deadline = setTimeout(resolve, 3500);
      observer.observe(document.documentElement, { childList: true });
      start();
    })`), guest.id);
    assert.equal(await readPointer(), 'fill', 'Pointer remains during the agent turn');
    await writeFile(path.join(scratch, 'pointer-release'), 'done');
    assert.equal((await filling).isError, false);
    const pointerDeadline = Date.now() + 2500;
    while (await readPointer() && Date.now() < pointerDeadline) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(await readPointer(), null, 'Pointer clears when the agent settles');
    const clicked = await tool({ action: 'click', ref: controls.find(({ label }) => label === 'Apply name').ref });
    assert.equal(clicked.isError, false, JSON.stringify(clicked.content));
    assert.equal((await readGuest()).data.output, 'Pi filled this');
    assert.deepEqual(await desktop.evaluate(({ webContents }, id) => webContents.fromId(id).executeJavaScript('window.pointerMarks'), guest.id), [
      ['fill', 'none'], ['click', 'none'],
    ]);
    const screenshot = await tool({ action: 'screenshot' });
    assert.equal(screenshot.content[0].mimeType, 'image/jpeg', JSON.stringify(screenshot.content.map(({ text }) => text)));
    assert.equal((await tool({ action: 'open', url: `http://localhost:${site.address().port}/other` })).isError, true);

    await terminal.getByRole('button', { name: 'Maximize zone' }).click();
    assert.equal((await readGuest()).visible, false);
    const hidden = await tool({ action: 'snapshot' });
    assert.equal(hidden.isError, false, JSON.stringify(hidden.content));
    const hiddenControls = JSON.parse(hidden.content[0].text).controls;
    const hiddenFill = await tool({ action: 'fill', ref: hiddenControls.find(({ fillable }) => fillable).ref, text: 'Pi filled in background' });
    assert.equal(hiddenFill.isError, false, JSON.stringify(hiddenFill.content));
    const hiddenClick = await tool({ action: 'click', ref: hiddenControls.find(({ label }) => label === 'Apply name').ref });
    assert.equal(hiddenClick.isError, false, JSON.stringify(hiddenClick.content));
    const hiddenScreenshot = await tool({ action: 'screenshot' });
    assert.equal(hiddenScreenshot.content[0].mimeType, 'image/jpeg', JSON.stringify(hiddenScreenshot.content.map(({ text }) => text)));
    assert.equal((await readGuest()).visible, false, 'The card stays hidden after automation');
    await terminal.getByRole('button', { name: 'Restore layout' }).click();
    await stop.waitFor();
    assert.equal((await readGuest()).id, guest.id);
    assert.equal((await readGuest()).data.output, 'Pi filled in background', 'Background input survives restoring the zone');

    const opened = await tool({ action: 'open', url: `${origin}/next` });
    assert.equal(opened.isError, false, JSON.stringify(opened.content));
    assert.equal(await address.inputValue(), `${origin}/next`);
    const stale = await tool({ action: 'click', ref: controls.find(({ label }) => label === 'Apply name').ref });
    assert.match(stale.content[0].text, /stale or unavailable/);
    const redirected = await tool({ action: 'open', url: `${origin}/cross-origin` });
    assert.equal(redirected.isError, true);
    assert.match(redirected.content[0].text, /redirects to another origin/);
    assert.ok(!visited.includes('/other'), 'An explicit Pi redirect never makes the destination request');
    assert.equal((await readGuest()).url, `${origin}/next`);
    assert.equal((await tool({ action: 'snapshot' })).isError, false, 'The same-origin page is still shared');

    await address.fill(`${origin}/cross-origin`);
    await address.press('Enter');
    await share.and(page.locator(':enabled')).waitFor();
    assert.ok(visited.includes('/other'), 'The same redirect for a human navigation reaches its destination');
    assert.equal((await readGuest()).url, `http://localhost:${site.address().port}/other`, 'A human redirect continues unshared');
    assert.equal((await tool({ action: 'snapshot' })).isError, true, 'The new origin is not exposed to Pi');
    const closeBrowser = async () => {
      await closeButtons.click();
      await browser.waitFor({ state: 'detached' });
      assert.equal(await readGuest(), null, 'Closing the module destroys the content view');
    };
    await closeBrowser();
    const otherRequests = visited.filter(url => url === '/other').length;
    const initialRedirect = await tool({ action: 'open', url: `${origin}/cross-origin` });
    assert.equal(initialRedirect.isError, true);
    assert.match(initialRedirect.content[0].text, /redirects to another origin/);
    assert.equal(visited.filter(url => url === '/other').length, otherRequests, 'Pi initial open cannot request the redirected origin either');
    assert.equal((await tool({ action: 'snapshot' })).isError, true);
    await closeBrowser();
    const automatic = await tool({ action: 'open', url: `${origin}/auto` });
    assert.equal(automatic.isError, false, JSON.stringify(automatic.content));
    await stop.waitFor();
    assert.equal(await zones.count(), 2, 'React opens the Browser beside the requesting terminal');
    assert.equal(await terminal.locator('[data-terminal-input]').evaluate((input) => document.activeElement === input), true);
    assert.equal((await tool({ action: 'snapshot' })).isError, false);
    assert.deepEqual(await desktop.evaluate(() => globalThis.browserApprovals), [], 'A fresh local preview opens without a prompt');
    await stop.click();
    const reopened = await tool({ action: 'open', url: `${origin}/new` });
    assert.equal(reopened.isError, false, JSON.stringify(reopened.content));
    assert.equal(await browserTabs.count(), 2, 'Pi opens a new card instead of retaking the old one');
    assert.equal(JSON.parse((await tool({ action: 'snapshot' })).content[0].text).url, `${origin}/new`);
    await browserTabs.first().click();
    assert.equal(await address.inputValue(), `${origin}/auto`);
    await share.waitFor();
    await closeButtons.first().click();
    await closeBrowser();

    const denied = await tool({ action: 'open', url: `${external}/denied` });
    assert.equal(denied.isError, true);
    assert.match(denied.content[0].text, /not approved/);
    assert.equal(await readGuest(), null, 'A denied origin never loads');
    await closeBrowser();
    const approved = await tool({ action: 'open', url: `${external}/approved` });
    assert.equal(approved.isError, false, JSON.stringify(approved.content));
    assert.equal((await readGuest()).url, `${external}/approved`);
    assert.equal((await tool({ action: 'open', url: `${external}/next` })).isError, false);
    assert.equal((await tool({ action: 'open', url: 'https://another.example.test/' })).isError, true);
    assert.deepEqual(await desktop.evaluate(() => globalThis.browserApprovals), [
      { message: `Allow Pi to use ${external}?`, defaultId: 0, cancelId: 0 },
      { message: `Allow Pi to use ${external}?`, defaultId: 0, cancelId: 0 },
    ], 'External origin access is requested once per new card, not on same-origin navigation');
    await closeBrowser();

    await terminal.getByRole('button', { name: 'Add module' }).click();
    await page.getByRole('dialog', { name: 'Add module' }).getByRole('button', { name: 'Pi terminal', exact: true }).click();
    const piTabs = terminal.getByRole('tab', { name: 'first', exact: true });
    assert.equal(await piTabs.count(), 2);
    await terminal.locator('.xterm-rows:visible').getByText('offline-test', { exact: false }).waitFor();
    await right.getByRole('heading', { name: 'Empty zone' }).waitFor();
    await right.getByRole('button', { name: 'Browser', exact: true }).click();
    await address.fill(`${origin}/choose`);
    await address.press('Enter');
    const picker = page.getByRole('dialog', { name: 'Choose Pi terminal' });
    await piTabs.first().click();
    assert.equal(await share.evaluate((button) => {
      const label = document.createRange();
      label.selectNode(button.firstChild);
      const text = label.getBoundingClientRect();
      const icon = button.querySelector('svg').getBoundingClientRect();
      return icon.left >= text.right && icon.top < text.bottom && icon.bottom > text.top;
    }), true, 'The dropdown chevron sits beside the label, not on a second line');
    const piChoices = picker.getByRole('button', { name: 'first', exact: true });
    const hinted = page.locator('[data-referenced]');
    await share.click();
    await piChoices.last().hover();
    assert.equal(await piChoices.count(), 2, 'Choices use tab names without zone or tab numbers');
    await piTabs.last().and(hinted).waitFor();
    assert.equal(await piTabs.last().getAttribute('aria-selected'), 'false');
    await piChoices.first().hover();
    await piTabs.first().and(hinted).waitFor();
    await share.hover();
    await hinted.waitFor({ state: 'detached' });
    await page.keyboard.press('Escape');
    await picker.waitFor({ state: 'hidden' });
    assert.equal((await tool({ action: 'snapshot' })).isError, true, 'Opening or dismissing the menu does not grant access');
    await share.press('Enter');
    await piTabs.first().and(hinted).waitFor();
    await page.keyboard.press('Tab');
    await piTabs.last().and(hinted).waitFor();
    await page.keyboard.press('Enter');
    await hinted.waitFor({ state: 'detached' });
    await stop.and(browser.getByTitle(/^Shared with first · access continues in the background\./)).waitFor();
    assert.equal(await browser.getByText(/access continues in the background/).count(), 0, 'Sharing adds no extra status row');
    await address.hover();
    await stop.hover();
    await piTabs.last().and(hinted).waitFor();
    assert.equal(await piTabs.first().getAttribute('aria-selected'), 'true', 'Hover highlights the recipient without switching tabs');
    await address.hover();
    await hinted.waitFor({ state: 'detached' });
    assert.equal((await tool({ action: 'snapshot' })).isError, true, 'The focused Pi does not get the grant');
    await piTabs.last().click();
    assert.equal(JSON.parse((await tool({ action: 'snapshot' })).content[0].text).url, `${origin}/choose`);
    await stop.click();
    assert.equal((await tool({ action: 'snapshot' })).isError, true);
    await share.click();
    await piChoices.last().click();
    await stop.waitFor();
    await desktop.evaluate(async ({ webContents, session }, { id, origin }) => {
      const guest = webContents.fromId(id);
      await guest.executeJavaScript("localStorage.setItem('login', 'yes'); sessionStorage.setItem('tab', 'yes'); document.querySelector('output').textContent = 'not persisted'; void 0");
      await guest.session.cookies.set({ url: origin, name: 'login', value: 'fixture', httpOnly: true, expirationDate: Date.now() / 1000 + 600 });
      await guest.session.cookies.flushStore();
      await session.defaultSession.cookies.set({ url: origin, name: 'outside-profile', value: 'keep', expirationDate: Date.now() / 1000 + 600 });
      await session.defaultSession.cookies.flushStore();
    }, { id: (await readGuest()).id, origin });
    await right.getByRole('button', { name: 'Add module' }).click();
    await page.getByRole('button', { name: 'Browser', exact: true }).click();
    await address.fill(`${origin}/restore-active`);
    await address.press('Enter');
    await share.click();
    await piChoices.first().click();
    await stop.waitFor();
    const readProfile = (url) => desktop.evaluate(async ({ BrowserWindow }, url) => {
      const guest = BrowserWindow.getAllWindows()[0].contentView.children.find((view) => view.webContents?.getURL() === url).webContents;
      const cookies = await guest.session.cookies.get({ url, name: 'login' });
      const data = await guest.executeJavaScript("({ stored: localStorage.getItem('login'), tab: sessionStorage.getItem('tab'), output: document.querySelector('output').textContent })");
      return { ...data, cookie: cookies[0]?.value ?? null };
    }, url);
    assert.deepEqual(await readProfile(`${origin}/restore-active`), { stored: 'yes', cookie: 'fixture', tab: null, output: '' }, 'Cards share site data, not tab state');

    await desktop.close();
    const visitAfterRestart = visited.length;
    desktop = await launchDesktop(profile, { ...env, WORKSPACE_HC_BIN: hcBinary, WORKSPACE_PI_BIN: wrapper });
    const restored = await desktop.firstWindow();
    restored.setDefaultTimeout(6500);
    const restoredZones = restored.getByRole('region', { name: 'Zone', exact: true });
    const restoredRight = restoredZones.nth(1);
    const restoredTabs = restoredRight.getByRole('tab').filter({ has: restored.locator('svg.lucide-globe, svg.lucide-loader-circle') });
    await restoredTabs.last().waitFor();
    assert.equal(await restoredTabs.count(), 2);
    assert.equal(await restoredTabs.last().getAttribute('aria-selected'), 'true');
    const restoredAddress = restoredRight.getByRole('combobox', { name: 'Browser address' });
    assert.equal(await restoredAddress.inputValue(), `${origin}/restore-active`);
    const restoredShare = restoredRight.getByRole('button', { name: 'Share with Pi' });
    await restoredShare.and(restored.locator(':enabled')).waitFor();
    assert.ok(visited.slice(visitAfterRestart).includes('/restore-active'));
    assert.ok(!visited.slice(visitAfterRestart).includes('/choose'), 'Unselected cards load only when shown');
    const restoredPi = restoredZones.first();
    await restoredPi.getByRole('tabpanel').locator('.xterm-rows').getByText(`Browser fixture done fixture-${serial}`, { exact: true }).waitFor();
    assert.equal((await tool({ action: 'snapshot' }, restored, restoredPi)).isError, true, 'Restart does not restore the Pi grant');

    await restoredTabs.first().click();
    assert.equal(await restoredAddress.inputValue(), `${origin}/choose`);
    await restoredShare.and(restored.locator(':enabled')).waitFor();
    assert.deepEqual(await readProfile(`${origin}/choose`), { stored: 'yes', cookie: 'fixture', tab: null, output: '' });
    const restoredStop = restoredRight.getByRole('button', { name: 'Stop sharing' });
    assert.equal(await restoredStop.count(), 0);
    await restoredShare.click();
    await restored.getByRole('dialog', { name: 'Choose Pi terminal' }).getByRole('button', { name: 'first', exact: true }).last().click();
    await restoredStop.waitFor();

    const clearBrowsingData = (response) => desktop.evaluate(({ Menu, dialog, BrowserWindow }, response) => {
      dialog.showMessageBox = async (_owner, options) => {
        globalThis.browserResetMessage = options.message;
        return { response };
      };
      const item = Menu.getApplicationMenu().getMenuItemById('clear-browser-data');
      item.click({}, BrowserWindow.getAllWindows()[0], {});
    }, response);
    await clearBrowsingData(0);
    assert.equal(await desktop.evaluate(() => globalThis.browserResetMessage), 'Clear browsing data for this workspace?');
    assert.deepEqual(await readProfile(`${origin}/choose`), { stored: 'yes', cookie: 'fixture', tab: null, output: '' });
    await clearBrowsingData(1);
    await restoredStop.waitFor({ state: 'detached' });
    await restoredRight.getByRole('tabpanel').getByText('Enter a web address to preview a page here.').waitFor();
    assert.equal(await restoredTabs.count(), 2, 'Reset preserves the layout');
    assert.equal(await restoredAddress.inputValue(), `${origin}/choose`, 'Reset preserves the address');
    await restoredAddress.press('Enter');
    const ready = restoredShare.and(restored.locator(':enabled'));
    const draining = restoredRight.getByRole('alert').getByText(/clearing browser data/);
    // The blank replacement renders before asynchronous cookie clearing ends.
    await until(async () => {
      if (await ready.isVisible()) return true;
      if (await draining.isVisible()) await restoredAddress.press('Enter');
      return false;
    }, 'The preserved address opens once clearing browser data finishes');
    assert.deepEqual(await readProfile(`${origin}/choose`), { stored: null, cookie: null, tab: null, output: '' });
    assert.equal(await desktop.evaluate(async ({ session }, url) => (await session.defaultSession.cookies.get({ url, name: 'outside-profile' }))[0]?.value, origin), 'keep');
  } finally {
    try { await desktop?.close(); }
    finally {
      site.closeAllConnections();
      await new Promise((resolve) => site.close(resolve));
      try { if (coreStarted) await hc('server', 'stop', '--json'); }
      finally {
        if (fakeParent) await new Promise(resolve => fakeParent.close(resolve));
        await rm(scratch, { recursive: true, force: true });
        assert.equal(parentConnections, 0, 'The isolated Browser fixture must not contact the fake delegation parent');
      }
    }
  }
}

test('the Pi history module opens before and after compaction, quotes into Pi and can export HTML', { timeout: 45_000, skip: !hcBinary || !piBinary }, async () => {
  const scratch = await mkdtemp(path.join('/tmp', 'ws-pi-history-'));
  const root = path.join(scratch, 'workspace');
  const piHome = path.join(scratch, 'pi-home');
  const wrapper = path.join(scratch, 'pi-fixture');
  const history = path.join(scratch, 'session.jsonl');
  const fixture = path.join(scratch, 'fixture.ts');
  const draft = path.join(scratch, 'draft.txt');
  const env = { ...process.env, HC_SESSION: path.basename(scratch), XDG_RUNTIME_DIR: path.join(scratch, 'run') };
  for (const key of ['HC_SOCKET', 'HC_TERMINAL_ID']) delete env[key];
  for (const key of ['CONFIG', 'DATA', 'STATE', 'CACHE']) env[`XDG_${key}_HOME`] = path.join(scratch, key.toLowerCase());
  const hc = async (...args) => JSON.parse((await exec(hcBinary, args, { env, timeout: 8000 })).stdout);
  const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
  const launch = () => launchDesktop(path.join(scratch, 'profile'), { ...env, WORKSPACE_HC_BIN: hcBinary, WORKSPACE_PI_BIN: wrapper });
  let desktop;
  let coreStarted = false;
  try {
    await Promise.all([createFixture(root), mkdir(piHome), mkdir(env.XDG_RUNTIME_DIR, { mode: 0o700 })]);
    await writeFile(path.join(piHome, 'settings.json'), JSON.stringify({ compaction: { keepRecentTokens: 0 } }));
    await writeFile(fixture, `import { writeFileSync } from 'node:fs';
    import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
    export default function (pi) {
      pi.on('session_start', (_event, ctx) => {
        let snapshots = 0;
        ctx.ui.onTerminalInput((data) => {
          if (data !== '\\x1b[18~') return;
          writeFileSync(${JSON.stringify(draft)}, ctx.ui.getEditorText());
          ctx.ui.setStatus('draft-fixture', 'History draft recorded ' + ++snapshots);
          return { consume: true };
        });
      });
      pi.registerProvider('fixture', {
        baseUrl: 'http://127.0.0.1', apiKey: 'fixture', api: 'fixture-history',
        models: [{ id: 'offline-test', name: 'Offline Test', input: ['text'], contextWindow: 32000, maxTokens: 2048,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
        streamSimple(model) {
          const stream = createAssistantMessageEventStream();
          const content = [{ type: 'text', text: 'Automatically refreshed answer' }];
          const reply = { role: 'assistant', api: model.api, provider: model.provider, model: model.id,
            usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
            content, stopReason: 'stop', timestamp: Date.now() };
          stream.push({ type: 'start', partial: { ...reply, content: [] } });
          stream.push({ type: 'text_start', contentIndex: 0, partial: { ...reply, content: [{ type: 'text', text: '' }] } });
          stream.push({ type: 'text_delta', contentIndex: 0, delta: content[0].text, partial: reply });
          stream.push({ type: 'text_end', contentIndex: 0, content: content[0].text, partial: reply });
          stream.push({ type: 'done', reason: 'stop', message: reply });
          stream.end(reply);
          return stream;
        },
      });
      pi.on('session_before_compact', ({ preparation, customInstructions }) => customInstructions === 'cancel'
        ? { cancel: true }
        : { compaction: { summary: 'Fixture summary', firstKeptEntryId: '22222222', tokensBefore: preparation.tokensBefore } });
      pi.registerCommand('fixture-append', { handler: async () => {
        pi.sendMessage({ customType: 'fixture', content: 'Added after compaction', display: true });
      } });
    }`);
    const timestamp = '2025-01-01T10:00:00.000Z';
    const agent = { api: 'fixture-history', provider: 'fixture', model: 'offline-test', usage: {
      input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    } };
    const message = (id, parentId, payload) => ({ type: 'message', id, parentId, timestamp, message: { ...payload, timestamp: Date.parse(timestamp) } });
    const entries = [
      { type: 'session', version: 3, id: 'history-fixture', timestamp, cwd: await realpath(path.join(root, 'tasks/first')) },
      message('11111111', null, { role: 'user', content: 'Original before compaction' }),
      message('11111112', '11111111', { ...agent, role: 'assistant', stopReason: 'toolUse',
        content: [{ type: 'toolCall', id: 'fixture-call', name: 'read', arguments: { path: 'history.txt' } }] }),
      message('11111113', '11111112', { role: 'toolResult', toolCallId: 'fixture-call', toolName: 'read', isError: false,
        content: [{ type: 'text', text: 'Fixture tool output' }] }),
      message('11111114', '11111113', { ...agent, role: 'assistant', stopReason: 'stop',
        content: [{ type: 'text', text: '**Pi answer** before compaction.' }] }),
      message('22222222', '11111114', { role: 'user', content: 'Retained after compaction' }),
    ];
    await writeFile(history, entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n');
    await writeFile(wrapper, `#!/bin/sh\nexport PI_CODING_AGENT_DIR=${quote(piHome)}\nif [ "$1" = --export ]; then exec ${quote(piBinary)} "$@"; fi\nexec ${quote(piBinary)} --offline --no-approve --no-extensions --no-skills --no-themes --no-prompt-templates --session ${quote(history)} --model fixture/offline-test -e ${quote(fixture)} "$@"\n`, { mode: 0o700 });
    const core = await hc('server', 'start', '--json');
    coreStarted = true;
    assert.equal(core.live, 0);
    desktop = await launch();
    await desktop.evaluate(({ dialog, Menu, shell }, { root, openPiHistoryLabel }) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
      shell.openPath = async (file) => { globalThis.openedHistory = file; return ''; };
      Menu.prototype.popup = function ({ window, callback }) {
        this.items.find(({ label }) => label === openPiHistoryLabel)?.click({}, window, {});
        callback();
      };
    }, { root, openPiHistoryLabel });
    const page = await desktop.firstWindow();
    page.setDefaultTimeout(6500);
    await openWorkspaceFromMenu(desktop);
    await page.getByRole('button', { name: /^First task/ }).click();
    const rows = page.locator('.xterm-rows');
    const historyButton = page.getByRole('button', { name: 'Open full conversation history' });
    const input = page.locator('[data-terminal-input]');
    async function command(text) {
      await input.focus();
      await page.keyboard.insertText(text);
      await page.keyboard.press('Enter');
    }
    await rows.getByText('Original before compaction', { exact: true }).waitFor();
    assert.equal(await historyButton.count(), 0);
    const preview = page.getByRole('region', { name: 'Pi conversation history' });
    await page.getByRole('tab', { name: 'first', exact: true }).click({ button: 'right' });
    await preview.getByText('Original before compaction', { exact: true }).waitFor();
    await preview.getByText('Pi answer', { exact: true }).waitFor();
    assert.equal(await preview.getByText('Conversation context compacted', { exact: true }).count(), 0);
    await command('Ask Pi to refresh its history');
    await preview.getByText('Automatically refreshed answer', { exact: true }).waitFor();
    await command('/compact cancel');
    await rows.getByText('Compaction cancelled', { exact: false }).waitFor();
    assert.equal(await historyButton.count(), 0);
    await command('/compact');
    try { await historyButton.waitFor(); }
    catch (error) { throw new Error(`History button did not appear:\n${await rows.innerText()}`, { cause: error }); }
    await historyButton.click();
    await preview.getByText('Original before compaction', { exact: true }).waitFor();
    assert.equal(await preview.count(), 1, 'The compacted-history shortcut reuses the preview opened from the menu');
    assert.equal(await preview.getByText('Fixture tool output').count(), 0);
    await preview.getByText('1 tool operation', { exact: true }).click();
    await preview.getByText('read', { exact: true }).click();
    await preview.getByText('Fixture tool output', { exact: true }).waitFor();
    await preview.getByText('Conversation context compacted', { exact: true }).click();
    await preview.getByText('Fixture summary', { exact: true }).waitFor();
    await command('/fixture-append');
    await rows.getByText('Added after compaction', { exact: false }).waitFor();
    await preview.getByRole('button', { name: 'Refresh history' }).click();
    await preview.getByText('Added after compaction', { exact: true }).waitFor();
    const response = preview.getByRole('article', { name: 'Pi message' });
    await response.getByText('Pi answer', { exact: true }).click();
    await preview.getByRole('button', { name: 'Comment on selection' }).click();
    await preview.getByRole('textbox', { name: 'Review comment' }).fill('A note about the old answer.');
    await preview.getByRole('button', { name: 'Add comment', exact: true }).click();
    await preview.getByText('A note about the old answer.', { exact: true }).waitFor();
    await preview.getByRole('button', { name: 'Review notes (1)' }).click();
    await response.getByText('Pi answer', { exact: true }).click();
    await preview.getByRole('button', { name: 'Add selection to Pi draft' }).click();
    await page.getByRole('dialog', { name: 'Choose Pi draft' }).getByRole('button', { name: /^Source Pi/ }).click();
    await page.waitForFunction((element) => document.activeElement === element, await input.elementHandle());
    const nativePasteAllowed = await input.evaluate((element) => {
      const key = { key: 'v', code: 'KeyV', metaKey: true, bubbles: true, cancelable: true };
      const allowed = element.dispatchEvent(new KeyboardEvent('keydown', key));
      if (allowed) {
        // Model the browser's paste event without touching the system clipboard.
        const clipboardData = new DataTransfer();
        clipboardData.setData('text/plain', '\nClipboard first line\nClipboard second line\n');
        element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
      }
      element.dispatchEvent(new KeyboardEvent('keyup', key));
      return allowed;
    });
    assert.equal(nativePasteAllowed, true, 'xterm must not cancel Cmd+V while Pi is using Kitty keyboard mode');
    await page.keyboard.insertText('Shift Enter first line');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.insertText('Shift Enter second line');
    await page.keyboard.press('F7');
    await rows.getByText('History draft recorded 1', { exact: false }).waitFor();
    const editorText = await readFile(draft, 'utf8');
    assert.match(editorText, /\[Text note\][\s\S]*workspace:\/\/pi\/response\/history-fixture\/11111114[\s\S]*Pi answer before compaction/);
    assert.match(editorText, /Clipboard first line\nClipboard second line/, 'Paste inserts multiline text into the draft without submitting');
    assert.match(editorText, /Shift Enter first line\nShift Enter second line/, 'Shift+Enter inserts a newline without submitting the draft');
    assert.equal(await desktop.evaluate(() => globalThis.openedHistory), undefined, 'Opening the module does not launch the browser');
    await preview.getByRole('button', { name: 'Export HTML' }).click();
    let output;
    const deadline = Date.now() + 8000;
    while (!(output = await desktop.evaluate(() => globalThis.openedHistory)) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.ok(output, `No history file was opened: ${await page.getByRole('status').allTextContents()}`);
    const { stat } = require('node:fs/promises');
    assert.equal((await stat(path.dirname(output))).mode & 0o077, 0);
    await assert.rejects(stat(path.join(path.dirname(output), 'history.jsonl')), { code: 'ENOENT' });
    const html = await readFile(output, 'utf8');
    const [, encoded] = html.match(/id="session-data" type="application\/json">([^<]+)</);
    const { entries: exported } = JSON.parse(Buffer.from(encoded, 'base64').toString());
    assert.deepEqual(exported.filter((entry) => entry.message?.role === 'user').map((entry) => entry.message.content), [
      'Original before compaction', 'Retained after compaction', [{ type: 'text', text: 'Ask Pi to refresh its history' }],
    ]);
    assert.ok(exported.some((entry) => entry.type === 'compaction' && entry.summary === 'Fixture summary'));
    assert.ok(exported.some((entry) => entry.type === 'custom_message' && entry.content === 'Added after compaction'));
    const historyTab = page.getByRole('tab', { name: 'Pi History', exact: true, selected: true });
    const moduleId = await historyTab.evaluate(tab => tab.id.split('-module-')[1]);
    const historyZone = await historyTab.evaluate(tab => tab.closest('[data-zone-id]').dataset.zoneId);
    await desktop.close();
    desktop = undefined;
    await assert.rejects(stat(output), { code: 'ENOENT' });
    desktop = await launch();
    const reopened = await desktop.firstWindow();
    await reopened.getByRole('button', { name: 'Open full conversation history' }).waitFor({ timeout: 6500 });
    const restoredTab = reopened.getByRole('tab', { name: 'Pi History', exact: true, selected: true });
    assert.equal(await restoredTab.evaluate(tab => tab.id.split('-module-')[1]), moduleId);
    assert.equal(await restoredTab.evaluate(tab => tab.closest('[data-zone-id]').dataset.zoneId), historyZone);
    await reopened.getByRole('region', { name: 'Pi conversation history' }).getByText('Added after compaction', { exact: true }).waitFor();
    await reopened.locator('[data-terminal-input]').focus();
    await reopened.keyboard.press('Shift+Enter');
    await reopened.keyboard.insertText('Shift Enter after reattach');
    await reopened.keyboard.press('F7');
    await reopened.locator('.xterm-rows').getByText('History draft recorded 2', { exact: false }).waitFor({ timeout: 6500 });
    assert.equal(await readFile(draft, 'utf8'), `${editorText}\nShift Enter after reattach`, 'Reattachment restores negotiated keys without losing the draft');
  } finally {
    try { await desktop?.close(); }
    finally {
      try { if (coreStarted) await hc('server', 'stop', '--json'); }
      finally { await rm(scratch, { recursive: true, force: true }); }
    }
  }
});

test('Pi message colors follow the app theme without restarting Pi', { timeout: 45_000, skip: !hcBinary || !piBinary }, async () => {
  const scratch = await mkdtemp(path.join('/tmp', 'ws-theme-'));
  const root = path.join(scratch, 'workspace');
  const piHome = path.join(scratch, 'pi-home');
  const history = path.join(scratch, 'theme.jsonl');
  const wrapper = path.join(scratch, 'pi-fixture');
  const env = { ...process.env, HC_SESSION: path.basename(scratch), XDG_RUNTIME_DIR: path.join(scratch, 'run') };
  for (const key of ['HC_SOCKET', 'HC_TERMINAL_ID', 'COLORFGBG']) delete env[key];
  for (const key of ['CONFIG', 'DATA', 'STATE', 'CACHE']) env[`XDG_${key}_HOME`] = path.join(scratch, key.toLowerCase());
  const hc = async (...args) => JSON.parse((await exec(hcBinary, args, { env, timeout: 8000 })).stdout);
  const launch = () => launchDesktop(path.join(scratch, 'profile'), { ...env, WORKSPACE_HC_BIN: hcBinary, WORKSPACE_PI_BIN: wrapper });
  async function piPid() {
    const { terminals } = await hc('ls', '--json');
    assert.equal(terminals.length, 1);
    const { pid, argv } = await hc('get', terminals[0].address, '--json');
    assert.equal(argv[0], wrapper);
    assert.ok(pid);
    return pid;
  }
  const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
  const text = 'Theme fixture message';
  let desktop;
  let coreStarted = false;

  async function expectMessageTheme(page, theme) {
    // Check the message's own ANSI background, not xterm's default background.
    await page.waitForFunction(({ text, theme }) => [...document.querySelectorAll('.xterm-rows span')].some((span) => {
      if (!span.textContent.includes(text)) return false;
      const rgb = getComputedStyle(span).backgroundColor.match(/^rgb\((\d+), (\d+), (\d+)\)$/);
      return rgb && rgb.slice(1).every((channel) => theme === 'light' ? Number(channel) > 170 : Number(channel) < 85);
    }), { text, theme }, { timeout: 8000 });
  }

  try {
    await Promise.all([createFixture(root), mkdir(piHome), mkdir(env.XDG_RUNTIME_DIR, { mode: 0o700 })]);
    await writeFile(path.join(piHome, 'settings.json'), JSON.stringify({ theme: 'system', tuiMode: 'fullscreen' }));
    const timestamp = new Date().toISOString();
    await writeFile(history, [
      { type: 'session', version: 3, id: 'theme-fixture', timestamp, cwd: await realpath(path.join(root, 'tasks/first')) },
      { type: 'message', id: '12345678', parentId: null, timestamp, message: { role: 'user', content: text, timestamp: Date.parse(timestamp) } },
    ].map((entry) => JSON.stringify(entry)).join('\n') + '\n');
    await writeFile(wrapper, `#!/bin/sh\nexport PI_CODING_AGENT_DIR=${quote(piHome)}\nexec ${quote(piBinary)} --offline --no-approve --no-extensions --no-skills --no-prompt-templates --session ${quote(history)} "$@"\n`, { mode: 0o700 });
    const core = await hc('server', 'start', '--json');
    coreStarted = true;
    assert.equal(core.live, 0, 'Use only the isolated Herdr fixture');
    desktop = await launch();
    await desktop.evaluate(({ dialog }, fixture) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [fixture] }); }, root);
    const page = await desktop.firstWindow();
    await page.emulateMedia({ colorScheme: 'dark' });
    await applicationMenuItem(desktop, 'theme-light', { click: true });
    await page.locator('html[data-theme="light"]').waitFor({ state: 'attached' });
    await openWorkspaceFromMenu(desktop);
    await page.getByRole('button', { name: /^First task/ }).click();
    await expectMessageTheme(page, 'light');
    const pid = await piPid();

    await applicationMenuItem(desktop, 'theme-dark', { click: true });
    await expectMessageTheme(page, 'dark');
    await applicationMenuItem(desktop, 'theme-system', { click: true });
    await applicationMenuItem(desktop, 'theme-system', { checked: true });
    await page.emulateMedia({ colorScheme: 'light' });
    await expectMessageTheme(page, 'light');
    assert.equal(await piPid(), pid);

    // Leave Pi running with dark colors and reopen the app with a light system scheme.
    await page.emulateMedia({ colorScheme: 'dark' });
    await expectMessageTheme(page, 'dark');
    await desktop.close();
    desktop = await launch();
    const reopened = await desktop.firstWindow();
    await reopened.emulateMedia({ colorScheme: 'light' });
    await expectMessageTheme(reopened, 'light');
    assert.equal(await piPid(), pid);
  } finally {
    try { await desktop?.close(); }
    finally {
      try { if (coreStarted) await hc('server', 'stop', '--json'); }
      finally { await rm(scratch, { recursive: true, force: true }); }
    }
  }
});

test('Pi fullscreen renders and previews Kitty tool images through Herdr', { timeout: 45_000, skip: !hcBinary || !piBinary }, async () => {
  const scratch = await mkdtemp(path.join('/tmp', 'ws-kitty-'));
  const root = path.join(scratch, 'workspace');
  const piHome = path.join(scratch, 'pi-home');
  const history = path.join(scratch, 'kitty.jsonl');
  const wrapper = path.join(scratch, 'pi-fixture');
  const env = { ...process.env, HC_SESSION: path.basename(scratch), XDG_RUNTIME_DIR: path.join(scratch, 'run') };
  for (const key of ['HC_SOCKET', 'HC_TERMINAL_ID', 'PI_IMAGE_PROTOCOL']) delete env[key];
  for (const key of ['CONFIG', 'DATA', 'STATE', 'CACHE']) env[`XDG_${key}_HOME`] = path.join(scratch, key.toLowerCase());
  const hc = async (...args) => JSON.parse((await exec(hcBinary, args, { env, timeout: 8000 })).stdout);
  const launch = () => launchDesktop(path.join(scratch, 'profile'), { ...env, WORKSPACE_HC_BIN: hcBinary, WORKSPACE_PI_BIN: wrapper });
  const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
  let desktop;
  let coreStarted = false;

  async function waitForImage(page) {
    try {
      await page.waitForFunction(() => [...document.querySelectorAll('.workspace-kitty-overlay canvas')].some((canvas) => {
        if (!canvas.width || !canvas.height) return false;
        const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
        let red = false, yellow = false;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i] < 240 || data[i + 2] > 15 || data[i + 3] !== 255) continue;
          if (data[i + 1] < 15) red = true;
          if (data[i + 1] > 240) yellow = true;
          if (red && yellow) return true;
        }
        return false;
      }), undefined, { timeout: 6000 });
    } catch (error) {
      throw new Error(`Kitty image not rendered. Terminal contents:\n${await page.locator('.xterm-rows').innerText({ timeout: 1000 })}`, { cause: error });
    }
  }

  try {
    await Promise.all([createFixture(root), mkdir(piHome), mkdir(env.XDG_RUNTIME_DIR, { mode: 0o700 })]);
    await writeFile(path.join(piHome, 'settings.json'), JSON.stringify({ tuiMode: 'fullscreen', terminal: { showImages: true } }));
    const notePath = path.join(root, 'tasks/first/preview-note.md');
    await writeFile(notePath, '# Preview history note');
    const timestamp = Date.now();
    const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
    const reply = { role: 'assistant', api: 'openai-responses', provider: 'openai', model: 'gpt-4o', usage, stopReason: 'stop', timestamp };
    // 48 × 32 PNG with a red left half and a yellow right half.
    const data = 'iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAIAAADbtmxLAAAAMElEQVR42u3OMQkAAAwDsPo33ZkouwIRkDTZ6EaEhISEhISEhISEhISEhISEhD5DB6UT93mdqcouAAAAAElFTkSuQmCC';
    const messages = [
      { role: 'user', content: Array.from({ length: 120 }, (_, i) => `KITTY_HISTORY_${i}`).join('\n'), timestamp },
      { ...reply, content: [{ type: 'toolCall', id: 'read-image', name: 'read', arguments: { path: 'fixture.png' } }] },
      { role: 'toolResult', toolCallId: 'read-image', toolName: 'read', content: [{ type: 'image', data, mimeType: 'image/png' }], isError: false, timestamp },
      { ...reply, content: [{ type: 'text', text: 'Kitty image fixture ready' }] },
    ];
    const date = new Date(timestamp).toISOString();
    const entries = [{ type: 'session', version: 3, id: 'kitty-fixture', timestamp: date, cwd: await realpath(path.join(root, 'tasks/first')) },
      ...messages.map((message, i) => ({ type: 'message', id: `image-${i}`, parentId: i ? `image-${i - 1}` : null, timestamp: date, message }))];
    await writeFile(history, entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n');
    await writeFile(wrapper, `#!/bin/sh\nexport PI_CODING_AGENT_DIR=${quote(piHome)}\nexec ${quote(piBinary)} --offline --no-approve --no-extensions --no-skills --no-prompt-templates --session ${quote(history)} "$@"\n`, { mode: 0o700 });
    const core = await hc('server', 'start', '--json');
    coreStarted = true;
    assert.equal(core.live, 0, 'The test must never run against a user core');
    desktop = await launch();
    await desktop.evaluate(({ dialog }, fixture) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [fixture] }); }, root);
    const page = await desktop.firstWindow();
    page.setDefaultTimeout(6000);
    await openWorkspaceFromMenu(desktop);
    await page.getByRole('button', { name: /^First task/ }).click();
    await page.locator('.xterm-rows').getByText('Kitty image fixture ready', { exact: true }).waitFor();
    await waitForImage(page);
    const input = page.locator('[data-terminal-input]');
    await input.press('Control+Home');
    await page.locator('.xterm-rows').getByText('KITTY_HISTORY_0', { exact: true }).waitFor();
    await page.locator('.workspace-kitty-overlay canvas').waitFor({ state: 'detached' });
    await input.press('Control+End');
    await waitForImage(page);

    const zones = page.getByRole('region', { name: 'Zone', exact: true });
    await zones.first().getByRole('button', { name: 'Split side by side' }).click();
    const right = zones.nth(1);
    await right.getByRole('button', { name: 'Briefing', exact: true }).click();
    const briefing = right.getByRole('tab', { name: 'Briefing', exact: true });
    await briefing.waitFor();
    await input.focus();
    await waitForImage(page);

    const inlineImage = page.getByRole('button', { name: 'Open image preview' });
    await inlineImage.click();
    const preview = right.getByRole('region', { name: 'Image preview', exact: true });
    await preview.waitFor();
    assert.equal(await zones.count(), 2, 'Opening from the left reuses the existing right zone');
    assert.equal(await right.getByRole('tab', { name: 'Image preview', exact: true }).getAttribute('aria-selected'), 'true');
    assert.equal(await briefing.getAttribute('aria-selected'), 'false', 'The briefing remains as a tab');
    assert.equal(await input.evaluate((element) => document.activeElement === element), true, 'Opening a preview does not take keyboard focus from Pi');
    const rendered = preview.getByRole('img', { name: 'Terminal image' });
    const stage = preview.getByRole('group', { name: 'Pan and zoom image' });
    const imageHandle = await rendered.elementHandle();
    await page.waitForFunction((img) => img.naturalWidth === 48 && img.naturalHeight === 32, imageHandle);
    assert.ok((await preview.boundingBox()).x > (await input.boundingBox()).x, 'The preview opens to the right of Pi');
    const fitted = await rendered.boundingBox();
    await preview.getByRole('button', { name: 'Zoom in' }).click();
    await page.waitForFunction(({ img, width }) => img.getBoundingClientRect().width > width * 1.15, { img: imageHandle, width: fitted.width });
    const zoomed = await rendered.boundingBox();
    const { x, y, width, height } = await stage.boundingBox();
    const horizontal = zoomed.width > width + 2;
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + width / 2 + (horizontal ? 40 : 0), y + height / 2 + (horizontal ? 0 : 40), { steps: 3 });
    await page.mouse.up();
    const panned = await rendered.boundingBox();
    assert.ok(horizontal ? panned.x > zoomed.x + 2 : panned.y > zoomed.y + 2, 'Dragging pans the zoomed image');
    await page.mouse.wheel(0, -160);
    await page.waitForFunction(({ img, width }) => img.getBoundingClientRect().width > width, { img: imageHandle, width: zoomed.width });
    await preview.getByRole('button', { name: 'Fit image' }).click();
    await page.waitForFunction(({ img, width }) => Math.abs(img.getBoundingClientRect().width - width) < 1, { img: imageHandle, width: fitted.width });

    const previewSrc = await rendered.getAttribute('src');
    await input.press('Control+Home');
    await inlineImage.waitFor({ state: 'detached' });
    assert.equal(await rendered.getAttribute('src'), previewSrc, 'Scrolling the terminal does not remove the preview');
    await input.press('Control+End');
    await inlineImage.click();
    assert.equal(await page.getByRole('tab', { name: 'Image preview', exact: true }).count(), 1, 'A new click reuses the image module');
    const imageChoice = /Image\s+48 × 32/;
    await right.getByRole('button', { name: 'Add module' }).click();
    await page.getByRole('dialog', { name: 'Add module' }).getByRole('button', { name: 'Files', exact: true }).click();
    const files = right.getByLabel('Task files', { exact: true });
    await files.getByRole('button', { name: 'preview-note.md', exact: true }).click();
    await files.getByRole('heading', { name: 'Preview history note' }).waitFor();
    await right.getByRole('button', { name: 'Close Image preview', exact: true }).click();
    await files.getByRole('button', { name: 'Recent previews' }).click();
    await page.getByRole('dialog', { name: 'Recent previews' }).getByRole('button', { name: imageChoice }).first().click();
    await rendered.waitFor();
    const { terminals } = await hc('ls', '--json');
    assert.equal(terminals.length, 1);
    const { address } = terminals[0];
    const { pid } = await hc('get', address, '--json');
    assert.ok(pid);
    await page.getByRole('tab', { name: 'The Workspace', exact: true }).click();
    await desktop.close();
    desktop = await launch();
    const reopened = await desktop.firstWindow();
    reopened.setDefaultTimeout(6000);
    await reopened.getByRole('tab', { name: /^First task/ }).click();
    await reopened.locator('.xterm-rows').getByText('Kitty image fixture ready', { exact: true }).waitFor();
    await waitForImage(reopened);
    await reopened.getByRole('tab', { name: 'Image preview', exact: true, selected: true }).waitFor();
    const restoredPreview = reopened.getByRole('region', { name: 'Image preview', exact: true });
    await reopened.waitForFunction(() => document.querySelector('img[alt="Terminal image"]')?.naturalWidth === 48);
    const restoredFiles = reopened.getByLabel('Task files', { exact: true });
    await reopened.getByRole('tab', { name: 'Files', exact: true }).click();
    await restoredFiles.getByRole('heading', { name: 'Preview history note' }).waitFor();
    await restoredFiles.getByRole('button', { name: 'Recent previews' }).click();
    await reopened.getByRole('dialog', { name: 'Recent previews' }).getByRole('button', { name: imageChoice }).first().click();
    await restoredPreview.getByRole('button', { name: 'Recent previews' }).click();
    assert.equal(await reopened.getByRole('dialog', { name: 'Recent previews' }).getByRole('button').first().textContent().then((text) => text.startsWith('Image')), true);
    await reopened.getByRole('dialog', { name: 'Recent previews' }).getByRole('button', { name: /File\s+tasks\/first\/preview-note\.md/ }).click();
    await restoredFiles.getByRole('heading', { name: 'Preview history note' }).waitFor();
    assert.equal((await hc('get', address, '--json')).pid, pid, 'Reattachment must keep the same Pi process');
  } finally {
    try { await desktop?.close(); }
    finally {
      try { if (coreStarted) await hc('server', 'stop', '--json'); }
      finally { await rm(scratch, { recursive: true, force: true }); }
    }
  }
});

test('Files opens the right-clicked binary document in the default app without Pi', { timeout: 20_000 }, async t => {
  const scratch = await realpath(await mkdtemp(path.join(tmpdir(), 'workspace-default-app-')));
  const root = path.join(scratch, 'workspace');
  let desktop;
  t.after(async () => {
    try { await desktop?.close(); } finally { await rm(scratch, { recursive: true, force: true }); }
  });
  await createFixture(root);
  const name = 'Wynik #1.pdf';
  const file = path.join(root, name);
  await writeFile(file, Buffer.from([0, 255]));
  await writeFile(path.join(root, 'note.md'), '# Selected note');
  await writeFile(path.join(root, 'launch.command'), '');
  await symlink(file, path.join(root, 'linked.pdf'));
  desktop = await launchDesktop(path.join(scratch, 'profile'), { ...process.env, WORKSPACE_HC_BIN: path.join(scratch, 'missing-hc') });
  await desktop.evaluate(({ dialog, shell }, root) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
    globalThis.openedFiles = [];
    shell.openPath = async file => globalThis.openedFiles.push(file) === 1 ? '' : 'No associated application';
  }, root);
  const page = await desktop.firstWindow();
  page.setDefaultTimeout(5000);
  await openWorkspaceFromMenu(desktop);
  await page.getByRole('region', { name: 'Zone', exact: true }).first().getByRole('button', { name: 'Add module' }).click();
  await page.getByRole('dialog', { name: 'Add module' }).getByRole('button', { name: 'Files', exact: true }).click();
  const files = page.getByLabel('Workspace files', { exact: true });
  await files.getByRole('button', { name: 'note.md', exact: true }).click();
  const pdf = files.getByRole('button', { name, exact: true });
  const open = async () => {
    await pdf.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Open in Default App' }).click();
  };
  await open();
  await files.getByRole('heading', { name: 'Selected note' }).waitFor();
  await pdf.click();
  await files.getByText('This file is not UTF-8 text.').waitFor();
  await open();
  await files.getByText(/No associated application/).waitFor();
  for (const invalid of ['../outside', 'linked.pdf', 'tasks', '.git/config', 'launch.command', file]) {
    await assert.rejects(page.evaluate(([root, path]) => window.workspace.openWorkspaceFile(root, path), [root, invalid]));
  }
  assert.deepEqual(await desktop.evaluate(() => globalThis.openedFiles), [file, file]);
});

test('Files renders local HTML in an offline Browser tab and reuses it per file', { timeout: 30_000 }, async t => {
  const scratch = await realpath(await mkdtemp(path.join(tmpdir(), 'workspace-html-files-')));
  const root = path.join(scratch, 'workspace');
  const report = path.join(root, 'tasks/first/report');
  let hits = 0;
  const site = createHttpServer((_request, reply) => { hits++; reply.end('unexpected network request'); });
  let desktop;
  t.after(async () => {
    try { await desktop?.close(); }
    finally { site.close(); await rm(scratch, { recursive: true, force: true }); }
  });
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
  const remote = `http://127.0.0.1:${site.address().port}/outside`;
  await createFixture(root);
  await mkdir(path.join(report, 'assets'), { recursive: true });
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="17" height="12"><rect width="17" height="12"/></svg>';
  await writeFile(path.join(report, 'assets/main.css'), 'h1 {color: rgb(17, 34, 51)}');
  await writeFile(path.join(report, 'assets/image #1.svg'), svg);
  await writeFile(path.join(root, 'tasks/first/parent.svg'), svg);
  await symlink(path.join(root, 'tasks/first/parent.svg'), path.join(report, 'linked.svg'));
  const html = title => `<!doctype html><meta charset="utf-8"><title>${title}</title><link rel="stylesheet" href="assets/main.css">
    <h1>${title}</h1><script>document.body.dataset.executed = 'yes'; fetch('${remote}')</script>
    <img id="image" src="assets/image%20%231.svg"><img id="parent" src="../parent.svg"><img id="linked" src="linked.svg">
    <img id="external" src="${remote}"><iframe src="${remote}"></iframe><a id="leave" href="${remote}">Leave preview</a>`;
  const name = 'Raport #1.HTM';
  await writeFile(path.join(report, name), html('Local report'));
  await writeFile(path.join(report, 'other.html'), ' '.repeat(512 * 1024) + '<h1>Other report</h1>');
  await writeFile(path.join(root, 'index.html'), '<h1>Workspace report</h1>');
  await writeFile(path.join(report, 'notes.md'), '# Ordinary note');
  desktop = await launchDesktop(path.join(scratch, 'profile'), { ...process.env, WORKSPACE_HC_BIN: path.join(scratch, 'missing-hc') });
  await desktop.evaluate(({ dialog }, root) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] }); }, root);
  const page = await desktop.firstWindow();
  page.setDefaultTimeout(5000);
  await openWorkspaceFromMenu(desktop);
  await page.getByRole('button', { name: /^First task/ }).click();
  await page.getByRole('region', { name: 'Zone', exact: true }).getByRole('button', { name: 'Add module' }).click();
  await page.getByRole('dialog', { name: 'Add module' }).getByRole('button', { name: 'Files', exact: true }).click();
  const files = page.getByLabel('Task files', { exact: true });
  const entries = files.getByRole('group', { name: 'Directory entries' });
  const entry = name => entries.getByRole('button', { name, exact: true });
  const open = files.getByRole('button', { name: 'Open in Browser', exact: true });
  await entry('report').click();
  await entry('notes.md').click();
  await files.getByRole('heading', { name: 'Ordinary note' }).waitFor();
  assert.equal(await open.count(), 0);
  await entry(name).click();
  await open.click();
  const tab = page.getByRole('tab', { name, exact: true });
  await tab.waitFor();
  const tabId = await tab.getAttribute('id');
  const surface = page.getByRole('region', { name: 'Local HTML in Browser' });
  await surface.getByText('Offline', { exact: true }).waitFor();
  assert.equal(await surface.getByRole('button', { name: 'Share with Pi' }).count(), 0);
  const inspect = (name, title, probe) => desktop.evaluate(async ({ BrowserWindow }, { name, title, probe }) => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const view = BrowserWindow.getAllWindows()[0].contentView.children.find(v => v.webContents?.getURL().startsWith('workspace-html://')
        && v.webContents.getURL().endsWith('/' + encodeURIComponent(name)) && v.getVisible());
      if (view) {
        const contents = view.webContents;
        // DevTools can inspect a document whose own JavaScript is disabled.
        const debug = contents.debugger;
        if (!debug.isAttached()) debug.attach('1.3');
        const evaluate = async expression => {
          const reply = await debug.sendCommand('Runtime.evaluate', { expression, returnByValue: true });
          if (reply.exceptionDetails) throw new Error(JSON.stringify(reply.exceptionDetails));
          return reply.result.value;
        };
        const heading = await evaluate('document.querySelector("h1")?.textContent').catch(() => undefined);
        if (heading === title) return { id: contents.id, ...(probe && await evaluate(probe)) };
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error(`Local Browser did not render ${title}.`);
  }, { name, title, probe });
  const initial = await inspect(name, 'Local report', `({ css: getComputedStyle(document.querySelector('h1')).color,
    sizes: ['image', 'parent', 'linked', 'external'].map(id => document.getElementById(id).naturalWidth),
    executed: document.body.dataset.executed ?? false, preload: typeof window.workspace, node: typeof require })`);
  const { id: initialId, ...rendered } = initial;
  assert.deepEqual(rendered, { css: 'rgb(17, 34, 51)', sizes: [17, 0, 0, 0], executed: false, preload: 'undefined', node: 'undefined' });
  await desktop.evaluate(async ({ webContents }, id) => {
    await webContents.fromId(id).debugger.sendCommand('Runtime.evaluate', { expression: 'document.querySelector("#leave").click()' });
  }, initialId);
  assert.equal((await inspect(name, 'Local report')).id, initial.id, 'A remote link cannot replace the local preview');

  await entry('other.html').click();
  await files.getByText('Preview is limited to 512 KiB.', { exact: true }).waitFor();
  await open.click();
  const other = await inspect('other.html', 'Other report');
  assert.notEqual(other.id, initial.id);
  await entry(name).click();
  await open.click();
  assert.equal(await tab.count(), 1);
  assert.equal(await tab.getAttribute('id'), tabId);
  assert.equal((await inspect(name, 'Local report')).id, initial.id);
  await writeFile(path.join(report, name), html('Reloaded report'));
  await surface.getByRole('button', { name: 'Reload local HTML' }).click();
  assert.notEqual((await inspect(name, 'Reloaded report')).id, initial.id);
  await assert.rejects(page.evaluate(({ root, id }) => window.workspace.htmlPreviewCommand(root, id, { action: 'mount', path: '../outside.html' }),
    { root, id: randomUUID() }), /Invalid local Browser preview request/);

  await page.getByRole('tab', { name: 'The Workspace', exact: true }).click();
  const openWorkspaceHtml = async () => {
    await page.getByRole('region', { name: 'Zone', exact: true }).getByRole('button', { name: 'Add module' }).click();
    await page.getByRole('dialog', { name: 'Add module' }).getByRole('button', { name: 'Files', exact: true }).click();
    const workspaceFiles = page.getByLabel('Workspace files', { exact: true }).filter({ visible: true });
    await workspaceFiles.getByRole('button', { name: 'index.html', exact: true }).click();
    await workspaceFiles.getByRole('button', { name: 'Open in Browser', exact: true }).click();
    return inspect('index.html', 'Workspace report');
  };
  const dashboard = await openWorkspaceHtml();
  await page.getByRole('button', { name: 'New general tab' }).click();
  const create = page.getByRole('dialog', { name: 'New general tab' });
  await create.getByLabel('Tab name').fill('Reports');
  await create.getByRole('button', { name: 'Create tab' }).click();
  const general = await openWorkspaceHtml();
  assert.notEqual(general.id, dashboard.id);
  assert.equal(hits, 0);
});

test('Files opens the exact nested task Canvas and reuses its existing tab', { timeout: 30_000 }, async t => {
  const scratch = await realpath(await mkdtemp(path.join(tmpdir(), 'workspace-canvas-files-')));
  const root = path.join(scratch, 'workspace');
  const child = path.join(root, 'tasks/first/tasks/first-child');
  const artifactDir = path.join(child, 'artefacts/workflow');
  let desktop;
  t.after(async () => {
    try { await desktop?.close(); }
    finally { await rm(scratch, { recursive: true, force: true }); }
  });
  await createFixture(root, { nestedTask: true });
  await mkdir(artifactDir, { recursive: true });
  const node = '01a23c3b-348c-7b46-9400-e2397f738716';
  const diagram = name => JSON.stringify({ version: 1, nodes: [{ id: node, labels: ['Step'], props: { name } }], edges: [], layout: { [node]: { x: 30, y: 30 } } });
  const basename = 'model.canvas.json';
  const artifact = diagram('Artifact workflow');
  await writeFile(path.join(artifactDir, basename), artifact);
  await writeFile(path.join(child, basename), diagram('Root workflow'));
  await writeFile(path.join(child, 'readme.md'), '# Ordinary file');
  desktop = await launchDesktop(path.join(scratch, 'profile'), { ...process.env, WORKSPACE_HC_BIN: path.join(scratch, 'missing-hc') });
  await desktop.evaluate(({ dialog }, root) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] }); }, root);
  const page = await desktop.firstWindow();
  page.setDefaultTimeout(5000);
  await openWorkspaceFromMenu(desktop);
  await page.getByRole('button', { name: /^First task/ }).waitFor();
  await page.getByRole('region', { name: 'Zone', exact: true }).getByRole('button', { name: 'Add module' }).click();
  await page.getByRole('dialog', { name: 'Add module' }).getByRole('button', { name: 'Files', exact: true }).click();
  const files = page.getByLabel('Workspace files', { exact: true });
  const entries = files.getByRole('group', { name: 'Directory entries' });
  const entry = name => entries.getByRole('button', { name, exact: true });
  for (const directory of ['tasks', 'first', 'tasks', 'first-child']) await entry(directory).click();
  const open = files.getByRole('button', { name: 'Open in Canvas' });
  await entry('readme.md').click();
  await files.getByRole('heading', { name: 'Ordinary file' }).waitFor();
  assert.equal(await open.count(), 0);
  for (const directory of ['artefacts', 'workflow']) await entry(directory).click();
  await entry(basename).click();
  await open.click();

  const dashboard = page.getByRole('tab', { name: 'The Workspace', exact: true });
  const task = page.getByRole('tab', { name: 'Nested task', exact: true });
  await task.waitFor();
  assert.equal(await task.getAttribute('aria-selected'), 'true');
  const tab = page.getByRole('tab', { name: 'artefacts/workflow/model', exact: true });
  const canvas = page.getByRole('region', { name: 'Canvas', exact: true });
  await tab.waitFor();
  const tabId = await tab.getAttribute('id');
  try { await canvas.getByText('Artifact workflow', { exact: true }).waitFor(); }
  catch (error) { throw new Error(`Could not load the Canvas from Files: ${await canvas.innerText()}`, { cause: error }); }
  const transform = () => canvas.locator('.react-flow__viewport').evaluate(node => node.style.transform);
  const before = await transform();
  await canvas.getByRole('button', { name: /Zoom Out/i }).click();
  await page.waitForFunction(before => document.querySelector('.react-flow__viewport').style.transform !== before, before);
  const zoomed = await transform();
  await dashboard.click();
  await open.click();
  await canvas.getByText('Artifact workflow', { exact: true }).waitFor();
  assert.equal(await tab.count(), 1);
  assert.equal(await tab.getAttribute('id'), tabId);
  assert.equal(await transform(), zoomed);
  assert.equal(await readFile(path.join(artifactDir, basename), 'utf8'), artifact);

  await dashboard.click();
  for (let i = 0; i < 2; i++) await files.getByRole('button', { name: 'Parent folder' }).click();
  await entry(basename).click();
  await open.click();
  await canvas.getByText('Root workflow', { exact: true }).waitFor();
  assert.equal(await tab.count(), 1);
});

test('relative links in a Pi terminal open Files without leaving the workspace', { timeout: 30_000, skip: !hcBinary }, async t => {
  const scratch = await realpath(await mkdtemp('/tmp/ws-fl-'));
  const root = path.join(scratch, 'workspace');
  const fixturePi = path.join(scratch, 'fixture-pi');
  const env = { PATH: process.env.PATH, HOME: scratch, HC_SESSION: path.basename(scratch),
    XDG_RUNTIME_DIR: path.join(scratch, 'run'), XDG_CONFIG_HOME: path.join(scratch, 'config'), XDG_STATE_HOME: path.join(scratch, 'state'),
    WORKSPACE_TEST_APP_DIR: process.env.WORKSPACE_TEST_APP_DIR };
  const hc = async (...args) => (await exec(hcBinary, args, { env, timeout: 5000 })).stdout;
  let desktop;
  let coreStarted = false;
  t.after(async () => {
    try { await desktop?.close(); }
    finally {
      try { if (coreStarted) await hc('server', 'stop'); }
      finally { await rm(scratch, { recursive: true, force: true }); }
    }
  });
  await createFixture(root);
  await mkdir(path.join(root, 'tasks/first/artefacts'));
  await writeFile(path.join(root, 'tasks/first/artefacts/workflow notes.md'), '# Task workflow');
  await writeFile(path.join(scratch, 'outside.md'), '# Outside workspace');
  const links = [['workspace://task/second', 'Open second task'], ['artefacts/workflow%20notes.md', 'Workflow notes'], ['../../../outside.md', 'Outside link']];
  const body = links.map(([href, label]) => `\\033]8;;${href}\\033\\\\${label}\\033]8;;\\033\\\\\\r\\n`).join('');
  const mouseLog = path.join(scratch, 'mouse.log');
  await writeFile(fixturePi, `#!/bin/sh\nstty raw -echo\nprintf '%b' '\\033[?1002h\\033[?1006h${body}'\nexec cat >> '${mouseLog}'\n`, { mode: 0o700 });
  const core = JSON.parse(await hc('server', 'start', '--json'));
  coreStarted = true;
  assert.equal(core.live, 0, 'Never run against a user core');
  desktop = await launchDesktop(path.join(scratch, 'profile'), { ...env, WORKSPACE_HC_BIN: hcBinary, WORKSPACE_PI_BIN: fixturePi });
  await desktop.evaluate(({ dialog }, root) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] }); }, root);
  const page = await desktop.firstWindow();
  page.setDefaultTimeout(5000);
  await openWorkspaceFromMenu(desktop);
  await page.getByRole('button', { name: /^First task/ }).click();
  const piTab = page.getByRole('tab', { name: 'first', exact: true });
  const terminal = page.getByRole('region', { name: 'Zone', exact: true }).filter({ has: piTab });
  await clickTerminalLink(page, terminal, 'Open second task');
  await page.getByRole('tab', { name: 'Second task' }).waitFor();
  await page.getByRole('tab', { name: 'First task' }).click();
  const events = [...(await readFile(mouseLog, 'utf8')).matchAll(/\x1b\[<0;(\d+;\d+)([Mm])/g)];
  assert.deepEqual(events.map(match => match[2]), ['M', 'm']);
  assert.equal(events[1][1], events[0][1], 'Switching tabs must not turn a link click into a drag in Pi');
  await clickTerminalLink(page, terminal, 'Workflow notes');
  const files = page.getByLabel('Task files', { exact: true });
  await files.getByRole('heading', { name: 'Task workflow' }).waitFor();
  await piTab.click();
  await clickTerminalLink(page, terminal, 'Outside link');
  await terminal.getByText('Path is outside the workspace.', { exact: true }).waitFor();
  assert.equal(await page.getByRole('heading', { name: 'Outside workspace' }).count(), 0);
});

test('a terminal Canvas link renders an isolated, interactive Canvas beside the conversation', {
  timeout: 35_000, skip: process.platform !== 'darwin' || !hcBinary || process.env.WORKSPACE_TEST_CURSOR_CANVAS !== '1',
}, async () => {
  // Herdr's Unix sockets must fit within Darwin's 103-byte limit.
  const scratch = await realpath(await mkdtemp('/tmp/wcv-'));
  const root = path.join(scratch, 'workspace');
  const home = path.join(scratch, 'fixture-home');
  const canvases = path.join(home, '.cursor/projects/synthetic/canvases');
  const artifact = path.join(canvases, 'Synthetic report.canvas.tsx');
  const pages = path.join(canvases, 'Synthetic pages.canvas.tsx');
  const ordinary = path.join(scratch, 'ordinary.tsx');
  const fixturePi = path.join(scratch, 'fixture-pi');
  const env = { ...process.env, HC_SESSION: path.basename(scratch), XDG_RUNTIME_DIR: path.join(scratch, 'run'),
    XDG_CONFIG_HOME: path.join(scratch, 'config'), XDG_STATE_HOME: path.join(scratch, 'state') };
  for (const key of Object.keys(env)) {
    if (key.startsWith('WORKSPACE_DELEGATION_') || ['HC_SOCKET', 'HC_TERMINAL_ID', 'HC_TERMINAL_SOCKET', 'WORKSPACE_PI_PREVIEW_SOCKET'].includes(key)) delete env[key];
  }
  const hc = async (...args) => (await exec(hcBinary, args, { env, timeout: 5000 })).stdout;
  const quote = value => `'${value.replaceAll("'", "'\\''")}'`;
  const oscLink = (href, label) => `\\033]8;;${href}\\033\\\\${label}\\033]8;;\\033\\\\\\r\\n`;
  let coreStarted = false;
  let desktop;
  const stun = createSocket('udp4');
  const http = createHttpServer((_request, reply) => { networkHits++; reply.end('unexpected request'); });
  let networkHits = 0;
  stun.on('message', () => networkHits++);
  try {
    await new Promise(resolve => stun.bind(0, '127.0.0.1', resolve));
    await new Promise(resolve => http.listen(0, '127.0.0.1', resolve));
    await createFixture(root);
    await mkdir(canvases, { recursive: true });
    await writeFile(ordinary, 'export const notACanvas = true;');
    await writeFile(artifact, `
      import { H1 as Heading, BarChart, Button, useState } from 'cursor/canvas';
      export default function Report() {
        const [count, setCount] = useState(1);
        return <><Heading>Synthetic Canvas rendered</Heading>
          <figure aria-label="Synthetic requests by day">
            <BarChart categories={['Mon', 'Tue']} series={[{ name: 'Requests', data: [25, 30] }]} height={160} />
            <figcaption>Requests (count) by day · Synthetic fixture</figcaption>
          </figure>
          <Button onClick={() => setCount(count + 1)}>Count {count}</Button></>;
      }
    `);
    await writeFile(pages, `
      import { Page, Text } from 'cursor/pages';
      export default function Report() { return <Page title="Synthetic Cursor Pages"><Text>Rendered in the newer kit.</Text></Page>; }
    `);
    const bare = artifact.replaceAll(' ', '%20');
    const links = [[bare, 'Canvas absolute path'], [pathToFileURL(artifact).href, 'Canvas file URI'], [`vscode://file${bare}`, 'Canvas editor URI'],
      [pathToFileURL(ordinary).href, 'Ordinary file URI'], ['https://example.invalid/', 'Ordinary web URI'], ['workspace://task/second', 'Open second task'],
      [`cursor://file${pages.replaceAll(' ', '%20')}`, 'Canvas Pages URI']];
    await writeFile(fixturePi, `#!/bin/sh\nprintf '%b' ${quote(links.map(([href, label]) => oscLink(href, label)).join(''))}\nwhile IFS= read -r line; do :; done\n`, { mode: 0o700 });
    const core = JSON.parse(await hc('server', 'start', '--json'));
    coreStarted = true;
    assert.equal(core.live, 0, 'Never run against a user core');
    desktop = await launchDesktop(path.join(scratch, 'profile'), { ...env, WORKSPACE_HC_BIN: hcBinary, WORKSPACE_PI_BIN: fixturePi });
    await desktop.evaluate(({ app, dialog, shell }, { root, home }) => {
      app.setPath('home', home);
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
      globalThis.canvasExternal = [];
      shell.openExternal = async href => { globalThis.canvasExternal.push(href); };
      shell.openPath = async file => { globalThis.canvasExternal.push(file); return ''; };
    }, { root, home });
    const page = await desktop.firstWindow();
    await openWorkspaceFromMenu(desktop);
    await page.getByRole('button', { name: /^First task/ }).click();
    const panel = page.getByRole('tabpanel');
    const zones = panel.getByRole('region', { name: 'Zone', exact: true });
    const terminal = zones.filter({ has: page.getByRole('tab', { name: 'first', exact: true }) });
    const preview = panel.getByRole('region', { name: 'Canvas preview' });
    const input = await terminal.locator('[data-terminal-input]').elementHandle({ timeout: 5000 });
    let lastId;
    async function openRenderedCanvas(label, title) {
      await clickTerminalLink(page, terminal, label);
      await preview.waitFor();
      const guest = await desktop.evaluate(async ({ BrowserWindow }, { previous, title }) => {
        const { contentView } = BrowserWindow.getAllWindows()[0];
        const deadline = Date.now() + 5000;
        let last;
        while (Date.now() < deadline) {
          const view = contentView.children.find(child => child.webContents?.getURL().startsWith('workspace-canvas://') && child.webContents.id !== previous);
          if (view?.getVisible()) {
            const heading = await view.webContents.executeJavaScript('document.querySelector("h1")?.textContent ?? document.body.innerText');
            last = heading;
            if (heading === title) return { id: view.webContents.id, heading, bounds: view.getBounds() };
          }
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        return { last };
      }, { previous: lastId, title });
      assert.equal(guest.heading, title, JSON.stringify({ guest, preview: await preview.innerText() }));
      assert.equal(await zones.count(), 2);
      assert.ok(guest.bounds.x >= (await terminal.boundingBox()).x + (await terminal.boundingBox()).width, 'Canvas sits beside the terminal');
      assert.equal(await input.evaluate(node => node.isConnected && document.activeElement === node), true);
      lastId = guest.id;
    }
    for (const [, label] of links.slice(0, 3)) await openRenderedCanvas(label, 'Synthetic Canvas rendered');
    const probe = await desktop.evaluate(async ({ webContents }, { id, file, httpPort, stunPort }) => {
      const guest = webContents.fromId(id);
      return guest.executeJavaScript(`(async () => {
        const tags = [typeof require, typeof process, typeof window.workspace, self.origin];
        const fileBlocked = await fetch(${JSON.stringify(file)}).then(() => false, () => true);
        const httpBlocked = await fetch('http://127.0.0.1:${httpPort}/').then(() => false, () => true);
        const peer = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:${stunPort}' }] });
        peer.createDataChannel('fixture');
        await peer.setLocalDescription(await peer.createOffer());
        await new Promise(resolve => setTimeout(resolve, 200));
        const state = peer.iceConnectionState;
        peer.close();
        let payload = false;
        addEventListener('drop', () => { payload = true; }, true);
        document.body.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }));
        const child = document.createElement('iframe');
        document.body.append(child);
        const childAccessible = child.contentDocument !== null;
        child.remove();
        let documentBlocked = false;
        try { document.open(); } catch { documentBlocked = true; }
        document.querySelector('button').click();
        await new Promise(resolve => setTimeout(resolve, 50));
        return { tags, fileBlocked, httpBlocked, state, payload, childAccessible, documentBlocked,
          chart: !!document.querySelector('figure svg'), button: document.querySelector('button').textContent };
      })()`);
    }, { id: lastId, file: pathToFileURL(ordinary).href, httpPort: http.address().port, stunPort: stun.address().port });
    assert.deepEqual(probe, { tags: ['undefined', 'undefined', 'undefined', 'null'], fileBlocked: true, httpBlocked: true,
      state: 'failed', payload: false, childAccessible: false, documentBlocked: true, chart: true, button: 'Count 2' });
    assert.equal(networkHits, 0);
    for (const [, label] of links.slice(3, 5)) await clickTerminalLink(page, terminal, label);
    assert.equal(await panel.getByRole('tab', { name: 'Canvas', exact: true }).count(), 1);
    assert.deepEqual(await desktop.evaluate(() => globalThis.canvasExternal), []);
    await clickTerminalLink(page, terminal, 'Open second task');
    await page.getByRole('tab', { name: /^Second task/, selected: true }).waitFor();
    await page.getByRole('tab', { name: /^First task/ }).click();
    await openRenderedCanvas('Canvas Pages URI', 'Synthetic Cursor Pages');
    await zones.filter({ has: page.getByRole('region', { name: 'Canvas preview' }) }).getByRole('button', { name: 'Close Canvas' }).click();
    assert.equal(await zones.count(), 1);
    assert.equal(await desktop.evaluate(({ webContents }, id) => webContents.fromId(id) == null, lastId), true);
  } finally {
    await desktop?.close();
    if (coreStarted) await hc('server', 'stop');
    stun.close();
    http.close();
    await rm(scratch, { recursive: true, force: true });
  }
});

test('turn completion notifications and sound are independent and persist across relaunch', { timeout: 35_000, skip: !hcBinary || process.platform === 'win32' }, async t => {
  const scratch = await mkdtemp('/tmp/ws-turn-notify-');
  const root = path.join(await realpath(scratch), 'workspace');
  const profile = path.join(scratch, 'profile');
  const pi = path.join(scratch, 'pi-fixture');
  const env = { ...process.env, HC_SESSION: path.basename(scratch), XDG_RUNTIME_DIR: path.join(scratch, 'run') };
  for (const key of ['HC_SOCKET', 'HC_TERMINAL_ID', 'HC_TERMINAL_SOCKET']) delete env[key];
  for (const key of ['CONFIG', 'DATA', 'STATE', 'CACHE']) env[`XDG_${key}_HOME`] = path.join(scratch, key.toLowerCase());
  const hc = async (...args) => JSON.parse((await exec(hcBinary, args, { env, timeout: 8000 })).stdout);
  let desktop;
  let coreStarted = false;
  t.after(async () => {
    try { await desktop?.close(); }
    finally {
      try { if (coreStarted) await hc('server', 'stop', '--json'); }
      finally { await rm(scratch, { recursive: true, force: true }); }
    }
  });
  await Promise.all([mkdir(env.XDG_RUNTIME_DIR, { mode: 0o700 }), createFixture(root), writeFile(pi, `#!/bin/sh
printf 'Turn fixture ready\\n'
while IFS= read -r state; do
  case "$state" in working|done) printf '\\033]7501;state=%s\\007' "$state" ;; esac
done
`, { mode: 0o700 })]);
  const core = await hc('server', 'start', '--json');
  coreStarted = true;
  assert.equal(core.live, 0, 'Use only the isolated test core');
  const launch = () => launchDesktop(profile, { ...env, WORKSPACE_HC_BIN: hcBinary, WORKSPACE_PI_BIN: pi });
  desktop = await launch();
  await desktop.evaluate(({ dialog, Notification, shell }, root) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
    const delivery = globalThis.turnDelivery = [];
    Notification.prototype.show = function () { delivery.push({ body: this.body, silent: this.silent, sound: this.sound }); };
    shell.beep = () => delivery.push('beep');
    const processes = process.getBuiltinModule('node:child_process');
    const execFile = processes.execFile;
    processes.execFile = function (file, args, options, callback) {
      if (file !== '/usr/bin/afplay') return execFile.apply(this, arguments);
      delivery.push(args[0]);
      callback(null, '', '');
    };
  }, root);
  const page = await desktop.firstWindow();
  page.setDefaultTimeout(6000);
  const notification = 'turn-completion-notification';
  const sound = 'turn-completion-sound';
  const setOption = async (id, checked) => {
    assert.equal((await applicationMenuItem(desktop, id, { click: true, checked: !checked })).type, 'checkbox');
    await applicationMenuItem(desktop, id, { checked });
  };
  const complete = async (name, kind) => {
    const panel = page.getByRole('tabpanel', { name });
    const input = panel.locator('[data-terminal-input]');
    await panel.locator('.xterm-rows').getByText('Turn fixture ready').waitFor();
    for (const state of ['working', 'done']) {
      await input.focus();
      await page.keyboard.insertText(state);
      await page.keyboard.press('Enter');
      await page.waitForFunction(async ({ root, kind, state }) => (await window.workspace.getAgentActivity(root))
        .some(entry => entry.context.kind === kind && entry.activity.state === state), { root, kind, state });
    }
    return desktop.evaluate(() => globalThis.turnDelivery.splice(0));
  };
  await applicationMenuItem(desktop, notification, { checked: true });
  await applicationMenuItem(desktop, sound, { checked: true });
  await openWorkspaceFromMenu(desktop);
  await page.getByRole('button', { name: 'New general tab' }).click();
  await page.getByRole('textbox', { name: 'Tab name' }).fill('General agent');
  await page.getByRole('button', { name: 'Create tab', exact: true }).click();
  const combined = await complete('General agent', 'workspace');
  assert.equal(combined.length, 1);
  assert.equal(combined[0].body, 'General tab');
  assert.equal(combined[0].silent, false);
  if (process.platform === 'darwin') assert.equal(combined[0].sound, 'Glass');

  await page.getByRole('tab', { name: 'The Workspace', exact: true }).click();
  await page.getByRole('button', { name: /^First task/ }).click();
  await setOption(sound, false);
  const silent = await complete(/^First task/, 'task');
  assert.equal(silent.length, 1);
  assert.equal(silent[0].body, 'first');
  assert.equal(silent[0].silent, true);
  await setOption(notification, false);
  assert.deepEqual(await complete(/^First task/, 'task'), []);
  await setOption(sound, true);
  const soundOnly = process.platform === 'darwin' ? '/System/Library/Sounds/Glass.aiff' : 'beep';
  assert.deepEqual(await complete(/^First task/, 'task'), [soundOnly]);

  await desktop.close();
  desktop = undefined;
  desktop = await launch();
  await applicationMenuItem(desktop, notification, { checked: false });
  await applicationMenuItem(desktop, sound, { checked: true });
});

test('new terminals are independent and saved terminals survive Electron restart', { timeout: 60_000, skip: !hcBinary || !piBinary }, async () => {
  const scratch = await mkdtemp(path.join('/tmp', 'ws-hc-'));
  const root = path.join(scratch, 'workspace');
  const wrapper = path.join(scratch, 'pi-fixture');
  const history = path.join(scratch, 'old-conversation.jsonl');
  const stimulus = path.join(scratch, 'activity.txt');
  const draftSnapshot = path.join(scratch, 'draft.txt');
  const extension = path.join(scratch, 'test-activity.ts');
  const env = { ...process.env, HC_SESSION: path.basename(scratch) };
  for (const key of ['HC_SOCKET', 'HC_TERMINAL_ID']) delete env[key];
  for (const key of ['CONFIG', 'DATA', 'STATE', 'CACHE']) env[`XDG_${key}_HOME`] = path.join(scratch, key.toLowerCase());
  env.XDG_RUNTIME_DIR = path.join(scratch, 'run');
  let desktop;
  let coreStarted = false;
  async function hc(...args) {
    return (await exec(hcBinary, args, { env, timeout: 8000 })).stdout;
  }
  const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
  try {
    await mkdir(env.XDG_RUNTIME_DIR, { mode: 0o700 });
    await createFixture(root);
    await writeFile(stimulus, '');
    await writeFile(extension, `
      import { readFileSync, unwatchFile, watchFile, writeFileSync } from 'node:fs';
      import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
      export default function(pi) {
        const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
        pi.registerProvider('fixture', {
          baseUrl: 'http://127.0.0.1', apiKey: 'fixture', api: 'fixture-preview-chat',
          models: [{ id: 'offline-test', name: 'Offline Test', reasoning: false, input: ['text'], cost, contextWindow: 32000, maxTokens: 2048 }],
          streamSimple(model) {
            const stream = createAssistantMessageEventStream();
            const content = [{ type: 'text', text: '## New offline answer' }];
            const reply = { role: 'assistant', api: model.api, provider: model.provider, model: model.id,
              usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { ...cost, total: 0 } },
              content, stopReason: 'stop', timestamp: Date.now() };
            stream.push({ type: 'start', partial: { ...reply, content: [] } });
            stream.push({ type: 'text_start', contentIndex: 0, partial: { ...reply, content: [{ type: 'text', text: '' }] } });
            stream.push({ type: 'text_delta', contentIndex: 0, delta: content[0].text, partial: reply });
            stream.push({ type: 'text_end', contentIndex: 0, content: content[0].text, partial: reply });
            stream.push({ type: 'done', reason: 'stop', message: reply });
            stream.end(reply);
            return stream;
          },
        });
        let terminalInput = '';
        let wheelRun = 0;
        // Pi consumes fullscreen mouse events before extension input handlers see them.
        const collectInput = (chunk) => { terminalInput = (terminalInput + chunk).slice(-65536); };
        pi.on('session_start', (_event, ctx) => {
          process.stdin.prependListener('data', collectInput);
          ctx.ui.onTerminalInput((data) => {
            if (data === '\\x1b[18~') {
              writeFileSync(${JSON.stringify(draftSnapshot)}, ctx.ui.getEditorText());
              ctx.ui.setStatus('draft-fixture', 'Draft recorded');
              return { consume: true };
            }
            if (data === '\\x1b[17~') {
              const reports = terminalInput.match(/\\x1b\\[<65;\\d+;\\d+M/g) ?? [];
              terminalInput = '';
              ctx.ui.setStatus('wheel-fixture', 'Wheel reports ' + (++wheelRun) + ': ' + reports.length);
              return { consume: true };
            }
          });
        });
        const stimulusPath = ${JSON.stringify(stimulus)};
        const reportActivity = () => {
          const [state, question, id, pid] = readFileSync(stimulusPath, 'utf8').split(' ');
          if (pid && Number(pid) !== process.pid) return;
          if (state !== '-') process.stdout.write('\\x1b]7501;state=' + state + '\\x1b\\\\');
          if (question !== '-') pi.events.emit('rpiv:ask-user:blocked', { active: question === 'open', toolCallId: id });
        };
        watchFile(stimulusPath, { interval: 50, persistent: false }, reportActivity);
        pi.on('session_shutdown', () => {
          process.stdin.off('data', collectInput);
          unwatchFile(stimulusPath, reportActivity);
        });
      }
    `);
    const timestamp = '2025-01-01T10:00:00.000Z';
    const docsHref = 'https://example.invalid/docs?mode=copy#links';
    const originalMarkdown = `## Old answer before installation\n\n[Fixture docs](${docsHref}) · [Local file](file:///tmp/example.md)\n\n[Open retired task](workspace://task/retired) · [Missing task](workspace://task/does-not-exist)\n\n| Item | Count |\n| --- | --- |\n| Fixture | 42 |`;
    const oldSession = [
      { type: 'session', version: 3, id: 'conversation-before-workspace', timestamp, cwd: await realpath(path.join(root, 'tasks/first')) },
      { type: 'message', id: 'a0b1c2d3', parentId: null, timestamp, message: { role: 'user', content: 'Show the history fixture.', timestamp: Date.parse(timestamp) } },
      { type: 'message', id: 'b0b1c2d3', parentId: 'a0b1c2d3', timestamp, message: {
        role: 'assistant', content: [{ type: 'text', text: originalMarkdown }],
        api: 'anthropic-messages', provider: 'anthropic', model: 'claude-sonnet-4-5',
        usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: 'stop', timestamp: Date.parse(timestamp),
      } },
    ];
    await writeFile(history, oldSession.map((entry) => JSON.stringify(entry)).join('\n') + '\n');
    await writeFile(wrapper, `#!/bin/sh\nexport PI_CODING_AGENT_DIR=${quote(path.join(scratch, 'pi-home'))}\nexec ${quote(piBinary)} --offline --no-approve --model fixture/offline-test --session ${quote(history)} --no-extensions --no-skills --no-themes --no-prompt-templates -e ${quote(extension)} "$@"\n`, { mode: 0o700 });
    const core = JSON.parse(await hc('server', 'start', '--json'));
    coreStarted = true;
    assert.equal(core.live, 0, 'The test must never run against a user core');
    const launch = () => launchDesktop(path.join(scratch, 'profile'), { ...env, WORKSPACE_HC_BIN: hcBinary, WORKSPACE_PI_BIN: wrapper, SHELL: '/bin/sh' });
    desktop = await launch();
    await desktop.evaluate(({ dialog }, fixture) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [fixture] });
    }, root);
    const page = await desktop.firstWindow();
    await openWorkspaceFromMenu(desktop);
    await page.getByRole('button', { name: /^First task/ }).click();
    const zones = page.getByRole('tabpanel').getByRole('region', { name: 'Zone', exact: true });
    const pi = zones.filter({ has: page.getByRole('tab', { name: 'first', exact: true }) });
    await pi.getByRole('button', { name: 'End session' }).waitFor();
    await pi.getByRole('tab', { name: 'first', exact: true }).waitFor();
    const inputs = page.getByRole('tabpanel').locator('[data-terminal-input]');
    const border = (zone) => zone.evaluate((element) => getComputedStyle(element).borderTopColor);
    async function expectTerminalFocus(input) {
      await page.waitForFunction((element) => document.activeElement === element, await input.elementHandle(), { timeout: 5_000 });
    }
    await expectTerminalFocus(inputs.first());
    const focusedBorder = await border(pi);
    const piInput = await inputs.first().elementHandle();
    async function openPiPreview(page, terminal, heading = 'Old answer before installation') {
      await clickTerminalLink(page, terminal, '[ Open in Workspace ]', 1);
      const preview = page.getByRole('article', { name: 'Pi response' });
      await preview.getByRole('heading', { name: heading }).waitFor();
      return preview;
    }
    const retiredTab = page.getByRole('tab', { name: 'Retired child', exact: true });
    await clickTerminalLink(page, pi, 'Open retired task');
    await page.getByRole('tabpanel').getByRole('heading', { name: 'Briefing for retired' }).waitFor({ timeout: 5000 });
    assert.equal(await retiredTab.getAttribute('aria-selected'), 'true');
    await page.getByRole('tab', { name: /^First task/ }).click();
    const readHistory = async () => (await readFile(history, 'utf8')).trim().split('\n').map(JSON.parse);
    const historyPreview = await openPiPreview(page, pi);
    assert.match(await historyPreview.getByRole('table').innerText(), /Fixture\s+42/);
    const docs = historyPreview.getByRole('link', { name: 'Fixture docs' });
    assert.equal(await docs.getAttribute('href'), docsHref);
    assert.equal(await historyPreview.getByRole('link', { name: 'Local file' }).count(), 0);
    await desktop.evaluate(({ shell }) => {
      shell.openExternal = async (href) => { globalThis.previewOpenedHref = href; };
    });
    const rendererUrl = page.url();
    await docs.click();
    await page.evaluate(() => window.workspace.getBackendStatus());
    assert.equal(await desktop.evaluate(() => globalThis.previewOpenedHref), docsHref);
    assert.equal(page.url(), rendererUrl);
    // Capture clipboard writes without overwriting the user's clipboard.
    await page.evaluate(() => {
      navigator.clipboard.writeText = async (text) => { window.copiedPreviewMarkdown = text; };
    });
    await zones.filter({ has: historyPreview }).getByRole('button', { name: 'Copy Markdown' }).click();
    await page.getByRole('status').filter({ hasText: 'Markdown copied.' }).waitFor();
    assert.equal(await page.evaluate(() => window.copiedPreviewMarkdown), originalMarkdown);
    await historyPreview.getByRole('link', { name: 'Missing task' }).click();
    await page.getByRole('alert').filter({ hasText: 'Task “does-not-exist” was not found in this workspace.' }).waitFor();
    await historyPreview.getByRole('link', { name: 'Open retired task' }).click();
    await page.getByRole('tabpanel').getByRole('heading', { name: 'Briefing for retired' }).waitFor({ timeout: 5000 });
    assert.equal(await retiredTab.count(), 1, 'Opening a task link again must reuse its screen tab');
    assert.equal(await retiredTab.getAttribute('aria-selected'), 'true');
    assert.equal(await desktop.evaluate(() => globalThis.previewOpenedHref), docsHref, 'Task links must stay in the app');
    assert.equal(page.url(), rendererUrl);
    await page.getByRole('button', { name: 'Close tab: Retired child', exact: true }).click();
    await page.getByRole('tab', { name: /^First task/ }).click();
    await zones.filter({ has: historyPreview }).getByRole('button', { name: 'Close Pi response' }).click();
    assert.equal(await zones.count(), 1, 'Closing the only preview removes the zone created for it');
    assert.equal(await piInput.evaluate((node) => node.isConnected), true, 'Previewing history must preserve the Pi view');
    assert.deepEqual((await readHistory()).filter((entry) => entry.type !== 'thinking_level_change'), oldSession,
      'Opening a historical reply must not add entries or change the original messages');
    await pi.getByRole('button', { name: 'Split side by side' }).click();
    assert.equal(await piInput.evaluate((node) => node.isConnected), true, 'Splitting must preserve the existing Pi view');
    await zones.nth(1).getByRole('button', { name: 'Add module' }).click();
    await page.getByRole('dialog', { name: 'Add module' }).getByRole('button', { name: 'Shell', exact: true }).click();
    const shell = zones.filter({ has: page.getByRole('tab', { name: 'Shell', exact: true }) });
    await shell.getByRole('button', { name: 'End session' }).waitFor();
    await expectTerminalFocus(shell.locator('[data-terminal-input]'));
    const dashboard = page.getByRole('tab', { name: 'The Workspace' });
    const taskTab = page.getByRole('tab', { name: /^First task/ });
    await dashboard.click();
    await taskTab.click();
    await expectTerminalFocus(inputs.first());
    assert.equal(await border(pi), focusedBorder);
    assert.notEqual(await border(shell), focusedBorder);
    await inputs.nth(1).focus();
    assert.equal(await border(shell), focusedBorder);
    assert.notEqual(await border(pi), focusedBorder);
    await page.keyboard.type('n=42; printf "shell-test-%s\\n" "$n"');
    await page.keyboard.press('Shift+Enter');
    const shellOutput = shell.locator('.xterm-rows').getByText('shell-test-42', { exact: true });
    await shellOutput.waitFor();
    const retainedShell = await shell.locator('[data-terminal-input]').elementHandle();
    await shell.getByRole('button', { name: 'Maximize zone' }).click();
    await dashboard.click();
    await taskTab.click();
    await taskTab.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await taskTab.evaluate((element) => document.activeElement === element), true, 'Switching to a task with no visible Pi does not focus Shell');
    await shell.getByRole('button', { name: 'Restore layout' }).click();
    const shellWidth = (await shell.boundingBox()).width;
    await pi.getByRole('button', { name: 'Maximize zone' }).click();
    assert.equal(await zones.count(), 1);
    assert.deepEqual(await retainedShell.evaluate((node) => {
      const zone = node.closest('section');
      return { hidden: getComputedStyle(zone).visibility === 'hidden', inert: zone.inert, width: zone.getBoundingClientRect().width };
    }), { hidden: true, inert: true, width: shellWidth });
    await pi.getByRole('button', { name: 'Restore layout' }).click();
    await shell.getByRole('button', { name: 'End session' }).waitFor();
    assert.equal(await retainedShell.evaluate((node) => node.isConnected), true);
    await shellOutput.waitFor();

    const cwd = await realpath(path.join(root, 'tasks/first'));
    async function terminalsFor(program) {
      const { terminals } = JSON.parse(await hc('ls', '--json'));
      const details = await Promise.all(terminals.map(async ({ address }) => JSON.parse(await hc('get', address, '--json'))));
      return details.filter(({ argv }) => argv[0] === program);
    }
    async function activePi() {
      const matches = await terminalsFor(wrapper);
      assert.equal(matches.length, 1);
      assert.ok(matches[0].pid);
      assert.equal(matches[0].cwd, cwd);
      return matches[0];
    }
    const piText = () => pi.locator('.xterm-rows').textContent({ timeout: 5000 });
    // A split or resize can scroll the startup version banner offscreen.
    try { await pi.locator('.xterm-rows').getByText('Old answer before installation', { exact: true }).waitFor({ timeout: 5000 }); }
    catch (error) { throw new Error(`Pi screen: ${await piText()}`, { cause: error }); }
    const before = await activePi();
    if (process.platform !== 'win32') await page.waitForFunction(async () => (await window.workspace.samplePerformance()).pi?.count === 1, undefined, { timeout: 5000, polling: 200 });
    await writeFile(stimulus, 'working - -');
    await taskTab.getByText('Agent working', { exact: true }).waitFor();
    await pi.locator('.xterm-helper-textarea').focus();
    await page.keyboard.type('unsent draft for reattach');
    await pi.locator('.xterm-rows').getByText(/unsent draft for reattach/).waitFor();
    await pi.getByRole('tab', { name: 'first', exact: true }).dragTo(shell.getByRole('tabpanel', { name: 'Shell' }));
    const piTab = shell.getByRole('tab', { name: 'first', exact: true });
    const shellTab = shell.getByRole('tab', { name: 'Shell' });
    assert.equal(await piTab.getAttribute('aria-selected'), 'true');
    assert.equal(await shell.getByRole('button', { name: 'End session', exact: true }).count(), 2);
    assert.equal(await shell.getByRole('group', { name: 'Zone layout' }).getByRole('button', { name: 'End session' }).count(), 0);
    assert.equal(await piInput.evaluate((node) => node.isConnected && !node.closest('[hidden]')), true);
    await shellTab.click();
    await expectTerminalFocus(shell.getByRole('tabpanel', { name: 'Shell' }).locator('[data-terminal-input]'));
    await shellOutput.waitFor();
    assert.equal(await piInput.evaluate((node) => node.isConnected && !!node.closest('[hidden]')), true);
    await piTab.click();
    await expectTerminalFocus(shell.getByRole('tabpanel', { name: 'first', exact: true }).locator('[data-terminal-input]'));
    await piTab.dragTo(zones.first().getByRole('heading', { name: 'Empty zone' }));
    await pi.getByRole('tabpanel', { name: 'first', exact: true }).locator('.xterm-rows').getByText(/unsent draft for reattach/).waitFor();
    assert.equal(await piInput.evaluate((node) => node.isConnected), true);
    assert.equal((await activePi()).pid, before.pid, 'Moving and switching terminal tabs must not replace Pi');
    await pi.getByRole('button', { name: 'Split top and bottom' }).click();
    const otherPiZone = zones.nth(1);
    await otherPiZone.getByRole('button', { name: 'Pi terminal', exact: true }).click();
    const otherPi = pi.last();
    await otherPi.getByRole('button', { name: 'End session' }).waitFor();
    const pair = await terminalsFor(wrapper);
    assert.equal(new Set(pair.map(({ pid }) => pid)).size, 2);
    const second = pair.find(({ address }) => address !== before.address);
    assert.ok(second);
    assert.ok(pair.some(({ address, pid }) => address === before.address && pid === before.pid));
    const otherRows = otherPi.locator('.xterm-rows');
    try { await otherRows.getByText(/offline-test/).last().waitFor({ timeout: 5000 }); }
    catch (error) { throw new Error(`Second Pi screen: ${await otherRows.innerText()}`, { cause: error }); }
    const firstAgentTab = pi.first().getByRole('tab', { name: 'first', exact: true });
    const secondAgentTab = otherPi.getByRole('tab', { name: 'first', exact: true });
    await writeFile(stimulus, `error - - ${second.pid}`);
    await firstAgentTab.getByText('Agent working', { exact: true }).waitFor();
    try { await secondAgentTab.getByText('Agent error', { exact: true }).waitFor({ timeout: 5000 }); }
    catch (error) { throw new Error(`Second Pi activity: ${await hc('get', second.address, '--json')}`, { cause: error }); }
    await taskTab.getByText('Agent working', { exact: true }).waitFor();
    await taskTab.getByText('Agent error', { exact: true }).waitFor();
    assert.equal(await firstAgentTab.getByText('Agent error', { exact: true }).count(), 0);
    assert.equal(await shellTab.locator('[data-signal]').count(), 0);
    await writeFile(stimulus, `working - - ${second.pid}`);
    await secondAgentTab.getByText('Agent working', { exact: true }).waitFor();
    assert.equal(await taskTab.getByText('Agent working', { exact: true }).count(), 1, 'The task tab shows each state once');
    assert.doesNotMatch(await otherRows.innerText(), /unsent draft for reattach/);
    await expectTerminalFocus(otherPi.locator('[data-terminal-input]'));
    await page.keyboard.insertText('draft only in the second Pi');
    await otherRows.getByText(/draft only in the second Pi/).waitFor();
    assert.doesNotMatch(await pi.first().locator('.xterm-rows').innerText(), /draft only in the second Pi/);
    page.once('dialog', async (dialog) => {
      assert.match(dialog.message(), /close its terminal tab/);
      await dialog.dismiss();
    });
    await otherPi.getByRole('button', { name: 'End session' }).click();
    assert.equal(await pi.count(), 2, 'Cancel keeps the terminal tab open');
    assert.deepEqual((await terminalsFor(wrapper)).map(({ pid }) => pid).sort(), pair.map(({ pid }) => pid).sort());
    page.once('dialog', (dialog) => dialog.accept());
    await otherPi.getByRole('button', { name: 'End session' }).click();
    await otherPiZone.getByRole('button', { name: 'Close zone' }).click();
    assert.equal(await pi.count(), 1);
    assert.equal((await activePi()).pid, before.pid);

    const [firstShell] = await terminalsFor('/bin/sh');
    await shell.getByRole('button', { name: 'Split top and bottom' }).click();
    await zones.last().getByRole('button', { name: 'Shell', exact: true }).click();
    const otherShell = shell.last();
    await otherShell.getByRole('button', { name: 'End session' }).waitFor();
    const shellPair = await terminalsFor('/bin/sh');
    assert.equal(new Set(shellPair.map(({ pid }) => pid)).size, 2);
    const detachedShell = shellPair.find(({ pid }) => pid !== firstShell.pid);
    await otherShell.getByRole('button', { name: 'Maximize zone' }).click();
    const detachedShellTab = otherShell.getByRole('tab', { name: 'Shell', exact: true });
    assert.equal(await otherShell.getByRole('button', { name: 'Detach Session', exact: true }).count(), 0);
    await selectDetachMenuItem(desktop, detachedShellTab, { pi: false, open: () => detachedShellTab.press('Shift+F10') });
    assert.equal(await retainedShell.evaluate((node) => node.isConnected), true, 'Closing a maximized zone restores its sibling');
    assert.equal((await terminalsFor('/bin/sh')).length, 2, 'Closing the view must not stop its process');
    const otherShellZone = zones.last();
    await otherShellZone.getByRole('button', { name: 'Shell', exact: true }).click();
    await otherShell.getByRole('button', { name: 'End session' }).waitFor();
    const freshShells = await terminalsFor('/bin/sh');
    assert.equal(new Set(freshShells.map(({ pid }) => pid)).size, 3, 'Open Shell must not reattach the closed shell');
    await expectTerminalFocus(otherShell.locator('[data-terminal-input]'));
    await page.keyboard.type('printf "other-shell-%s\\n" "$n"');
    await page.keyboard.press('Enter');
    await otherShell.locator('.xterm-rows').getByText('other-shell-', { exact: true }).waitFor();
    assert.doesNotMatch(await shell.first().locator('.xterm-rows').innerText(), /other-shell-/);
    await otherShell.getByRole('button', { name: 'Maximize zone' }).click();
    page.once('dialog', (dialog) => dialog.accept());
    await otherShell.getByRole('button', { name: 'End session' }).click();
    await shellOutput.waitFor();
    assert.equal(await zones.count(), 3, 'Ending the last terminal in a maximized manual zone restores its siblings and keeps the empty zone');
    assert.equal(await shell.count(), 1);
    await otherShellZone.getByRole('button', { name: 'Close zone' }).click();
    await hc('kill', detachedShell.address);
    await shellOutput.waitFor();
    await dashboard.click();
    await desktop.evaluate(() => { globalThis.deliveredNotifications.length = 0; });
    const taskCard = page.getByRole('list', { name: 'Workspace tasks' }).getByRole('button', { name: /^First task/ });
    await writeFile(stimulus, 'idle - -');
    await taskCard.getByText('Agent idle', { exact: true }).waitFor();
    await taskCard.getByText(before.address, { exact: true }).waitFor();
    await writeFile(stimulus, 'working - -');
    await taskCard.getByText('Agent working', { exact: true }).waitFor();
    await writeFile(stimulus, 'done open one');
    await taskCard.getByText('Turn complete', { exact: true }).waitFor();
    await taskCard.getByText('Question awaiting an answer', { exact: true }).waitFor();
    const delivered = await desktop.evaluate(() => globalThis.deliveredNotifications);
    assert.equal(delivered.length, 1, JSON.stringify(delivered));
    assert.equal(delivered[0].title, 'Pi finished its turn');
    assert.equal(delivered[0].silent, false);
    if (process.platform === 'darwin') assert.equal(delivered[0].sound, 'Glass');
    assert.ok(await taskCard.evaluate(card => [...card.querySelectorAll('span')].every(span => span.getBoundingClientRect().right <= card.getBoundingClientRect().right + 1)), 'Activity must fit inside the card');
    await taskCard.click();
    await taskTab.locator('[data-signal="agent-question"]').waitFor();
    assert.equal(await taskTab.getByText('Agent idle', { exact: true }).count(), 0, 'A pending question takes precedence over idle on the task tab');
    const visiblePiTab = pi.getByRole('tab', { name: 'first', exact: true });
    await visiblePiTab.getByText('Agent idle', { exact: true }).waitFor();
    await visiblePiTab.getByText('Question awaiting an answer', { exact: true }).waitFor();
    await dashboard.click();
    await taskCard.getByText('Question awaiting an answer', { exact: true }).waitFor();
    await taskCard.getByText('Agent idle', { exact: true }).waitFor();
    await taskCard.click();
    await writeFile(stimulus, '- close one');
    await taskTab.getByText('Question awaiting an answer', { exact: true }).waitFor({ state: 'detached' });
    const divider = page.getByRole('separator', { name: 'Resize zones' });
    await divider.press('ArrowRight');
    assert.equal(await divider.getAttribute('aria-valuenow'), '55');
    await writeFile(stimulus, '- open restart');
    await taskTab.getByText('Question awaiting an answer', { exact: true }).waitFor({ state: 'attached' });
    await dashboard.click();
    await taskCard.getByText('Agent idle', { exact: true }).waitFor();
    await desktop.close();
    desktop = undefined;
    assert.equal((await activePi()).pid, before.pid, 'Quitting Electron must not stop a herdr session');

    desktop = await launch();
    let reopened = await desktop.firstWindow();
    let restoredCard = reopened.getByRole('button', { name: /^First task/ });
    await restoredCard.getByText('Agent idle', { exact: true }).waitFor();
    assert.equal(await restoredCard.getByText('Turn complete', { exact: true }).count(), 0, 'Reading a turn survives restart');
    await restoredCard.getByText('Question awaiting an answer', { exact: true }).waitFor();
    const reopenedScreens = reopened.getByRole('tablist', { name: 'Workspace screens' });
    assert.equal(await reopenedScreens.getByRole('tab').count(), 2);
    await reopenedScreens.getByRole('tab', { name: /^First task/ }).waitFor();
    await reopened.getByRole('tab', { name: 'Tasks', selected: true, exact: true }).waitFor();
    assert.equal(await reopened.locator('.xterm').count(), 0);
    assert.equal((await activePi()).pid, before.pid);
    const sessionMonitor = reopened.getByRole('button', { name: 'Pi sessions', exact: true });
    await sessionMonitor.getByText('Pi: 0 attached · 1 detached', { exact: true }).waitFor();
    await sessionMonitor.click();
    const detachedDetails = reopened.getByLabel('Pi session details', { exact: true });
    const detachedEntry = detachedDetails.getByRole('listitem');
    await detachedEntry.getByText('first', { exact: true }).waitFor();
    const detachedPi = await activePi();
    await detachedEntry.getByText(`${before.address} · ${detachedPi.status.state}`, { exact: true }).waitFor();
    if (process.platform !== 'win32') await detachedEntry.getByText(/\d+ (MiB|GiB)/).waitFor();
    await reopened.keyboard.press('Escape');
    const dock = reopened.getByRole('button', { name: 'Pin Inbox', exact: true });
    await dock.click();
    const inbox = reopened.getByRole('region', { name: 'Inbox', exact: true });
    const piCase = inbox.getByRole('listitem').filter({ hasText: 'Pi needs an answer' });
    await piCase.waitFor();
    await piCase.hover();
    await piCase.getByRole('button', { name: 'Open in Pi' }).click();
    assert.equal(await dock.locator('.titlebar-shortcut-count').count(), 0);
    await reopenedScreens.getByRole('tab', { name: /^First task/, selected: true }).waitFor();
    await sessionMonitor.getByText('Pi: 1 attached · 0 detached', { exact: true }).waitFor();
    assert.equal((await activePi()).pid, before.pid, 'Opening the case attaches the existing Pi process');
    await piCase.waitFor();
    const [pendingCase] = (await reopened.evaluate(root => window.workspace.getInbox(root), await realpath(root))).items;
    assert.equal(pendingCase.disposition.kind, 'active', 'Opening Pi does not clear the question');
    assert.equal(await piCase.getByRole('button', { name: 'Done', exact: true }).count(), 1);
    await reopenedScreens.getByRole('tab', { name: 'The Workspace', exact: true }).click();
    await reopened.getByRole('tab', { name: 'Tasks', exact: true }).click();
    await writeFile(stimulus, 'working - -');
    await restoredCard.getByText('Agent working', { exact: true }).waitFor();
    await writeFile(stimulus, 'done - -');
    await restoredCard.getByText('Turn complete', { exact: true }).waitFor();
    await desktop.close();
    desktop = await launch();
    reopened = await desktop.firstWindow();
    restoredCard = reopened.getByRole('button', { name: /^First task/ });
    await restoredCard.getByText('Turn complete', { exact: true }).waitFor();
    assert.equal(await restoredCard.getByText('Question awaiting an answer', { exact: true }).isVisible(), true);
    const reloadDock = reopened.getByRole('button', { name: 'Pin Inbox', exact: true, pressed: true });
    await reloadDock.waitFor();
    const reloadInbox = reopened.getByRole('region', { name: 'Inbox', exact: true });
    await reloadInbox.getByRole('heading', { name: 'Pi needs an answer' }).waitFor();
    await writeFile(stimulus, '- close restart');
    await reloadInbox.getByRole('heading', { name: 'Pi needs an answer' }).waitFor({ state: 'hidden' });
    await writeFile(stimulus, '- open new');
    await reloadInbox.getByRole('heading', { name: 'Pi needs an answer' }).waitFor();
    await writeFile(stimulus, '- close new');
    await reloadInbox.getByRole('heading', { name: 'Pi needs an answer' }).waitFor({ state: 'hidden' });
    await reloadDock.click();
    await reopened.getByRole('tab', { name: 'Tasks', exact: true }).click();
    await restoredCard.getByText('Question awaiting an answer', { exact: true }).waitFor({ state: 'detached' });
    await restoredCard.click();
    const restoredZones = reopened.getByRole('region', { name: 'Zone', exact: true });
    const restoredPi = restoredZones.filter({ has: reopened.getByRole('tab', { name: 'first', exact: true }) });
    await restoredPi.getByRole('button', { name: 'End session' }).waitFor();
    await restoredPi.locator('.xterm-rows').getByText(/unsent draft for reattach/).waitFor();
    const restored = await activePi();
    await reopened.getByRole('button', { name: 'Pi sessions', exact: true })
      .getByText('Pi: 1 attached · 0 detached', { exact: true }).waitFor();
    assert.equal(restored.address, before.address);
    assert.equal(restored.pid, before.pid);
    assert.equal(await restoredZones.count(), 2);
    assert.equal(await reopened.getByRole('separator', { name: 'Resize zones' }).getAttribute('aria-valuenow'), '55');
    const restoredShell = restoredZones.filter({ has: reopened.getByRole('tab', { name: 'Shell', exact: true }) });
    await restoredShell.locator('.xterm-rows').getByText('shell-test-42', { exact: true }).waitFor();
    assert.deepEqual((await terminalsFor('/bin/sh')).map(({ pid }) => pid), [firstShell.pid]);
    reopened.once('dialog', (dialog) => dialog.accept());
    await restoredShell.getByRole('button', { name: 'End session' }).click();
    await restoredShell.waitFor({ state: 'detached' });
    await restoredZones.getByRole('button', { name: 'Close zone' }).click();
    assert.deepEqual(await terminalsFor('/bin/sh'), []);
    await reopened.getByRole('tab', { name: /^First task/ }).getByText('Agent idle', { exact: true }).waitFor();
    const recoveredPreview = await openPiPreview(reopened, restoredPi);
    await restoredZones.filter({ has: recoveredPreview }).getByRole('button', { name: 'Close Pi response' }).click();

    reopened.once('dialog', (dialog) => dialog.accept());
    await restoredPi.getByRole('button', { name: 'End session' }).click();
    await restoredPi.waitFor({ state: 'detached' });
    assert.deepEqual(await terminalsFor(wrapper), []);
    const foreign = JSON.parse(await hc('run', '--bg', '--no-parent', '--cwd', cwd, '--json', '/bin/sh'));
    await restoredZones.getByRole('button', { name: 'Pi terminal', exact: true }).click();
    await restoredPi.getByRole('button', { name: 'End session' }).waitFor();
    const replacement = await activePi();
    assert.notEqual(replacement.address, before.address);
    assert.notEqual(replacement.address, foreign.address);
    const previewAgain = await openPiPreview(reopened, restoredPi);
    await restoredZones.filter({ has: previewAgain }).getByRole('button', { name: 'Close Pi response' }).click();
    await restoredPi.locator('.xterm-helper-textarea').focus();
    await reopened.keyboard.type('Generate a fresh answer without a network request');
    await reopened.keyboard.press('Enter');
    await restoredPi.locator('.xterm-rows').getByText('New offline answer', { exact: true }).waitFor();
    await restoredPi.locator('.xterm-rows').getByText('[ Open in Workspace ]', { exact: true }).nth(1).waitFor();
    const freshPreview = await openPiPreview(reopened, restoredPi, 'New offline answer');
    const entries = await readHistory();
    const card = entries.find((entry) => entry.type === 'custom' && entry.customType === 'workspace-response-link');
    assert.equal(entries.find((entry) => entry.id === card?.data.entryId)?.message?.content[0]?.text, '## New offline answer');

    await restoredZones.filter({ has: freshPreview }).getByRole('button', { name: 'Close Pi response' }).click();
    async function measureWheel(run) {
      await restoredPi.locator('.xterm.enable-mouse-events .xterm-screen').evaluate((screen) => {
        const { left, top } = screen.getBoundingClientRect();
        const row = screen.querySelector('.xterm-rows > div');
        const deltaY = row.getBoundingClientRect().height / 2;
        for (let i = 0; i < 32; i++) {
          screen.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY, clientX: left + 30, clientY: top + 30 }));
        }
      });
      await restoredPi.locator('.xterm-helper-textarea').press('F6');
      const pattern = new RegExp(`Wheel reports ${run}: (\\d+)`);
      const report = await restoredPi.locator('.xterm-rows').getByText(pattern).innerText();
      return Number(report.match(pattern)[1]);
    }
    assert.ok(Math.abs((await measureWheel(1)) - 28) <= 1, 'Pi should use sensitivity 6 by default');
    const activeTerminal = await restoredPi.locator('.xterm-helper-textarea').elementHandle();
    const settingsPath = path.join(root, '.the-workspace/settings.json');
    const settings = JSON.parse(await readFile(settingsPath, 'utf8'));
    settings.app = { piScrollSensitivity: 2 };
    // A changed tag confirms that this renderer has applied the new settings snapshot.
    settings.tagSettings[1].icon = 'bug';
    await reopened.getByRole('tab', { name: 'The Workspace' }).click();
    await writeFile(settingsPath, JSON.stringify(settings));
    await restoredCard.locator('[data-task-tag="needs-review"] svg.lucide-bug').waitFor();
    await restoredCard.click();
    assert.ok(Math.abs((await measureWheel(2)) - 9) <= 1, 'The new sensitivity should apply without reconnecting');
    assert.equal(await activeTerminal.evaluate((node) => node.isConnected), true, 'The existing xterm must stay mounted');
    assert.equal((await activePi()).pid, replacement.pid);
    const extensionPaths = replacement.argv.flatMap((arg, index) => arg === '-e' ? [replacement.argv[index + 1]] : []);
    const installedDir = await realpath(path.join(scratch, 'profile', 'pi-extensions'));
    for (const name of ['workspace-question-status.ts', 'workspace-response-preview.ts']) {
      const extensionPath = extensionPaths.find((file) => path.basename(file) === name);
      assert.ok(extensionPath, `Pi must keep a stable path for ${name}`);
      assert.equal(path.dirname(await realpath(extensionPath)), installedDir);
    }
    await restoredPi.locator('.xterm-helper-textarea').focus();
    await restoredPi.locator('.xterm-helper-textarea').evaluate((input) => {
      const data = new DataTransfer();
      data.setData('text/plain', '/reload');
      input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });
    const reloadedRows = restoredPi.locator('.xterm-rows');
    await reloadedRows.getByText('/reload', { exact: true }).first().waitFor({ timeout: 4000 });
    await reopened.keyboard.press('Enter');
    try { await reloadedRows.getByText(/Reloaded keybindings, extensions/).waitFor({ timeout: 6000 }); }
    catch (error) { throw new Error(`Pi after /reload: ${await reloadedRows.innerText()}`, { cause: error }); }
    await restoredPi.locator('.xterm-rows').getByText('[ Open in Workspace ]', { exact: true }).nth(1).waitFor();
    const responseForReview = await openPiPreview(reopened, restoredPi, 'New offline answer');
    assert.equal((await activePi()).pid, replacement.pid, '/reload must not restart Pi');
    await responseForReview.getByRole('heading', { name: 'New offline answer' }).click();
    const reviewZone = restoredZones.filter({ has: responseForReview });
    await reviewZone.getByRole('button', { name: 'Comment on selection' }).click();
    await reviewZone.getByRole('textbox', { name: 'Review comment' }).fill('Please expand this explanation.');
    await reviewZone.getByRole('button', { name: 'Add comment', exact: true }).click();
    await restoredPi.locator('.xterm-helper-textarea').focus();
    await reopened.keyboard.insertText('Existing draft text');
    await reloadedRows.getByText('Existing draft text', { exact: true }).waitFor({ timeout: 4000 });
    const transcript = await readFile(history, 'utf8');
    await assert.rejects(reopened.evaluate((workspaceRoot) => window.workspace.insertPiDraft(workspaceRoot, 'second', 'Wrong task'), await realpath(root)), /Open a Pi terminal for this task first/);
    await assert.rejects(reopened.evaluate((workspaceRoot) => window.workspace.insertPiDraft(workspaceRoot, 'first', 'text\x1b[201~'), await realpath(root)), /control characters/);
    await reviewZone.getByRole('button', { name: 'Add review to Pi draft' }).click();
    await reopened.getByRole('dialog', { name: 'Choose Pi draft' }).getByRole('button', { name: /^first ·/ }).click();
    await reviewZone.getByText(/^Review added to first/).waitFor();
    // Verify the full multiline draft below from Pi's editor snapshot, not the viewport.
    assert.equal(await readFile(history, 'utf8'), transcript, 'Draft insertion must not submit a turn');
    assert.equal((await activePi()).pid, replacement.pid, 'Inserting review notes must not replace Pi');
    await reviewZone.getByRole('button', { name: 'Review notes (1)', exact: true }).click();
    async function quoteToDraft() {
      await responseForReview.getByRole('heading', { name: 'New offline answer' }).click();
      await reviewZone.getByRole('group', { name: 'Selection actions' }).getByRole('button', { name: 'Add selection to Pi draft' }).click();
      await reopened.getByRole('dialog', { name: 'Choose Pi draft' }).getByRole('button', { name: /^first ·/ }).click();
      const input = await restoredPi.locator('.xterm-helper-textarea').elementHandle();
      await reopened.waitForFunction((input) => document.activeElement === input, input, { timeout: 5000 });
    }
    await quoteToDraft();
    assert.equal((await activePi()).pid, replacement.pid, 'Selection insertion must use the existing Pi process');
    await reopened.keyboard.insertText('Before the second quote');
    await reloadedRows.getByText('Before the second quote', { exact: true }).waitFor();
    await quoteToDraft();
    await reopened.keyboard.insertText('Continued typing');
    await reloadedRows.getByText('Continued typing', { exact: true }).waitFor();
    await reopened.keyboard.press('F7');
    await reloadedRows.getByText('Draft recorded', { exact: true }).waitFor();
    const draft = await readFile(draftSnapshot, 'utf8');
    const parts = draft.split('[Text note]\n');
    assert.equal(parts[0], 'Existing draft text\n\n');
    assert.equal(parts.length, 4);
    const expected = { source: JSON.parse(parts[1].slice(0, parts[1].indexOf('\n}')) + '\n}').source, quote: 'New offline answer' };
    assert.match(expected.source, /^workspace:\/\/pi\/response\/.+:1:1$/);
    const json = JSON.stringify(expected, null, 2);
    assert.deepEqual(parts.slice(1), [
      `${json}\nPlease expand this explanation.\n\n`,
      `${json}\nBefore the second quote\n`,
      `${json}\nContinued typing`,
    ]);
    assert.equal(await readFile(history, 'utf8'), transcript, 'Quoting a selection must not submit a turn');

    await selectDetachMenuItem(desktop, restoredPi.getByRole('tab', { name: 'first', exact: true }));
    await reopened.getByRole('button', { name: 'Pi sessions', exact: true })
      .getByText('Pi: 0 attached · 1 detached', { exact: true }).waitFor();
    assert.equal((await activePi()).pid, replacement.pid, 'Closing a Pi view only detaches it');
    await responseForReview.getByRole('heading', { name: 'New offline answer' }).click();
    assert.equal(await reviewZone.getByRole('group', { name: 'Selection actions' }).getByRole('button', { name: 'Add selection to Pi draft' }).isDisabled(), true);
    assert.equal(await restoredPi.count(), 0, 'A detached Pi is never an implicit recipient');
    await reviewZone.getByRole('button', { name: 'Split side by side' }).click();
    await restoredZones.getByRole('button', { name: 'Pi terminal', exact: true }).click();
    await restoredPi.getByRole('button', { name: 'End session' }).waitFor();
    const livePi = await terminalsFor(wrapper);
    assert.equal(new Set(livePi.map(({ pid }) => pid)).size, 2, 'Opening Pi must not attach to the closed module’s process');

    await desktop.close();
    desktop = await launch();
    const afterRestart = await desktop.firstWindow();
    const savedResponse = afterRestart.getByRole('article', { name: 'Pi response' });
    await savedResponse.getByRole('heading', { name: 'New offline answer' }).waitFor();
    const responseZone = afterRestart.getByRole('region', { name: 'Zone', exact: true }).filter({ has: savedResponse });
    await responseZone.getByRole('button', { name: 'Recent previews' }).click();
    await afterRestart.getByRole('dialog', { name: 'Recent previews' }).getByRole('button', { name: /Pi response\s+Old answer before installation/ }).click();
    await savedResponse.getByRole('heading', { name: 'Old answer before installation' }).waitFor();
  } finally {
    try { await desktop?.close(); }
    finally {
      try { if (coreStarted) await hc('server', 'stop', '--json'); }
      finally { await rm(scratch, { recursive: true, force: true }); }
    }
  }
});
