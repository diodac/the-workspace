const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const electron = require('electron');
const { _electron } = require('playwright');

const appDir = path.resolve(__dirname, '../..');
const exec = promisify(execFile);
const hcBinary = process.env.WORKSPACE_TEST_HC_BIN;
const piBinary = process.env.WORKSPACE_TEST_PI_BIN;

async function launchDesktop(profile, env) {
  const desktop = await _electron.launch({
    executablePath: electron,
    args: [appDir, `--user-data-dir=${profile}`, '--workspace-hidden-test-window'],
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

async function createFixture(root) {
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
    const tasks = [
      { id: 'first', title: 'First task', archived: false, tags: ['frontend', 'needs-review'], error: null },
      { id: 'second', title: 'Second task', archived: false, error: null },
    ].map((task) => ({ ...task, path: resolve('../../../../tasks', task.id) }));
    const args = process.argv.slice(2);
    if (args.join(' ') === 'list --all --json') console.log(JSON.stringify({ tasks }));
    else if (args[0] === 'show' && args.length === 3 && args[2] === '--json') {
      const task = tasks.find(({ id }) => id === args[1]);
      if (!task) throw new Error('Missing task');
      console.log(JSON.stringify({ ...task, markdown: '# Briefing for ' + task.id + '\\n\\n**Read only.**' }));
    } else throw new Error('Unexpected CLI arguments');
  `);
}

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
    })), { nodeRequire: 'undefined', bridge: ['appendPiDraft', 'attachTerminal', 'chooseWorkspace', 'detachTerminal', 'endTerminal', 'getAgentActivity', 'getBackendStatus', 'getRepositoryStatus', 'getWorkspaceSettings', 'insertPiDraft', 'listFiles', 'onAgentActivityChanged', 'onRepositoryStatusChanged', 'onWorkspaceSettingsChanged', 'previewPiResponse', 'readFile', 'readTask', 'readTerminal', 'refreshRepositories', 'resizeTerminal', 'restoreWorkspace', 'samplePerformance', 'saveOpenTabs', 'writeTerminal'] });
    await assert.rejects(page.evaluate(() => window.workspace.readTask('/other', 'first')), /Invalid task or workspace selection/);
    await assert.rejects(page.evaluate(() => window.workspace.previewPiResponse('ignored', 'file:///etc/hosts')), /Invalid Pi response link/);

    const windowHandle = await desktop.browserWindow(page);
    const dashboard = page.getByRole('tab', { name: 'The Workspace' });
    const titleBar = page.locator('header').filter({ has: page.getByRole('tablist', { name: 'Workspace screens' }) });
    const openWorkspace = page.getByRole('button', { name: 'Open Workspace' });
    const theme = page.getByRole('combobox', { name: 'Theme' });
    const background = () => page.locator('#root > div').evaluate((element) => getComputedStyle(element).backgroundColor);
    assert.equal(await theme.inputValue(), 'system');
    await page.emulateMedia({ colorScheme: 'dark' });
    assert.equal(await background(), 'oklch(0.145 0 0)');
    await theme.selectOption('light');
    assert.equal(await background(), 'oklch(1 0 0)');
    await page.emulateMedia({ colorScheme: 'light' });
    await theme.selectOption('dark');
    assert.equal(await background(), 'oklch(0.145 0 0)');
    await page.reload();
    assert.equal(await theme.inputValue(), 'dark');
    await theme.selectOption('system');
    assert.equal(await background(), 'oklch(1 0 0)');
    assert.equal(await dashboard.getAttribute('aria-selected'), 'true');
    await openWorkspace.waitFor();
    const bar = await titleBar.boundingBox();
    const tab = await dashboard.boundingBox();
    const open = await openWorkspace.boundingBox();
    assert.equal(bar.y, 0);
    assert.ok(tab.y >= 0 && tab.y + tab.height <= bar.height);
    assert.ok(open.y >= bar.height);
    if (process.platform === 'darwin') {
      const { outer, content } = await windowHandle.evaluate((window) => ({ outer: window.getBounds(), content: window.getContentBounds() }));
      assert.equal(content.y, outer.y, 'Renderer should extend into the native title bar');
      assert.ok(tab.x >= 80, 'Dashboard tab should leave room for native window controls');
    }
    await openWorkspace.click();
    const tasks = page.getByRole('list', { name: 'Workspace tasks' });
    const first = tasks.getByRole('button', { name: /^First task/ });
    const tag = first.locator('[data-task-tag="frontend"]');
    await first.locator('[data-task-tag="needs-review"] svg.lucide-trophy').waitFor();
    assert.equal(await page.getByText('Could not load tag styles:', { exact: false }).count(), 0);
    assert.deepEqual(await first.locator('[data-task-tag]').allTextContents(), ['needs-review', 'frontend']);
    const painted = await tag.evaluate((element) => getComputedStyle(element).backgroundColor);
    await theme.selectOption('dark');
    assert.notEqual(await tag.evaluate((element) => getComputedStyle(element).backgroundColor), painted);
    await theme.selectOption('system');
    const footer = page.getByRole('contentinfo', { name: 'Application status' });
    await footer.getByRole('button', { name: 'Repositories', exact: true }).click();
    await page.getByRole('dialog', { name: 'Repository synchronization' }).getByText('No reference repositories.').waitFor();
    await page.keyboard.press('Escape');
    await footer.getByRole('button', { name: 'Performance monitor' }).click();
    await page.getByRole('dialog', { name: 'Performance details' }).getByText(/^Renderer \(\d+\)$/).waitFor();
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
    await search.fill('missing-name');
    await page.getByText('No matching tasks.').waitFor();
    await search.press('Escape');
    assert.equal(await search.inputValue(), '');
    await search.fill('FRONTEND first');
    assert.equal(await tasks.getByRole('listitem').count(), 1);
    await search.press('Enter');
    assert.equal(await page.getByRole('tab', { name: 'First task' }).getAttribute('aria-selected'), 'true');
    await dashboard.click();
    await search.press('Escape');
    await first.click();
    const zones = page.getByRole('tabpanel').getByRole('region', { name: 'Zone', exact: true });
    await page.getByRole('heading', { name: 'Terminal', exact: true }).waitFor();
    assert.equal(await zones.count(), 1);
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
    await zones.nth(1).getByRole('button', { name: 'Add Briefing' }).click();
    await page.getByRole('heading', { name: 'Briefing for first' }).waitFor();
    await zones.nth(1).getByRole('button', { name: 'Split top and bottom' }).click();
    assert.equal(await zones.count(), 3);
    await zones.nth(2).getByRole('button', { name: 'Browse files' }).click();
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
    await maximized.getByRole('heading', { name: 'Files' }).waitFor();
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

    await dashboard.click();
    await tasks.getByRole('button', { name: /^Second task/ }).click();
    await page.getByRole('heading', { name: 'Terminal', exact: true }).waitFor();
    assert.equal(await zones.count(), 1);
    const firstTab = page.getByRole('tab', { name: 'First task' });
    const secondTab = page.getByRole('tab', { name: 'Second task' });
    await secondTab.dragTo(firstTab, { targetPosition: { x: 8, y: 12 } });
    assert.deepEqual(await page.getByRole('tab').allTextContents(), ['The Workspace', 'Second task', 'First task']);
    await secondTab.press('Alt+ArrowRight');
    assert.deepEqual(await page.getByRole('tab').allTextContents(), ['The Workspace', 'First task', 'Second task']);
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
    assert.equal(await zones.count(), 1);
    await page.getByRole('button', { name: 'Close tab: First task' }).click();
    assert.equal(await dashboard.getAttribute('aria-selected'), 'true');

    await first.click();
    await dashboard.click();
    await tasks.getByRole('button', { name: /^Second task/ }).click();
    await dashboard.click();
    await page.getByRole('tab', { name: 'Second task' }).press('Alt+ArrowLeft');
    assert.deepEqual(await page.getByRole('tab').allTextContents(), ['The Workspace', 'Second task', 'First task']);
    await desktop.close();
    const tabsFile = path.join(root, '.the-workspace/app/open-tabs.json');
    const saved = JSON.parse(await readFile(tabsFile, 'utf8'));
    assert.deepEqual(saved, { version: 1, taskIds: ['second', 'first'] });
    await writeFile(tabsFile, JSON.stringify({ version: 1, taskIds: [...saved.taskIds, 'missing-task'] }));
    desktop = await launch();
    const restarted = await desktop.firstWindow();
    await restarted.getByRole('list', { name: 'Workspace tasks' }).getByRole('button', { name: /^First task/ }).waitFor();
    assert.deepEqual(await restarted.getByRole('tab').allTextContents(), ['The Workspace', 'Second task', 'First task']);
    assert.equal(await restarted.getByRole('tab', { name: 'The Workspace' }).getAttribute('aria-selected'), 'true');
    assert.equal(await restarted.locator('.xterm').count(), 0, 'Restoring tabs must not open their terminals');
    await restarted.getByRole('button', { name: 'Close tab: Second task' }).click();
    await restarted.getByRole('button', { name: 'Unpin task: Second task', exact: true }).waitFor();
    assert.match(await restarted.getByRole('list', { name: 'Workspace tasks' }).getByRole('listitem').first().innerText(), /Second task/);

    await desktop.close();
    assert.deepEqual(JSON.parse(await readFile(tabsFile, 'utf8')).taskIds, ['first']);
    await rename(root, path.join(scratch, 'moved workspace'));
    desktop = await launch();
    const missing = await desktop.firstWindow();
    await missing.getByRole('alert').filter({ hasText: 'Could not reopen the last workspace' }).waitFor();
    assert.equal(await missing.getByRole('button', { name: 'Open Workspace' }).isEnabled(), true);
  } finally {
    try { await desktop?.close(); }
    finally { await rm(scratch, { recursive: true, force: true }); }
  }
});

test('Pi survives pane closure and Electron restart without losing its draft', { timeout: 40_000, skip: !hcBinary || !piBinary }, async () => {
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
          const [state, question, id] = readFileSync(${JSON.stringify(stimulus)}, 'utf8').split(' ');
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
    const oldSession = [
      { type: 'session', version: 3, id: 'conversation-before-workspace', timestamp, cwd: await realpath(path.join(root, 'tasks/first')) },
      { type: 'message', id: 'a0b1c2d3', parentId: null, timestamp, message: { role: 'user', content: 'Show the history fixture.', timestamp: Date.parse(timestamp) } },
      { type: 'message', id: 'b0b1c2d3', parentId: 'a0b1c2d3', timestamp, message: {
        role: 'assistant', content: [{ type: 'text', text: '## Old answer before installation\n\n| Item | Count |\n| --- | --- |\n| Fixture | 42 |' }],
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
    await page.getByRole('button', { name: 'Open Workspace' }).click();
    await page.getByRole('button', { name: /^First task/ }).click();
    const zones = page.getByRole('tabpanel').getByRole('region', { name: 'Zone', exact: true });
    const pi = zones.filter({ has: page.getByRole('heading', { name: 'Terminal', exact: true }) });
    await pi.getByText('Attached', { exact: true }).waitFor();
    const inputs = page.getByRole('tabpanel').locator('[data-terminal-input]');
    const border = (zone) => zone.evaluate((element) => getComputedStyle(element).borderTopColor);
    async function expectTerminalFocus(input) {
      await page.waitForFunction((element) => document.activeElement === element, await input.elementHandle(), { timeout: 5_000 });
    }
    await expectTerminalFocus(inputs.first());
    const focusedBorder = await border(pi);
    const piInput = await inputs.first().elementHandle();
    async function openPiPreview(page, terminal, heading = 'Old answer before installation') {
      const label = '[ Open in Workspace ]';
      const row = terminal.locator('.xterm-rows > div').filter({ hasText: label }).last();
      try { await row.waitFor({ timeout: 4000 }); }
      catch (error) { throw new Error(`Preview link is missing: ${await terminal.locator('.xterm-rows').innerText()}`, { cause: error }); }
      const link = await row.evaluate((node, label) => {
        const column = node.textContent.replaceAll('\u00a0', ' ').indexOf(label);
        if (column !== 1) throw new Error(`Expected a one-cell indent, got column ${column}: ${node.textContent}`);
        const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
        for (let text; (text = walker.nextNode());) {
          const start = text.textContent.replaceAll('\u00a0', ' ').indexOf(label);
          if (start < 0) continue;
          const range = document.createRange();
          range.setStart(text, start);
          range.setEnd(text, start + label.length);
          const { x, y, width, height } = range.getBoundingClientRect();
          return { x: x + width / 2, y: y + height / 2 };
        }
        throw new Error(`No link text in row: ${node.textContent}`);
      }, label);
      await page.mouse.move(link.x, link.y);
      await page.mouse.click(link.x, link.y);
      const preview = page.getByRole('article', { name: 'Pi response' });
      await preview.getByRole('heading', { name: heading }).waitFor();
      return preview;
    }
    const readHistory = async () => (await readFile(history, 'utf8')).trim().split('\n').map(JSON.parse);
    const historyPreview = await openPiPreview(page, pi);
    assert.match(await historyPreview.getByRole('table').innerText(), /Fixture\s+42/);
    await zones.filter({ has: historyPreview }).getByRole('button', { name: 'Close zone' }).click();
    assert.equal(await piInput.evaluate((node) => node.isConnected), true, 'Previewing history must preserve the Pi view');
    assert.deepEqual((await readHistory()).filter((entry) => entry.type !== 'thinking_level_change'), oldSession,
      'Opening a historical reply must not add entries or change the original messages');
    await pi.getByRole('button', { name: 'Split side by side' }).click();
    assert.equal(await piInput.evaluate((node) => node.isConnected), true, 'Splitting must preserve the existing Pi view');
    await zones.nth(1).getByRole('button', { name: 'Open Shell' }).click();
    const shell = zones.filter({ has: page.getByRole('heading', { name: 'Shell', exact: true }) });
    await shell.getByText('Attached', { exact: true }).waitFor();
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
    await page.keyboard.press('Enter');
    const shellOutput = shell.locator('.xterm-rows').getByText('shell-test-42', { exact: true });
    await shellOutput.waitFor();
    const retainedShell = await shell.locator('[data-terminal-input]').elementHandle();
    const shellWidth = (await shell.boundingBox()).width;
    await pi.getByRole('button', { name: 'Maximize zone' }).click();
    assert.equal(await zones.count(), 1);
    assert.deepEqual(await retainedShell.evaluate((node) => {
      const zone = node.closest('section');
      return { hidden: getComputedStyle(zone).visibility === 'hidden', inert: zone.inert, width: zone.getBoundingClientRect().width };
    }), { hidden: true, inert: true, width: shellWidth });
    await pi.getByRole('button', { name: 'Restore layout' }).click();
    await shell.getByText('Attached', { exact: true }).waitFor();
    assert.equal(await retainedShell.evaluate((node) => node.isConnected), true);
    await shellOutput.waitFor();

    const cwd = await realpath(path.join(root, 'tasks/first'));
    async function activePi() {
      const { terminals } = JSON.parse(await hc('ls', '--json'));
      const details = await Promise.all(terminals.map(async ({ address }) => JSON.parse(await hc('get', address, '--json'))));
      const matches = details.filter(({ argv }) => argv[0] === wrapper);
      assert.equal(matches.length, 1);
      assert.ok(matches[0].pid);
      assert.equal(matches[0].cwd, cwd);
      return matches[0];
    }
    const piText = () => pi.locator('.xterm-rows').textContent({ timeout: 5000 });
    try { await pi.locator('.xterm-rows').getByText(/v\d+\.\d+\.\d+/).first().waitFor({ timeout: 5000 }); }
    catch (error) { throw new Error(`Pi screen: ${await piText()}`, { cause: error }); }
    const before = await activePi();
    if (process.platform !== 'win32') await page.waitForFunction(async () => (await window.workspace.samplePerformance()).pi?.count === 1, undefined, { timeout: 5000, polling: 200 });
    await writeFile(stimulus, 'working - -');
    await taskTab.getByText('Agent working', { exact: true }).waitFor();
    await pi.locator('.xterm-helper-textarea').focus();
    await page.keyboard.type('unsent draft for reattach');
    await pi.locator('.xterm-rows').getByText(/unsent draft for reattach/).waitFor();
    await pi.getByRole('button', { name: 'Maximize zone' }).click();
    await pi.getByRole('button', { name: 'Close zone' }).click();
    await shell.getByText('Attached', { exact: true }).waitFor();
    assert.equal(await retainedShell.evaluate((node) => node.isConnected), true, 'Closing the maximized zone must restore the surviving Shell view');
    assert.equal((await activePi()).pid, before.pid);
    await dashboard.click();
    await desktop.evaluate(() => { globalThis.deliveredNotifications.length = 0; });
    const taskCard = page.getByRole('list', { name: 'Workspace tasks' }).getByRole('button', { name: /^First task/ });
    await writeFile(stimulus, 'idle - -');
    await taskCard.getByText('Agent idle', { exact: true }).waitFor();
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
    await taskCard.click();
    await taskTab.getByText('Question awaiting an answer', { exact: true }).waitFor({ state: 'detached' });
    assert.equal(await taskTab.getByText('Turn complete', { exact: true }).count(), 0);
    await dashboard.click();
    assert.equal(await taskCard.getByText('Question awaiting an answer', { exact: true }).count(), 0);
    assert.equal(await taskCard.getByText('Turn complete', { exact: true }).count(), 0);
    await taskCard.click();
    await writeFile(stimulus, '- close one');
    await taskTab.getByText('Question awaiting an answer', { exact: true }).waitFor({ state: 'detached' });
    await shell.getByRole('button', { name: 'Split top and bottom' }).click();
    await zones.nth(1).getByRole('button', { name: 'Open Pi terminal' }).click();
    await pi.getByText('Attached', { exact: true }).waitFor();
    await pi.locator('.xterm-rows').getByText(/unsent draft for reattach/).waitFor();
    const after = await activePi();
    assert.equal(after.address, before.address);
    assert.equal(after.pid, before.pid);
    assert.ok(after.cols > before.cols && after.rows < before.rows, 'Reattached Pi should adopt the new pane dimensions');
    page.once('dialog', (dialog) => dialog.accept());
    await shell.getByRole('button', { name: 'End session' }).click();
    await shell.getByText('Disconnected', { exact: true }).waitFor();
    assert.equal(JSON.parse(await hc('ls', '--json')).terminals.length, 1);
    await writeFile(stimulus, 'working open restart');
    await taskTab.getByText('Agent working', { exact: true }).waitFor({ state: 'attached' });
    await page.waitForFunction(async (root) => (await window.workspace.getAgentActivity(root)).some(({ taskId, activity }) => taskId === 'first' && activity.question), await realpath(root));
    await desktop.close();
    desktop = undefined;
    assert.equal((await activePi()).pid, before.pid, 'Quitting Electron must not stop a herdr session');

    desktop = await launch();
    const reopened = await desktop.firstWindow();
    const restoredCard = reopened.getByRole('button', { name: /^First task/ });
    await restoredCard.getByText('Agent working', { exact: true }).waitFor();
    await restoredCard.getByText('Question awaiting an answer', { exact: true }).waitFor();
    assert.equal(await reopened.getByRole('tab').count(), 2);
    await reopened.getByRole('tab', { name: /^First task/ }).waitFor();
    assert.equal(await reopened.locator('.xterm').count(), 0);
    assert.equal((await activePi()).pid, before.pid);
    await writeFile(stimulus, 'done - -');
    await restoredCard.getByText('Turn complete', { exact: true }).waitFor();
    assert.equal(await restoredCard.getByText('Question awaiting an answer', { exact: true }).isVisible(), true);
    await writeFile(stimulus, '- close restart');
    await restoredCard.getByText('Question awaiting an answer', { exact: true }).waitFor({ state: 'detached' });
    await restoredCard.click();
    const restoredZones = reopened.getByRole('region', { name: 'Zone', exact: true });
    const restoredPi = restoredZones.filter({ has: reopened.getByRole('heading', { name: 'Terminal', exact: true }) });
    await restoredPi.getByText('Attached', { exact: true }).waitFor();
    await restoredPi.locator('.xterm-rows').getByText(/unsent draft for reattach/).waitFor();
    const restored = await activePi();
    assert.equal(restored.address, before.address);
    assert.equal(restored.pid, before.pid);
    assert.equal(await reopened.getByRole('tab', { name: /^First task/ }).getByText('Turn complete', { exact: true }).count(), 0);
    const recoveredPreview = await openPiPreview(reopened, restoredPi);
    await restoredZones.filter({ has: recoveredPreview }).getByRole('button', { name: 'Close zone' }).click();

    reopened.once('dialog', (dialog) => dialog.accept());
    await restoredPi.getByRole('button', { name: 'End session' }).click();
    await restoredPi.getByText('Disconnected', { exact: true }).waitFor();
    const foreign = JSON.parse(await hc('run', '--bg', '--no-parent', '--cwd', cwd, '--json', '/bin/sh'));
    await restoredPi.getByRole('button', { name: 'Reconnect' }).click();
    await restoredPi.getByText('Attached', { exact: true }).waitFor();
    const replacement = await activePi();
    assert.notEqual(replacement.address, before.address);
    assert.notEqual(replacement.address, foreign.address);
    const previewAgain = await openPiPreview(reopened, restoredPi);
    await restoredZones.filter({ has: previewAgain }).getByRole('button', { name: 'Close zone' }).click();
    await restoredPi.locator('.xterm-helper-textarea').focus();
    await reopened.keyboard.type('Generate a fresh answer without a network request');
    await reopened.keyboard.press('Enter');
    await restoredPi.locator('.xterm-rows').getByText('New offline answer', { exact: true }).waitFor();
    await restoredPi.locator('.xterm-rows').getByText('[ Open in Workspace ]', { exact: true }).nth(1).waitFor();
    const freshPreview = await openPiPreview(reopened, restoredPi, 'New offline answer');
    const entries = await readHistory();
    const card = entries.find((entry) => entry.type === 'custom' && entry.customType === 'workspace-response-link');
    assert.equal(entries.find((entry) => entry.id === card?.data.entryId)?.message?.content[0]?.text, '## New offline answer');

    await restoredZones.filter({ has: freshPreview }).getByRole('button', { name: 'Close zone' }).click();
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
    assert.equal(await measureWheel(1), 19, 'Pi should use sensitivity 4 by default');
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
    assert.equal(await measureWheel(2), 9, 'The new sensitivity should apply without reconnecting');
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
    await restoredPi.getByRole('button', { name: 'Close zone' }).click();
    await reviewZone.getByRole('button', { name: 'Add review to Pi draft' }).click();
    await reviewZone.getByText('Added to the Pi draft. Nothing was sent.').waitFor();
    await reviewZone.getByRole('button', { name: 'Split side by side' }).click();
    await restoredZones.getByRole('button', { name: 'Open Pi terminal' }).click();
    await reloadedRows.getByText('Existing draft text', { exact: true }).waitFor();
    await reloadedRows.getByText('Please expand this explanation.', { exact: true }).waitFor();
    assert.equal(await readFile(history, 'utf8'), transcript, 'Draft insertion must not submit a turn');
    assert.equal((await activePi()).pid, replacement.pid, 'Inserting review notes must not replace Pi');
    await reviewZone.getByRole('button', { name: 'Review notes (1)', exact: true }).click();
    await restoredPi.getByRole('button', { name: 'Close zone' }).click();
    async function quoteToDraft() {
      await responseForReview.getByRole('heading', { name: 'New offline answer' }).click();
      await reviewZone.getByRole('group', { name: 'Selection actions' }).getByRole('button', { name: 'Add selection to Pi draft' }).click();
      await reviewZone.getByText('Selection added to the Pi draft.').waitFor();
      await reloadedRows.getByText('[Text note]', { exact: true }).first().waitFor();
      const input = await restoredPi.locator('.xterm-helper-textarea').elementHandle();
      await reopened.waitForFunction((input) => document.activeElement === input, input, { timeout: 5000 });
    }
    await quoteToDraft();
    assert.equal((await activePi()).pid, replacement.pid, 'Selection insertion must reattach the same Pi process');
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
    assert.match(expected.source, /^workspace-pi:\/\/response\/.+:1:1$/);
    const json = JSON.stringify(expected, null, 2);
    assert.deepEqual(parts.slice(1), [
      `${json}\nPlease expand this explanation.\n\n`,
      `${json}\nBefore the second quote\n`,
      `${json}\nContinued typing`,
    ]);
    assert.equal(await readFile(history, 'utf8'), transcript, 'Quoting a selection must not submit a turn');
  } finally {
    try { await desktop?.close(); }
    finally {
      try { if (coreStarted) await hc('server', 'stop', '--json'); }
      finally { await rm(scratch, { recursive: true, force: true }); }
    }
  }
});
