const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { mkdir, mkdtemp, readFile, realpath, rename: movePath, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const electron = require('electron');
const { _electron } = require('playwright');

const appDir = path.resolve(__dirname, '../..');
const exec = promisify(execFile);
const hcBinary = process.env.WORKSPACE_TEST_HC_BIN;
const piBinary = process.env.WORKSPACE_TEST_PI_BIN;
const adapterSource = process.env.WORKSPACE_TEST_MCP_ADAPTER && path.resolve(process.env.WORKSPACE_TEST_MCP_ADAPTER);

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

const copyPiReferenceLabel = 'Copy Pi Session Reference';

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
  assert.deepEqual(await desktop.evaluate(() => globalThis.detachedTabMenu), ['Rename Tab…', ...(pi ? [copyPiReferenceLabel] : []), 'Detach Session']);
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
    import { existsSync, readFileSync, writeFileSync } from 'node:fs';
    const saved = resolve('../../../../.the-workspace/fixture-tags.json');
    const tasks = [
      { id: 'first', title: 'First task', archived: false, tags: existsSync(saved) ? JSON.parse(readFileSync(saved, 'utf8')) : ['frontend', 'needs-review'], parent: 'second', jira: 'https://example.invalid/browse/DEMO-1', error: null },
      { id: 'second', title: 'Second task', archived: false, error: null },
      { id: 'retired', title: 'Retired child', parent: 'second', archived: true, error: null },
    ].map((task) => ({ ...task, path: resolve('../../../../tasks', task.id) }));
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

test('active task cards, open briefings and selected file previews follow disk edits', { timeout: 25_000 }, async () => {
  const scratch = await realpath(await mkdtemp(path.join(tmpdir(), 'workspace-live-files-')));
  const root = path.join(scratch, 'workspace');
  const taskDir = path.join(root, 'tasks/first');
  let desktop;
  try {
    await createFixture(root);
    await writeFile(path.join(taskDir, 'first.md'), '# Before briefing\n\nInitial content.');
    await writeFile(path.join(taskDir, 'note.md'), '# Before file');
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
      const tasks = load(resolve('../../../../tasks'));
      console.log(JSON.stringify(process.argv[2] === 'list' ? { tasks } : tasks.find(task => task.id === process.argv[3])));
    `);
    desktop = await launchDesktop(path.join(scratch, 'profile'), { ...process.env, WORKSPACE_HC_BIN: path.join(scratch, 'missing-hc') });
    await desktop.evaluate(({ dialog }, root) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
    }, root);
    const page = await desktop.firstWindow();
    page.setDefaultTimeout(6000);
    await page.getByRole('button', { name: 'Open Workspace' }).click();
    await assert.rejects(page.evaluate(() => window.workspace.listTasks('/other')), /Invalid workspace selection/);
    const cards = page.getByRole('list', { name: 'Workspace tasks' });
    await cards.getByRole('button', { name: /^Before briefing/ }).click();
    const zones = page.getByRole('region', { name: 'Zone', exact: true });
    await zones.first().getByRole('button', { name: 'Split side by side' }).click();
    await zones.nth(1).getByRole('button', { name: 'Add Briefing' }).click();
    await page.getByRole('heading', { name: 'Before briefing' }).waitFor();
    await zones.nth(1).getByRole('button', { name: 'Split top and bottom' }).click();
    await zones.nth(2).getByRole('button', { name: 'Browse files' }).click();
    await zones.nth(2).getByRole('button', { name: 'note.md', exact: true }).click();
    await page.getByRole('heading', { name: 'Before file' }).waitFor();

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
    await writeFile(path.join(taskDir, 'note.md'), '# Recreated file');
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
    await page.getByRole('tab', { name: 'After briefing' }).click();
    await page.getByRole('heading', { name: 'Recreated file' }).waitFor();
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
    })), { nodeRequire: 'undefined', bridge: ['appendPiDraft', 'attachTerminal', 'chooseWorkspace', 'detachTerminal', 'endTerminal', 'getAgentActivity', 'getBackendStatus', 'getFileVersion', 'getJiraSettings', 'getJiraSyncStatus', 'getRepositoryStatus', 'getWorkspaceSettings', 'insertPiDraft', 'listFiles', 'listSubagents', 'listTasks', 'onAgentActivityChanged', 'onJiraSyncUpdate', 'onOpenSettings', 'onRepositoryStatusChanged', 'onSubagentsChanged', 'onTasksChanged', 'onWorkspaceSettingsChanged', 'openWebLink', 'previewPiResponse', 'readFile', 'readTask', 'readTerminal', 'refreshJiraSync', 'refreshRepositories', 'removeJiraSettings', 'resizeTerminal', 'restoreWorkspace', 'samplePerformance', 'saveJiraSettings', 'saveOpenTabs', 'showTabMenu', 'updateTag', 'writeTerminal'] });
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
      assert.equal(tab.x - bar.x, 88, 'The native control group should have 14px of space on both sides');
    }
    await openWorkspace.click();
    const tasks = page.getByRole('list', { name: 'Workspace tasks' });
    const first = tasks.getByRole('button', { name: /^First task/ });
    await first.waitFor();
    assert.equal(await tasks.getByRole('listitem').count(), 2, 'Each active task has its own dashboard card');
    const tag = first.locator('[data-task-tag="frontend"]');
    await first.locator('[data-task-tag="needs-review"] svg.lucide-trophy').waitFor();
    assert.equal(await page.getByText('Could not load tag styles:', { exact: false }).count(), 0);
    assert.deepEqual(await first.locator('[data-task-tag]').allTextContents(), ['needs-review', 'frontend']);
    const painted = await tag.evaluate((element) => getComputedStyle(element).backgroundColor);
    await theme.selectOption('dark');
    assert.notEqual(await tag.evaluate((element) => getComputedStyle(element).backgroundColor), painted);
    await theme.selectOption('system');
    const footer = page.getByRole('contentinfo', { name: 'Application status' });
    const repositories = footer.getByRole('button', { name: 'Repositories', exact: true });
    await repositories.locator('svg[data-brand="git"]').waitFor();
    await repositories.getByText('up to date', { exact: true }).waitFor();
    await repositories.click();
    await page.getByRole('dialog', { name: 'Repository synchronization' }).getByText('No reference repositories.').waitFor();
    await page.keyboard.press('Escape');
    const performance = footer.getByRole('button', { name: 'Performance monitor' });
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
    assert.equal(await tasks.getByRole('listitem').count(), 1);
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
    assert.deepEqual(await modulePicker.getByRole('button').allTextContents(), ['Open Pi terminal', 'Open Shell', 'Add Briefing', 'Browse files']);
    await page.keyboard.press('Escape');
    await modulePicker.waitFor({ state: 'hidden' });
    await addModule.click();
    await modulePicker.getByRole('button', { name: 'Add Briefing' }).click();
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
    await merged.getByRole('button', { name: 'Add Briefing' }).click();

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
    assert.equal(await missing.getByRole('button', { name: 'Open Workspace' }).isEnabled(), true);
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
    await page.getByRole('button', { name: 'Open Workspace' }).click();
    const card = page.getByRole('list', { name: 'Workspace tasks' });
    await card.getByText('status:In Progress', { exact: true }).waitFor();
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
    await card.getByText('status:Ready for Review', { exact: true }).waitFor();
    assert.equal(await card.getByText('status:In Progress', { exact: true }).count(), 0);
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
    await Promise.all([page.waitForEvent('close', { timeout: 6000 }),
      desktop.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); })]);
    const [reopened] = await Promise.all([desktop.waitForEvent('window', { timeout: 6000 }), openSettings()]);
    await reopened.getByRole('dialog', { name: 'Jira Cloud' }).waitFor({ timeout: 6000 });
  } finally {
    await desktop?.close();
    await rm(scratch, { recursive: true, force: true });
  }
});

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
    await page.getByRole('button', { name: 'Open Workspace' }).click();
    await page.getByRole('button', { name: /^First task/ }).click();
    const rename = page.getByRole('dialog', { name: 'Rename tab' });
    await page.getByRole('button', { name: 'End session' }).waitFor();
    await page.getByRole('tab', { name: 'first', exact: true }).click({ button: 'right' });
    await rename.getByLabel('Tab name').fill('Task agent');
    assert.deepEqual(await desktop.evaluate(() => globalThis.tabMenu), ['Rename Tab…', copyPiReferenceLabel, 'Detach Session']);
    if (process.platform === 'darwin') assert.deepEqual(await desktop.evaluate(() => globalThis.tabMenuIcons), [true, true, true]);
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
    const extra = zones.filter({ has: page.getByRole('button', { name: 'Browse files' }) });
    await extra.getByRole('button', { name: 'Browse files' }).click();
    await panel.getByRole('button', { name: 'root-note.md' }).waitFor();
    assert.equal(await panel.getByRole('button', { name: 'Task', exact: true }).count(), 0);
    assert.equal(await panel.getByRole('button', { name: 'Add Briefing' }).count(), 0);
    const filesTab = zones.getByRole('tab', { name: 'Files', exact: true });
    const filesZone = zones.filter({ has: page.getByRole('tab', { name: 'Files', exact: true }) });
    await filesZone.getByRole('button', { name: 'Add module' }).click();
    await page.getByRole('dialog', { name: 'Add module' }).getByRole('button', { name: 'Open Pi terminal' }).click();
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
    assert.equal(await filesTab.locator('.agent-marker').count(), 0);
    await tab.getByText('Agent error', { exact: true }).waitFor();
    assert.equal(await tab.getByText('Agent idle', { exact: true }).count(), 0, 'Idle does not accompany other statuses on the screen tab');
    const [{ address: secondAddress }] = (await generalTerminals()).filter(({ address }) => address !== firstAddress);
    await copyPiReference(desktop, renamedPi, `Pi session: Herdr terminal ${firstAddress} (core ID: ${core.core.id})`, () => renamedPi.press('Shift+F10'));
    await copyPiReference(desktop, secondPi, `Pi session: Herdr terminal ${secondAddress} (core ID: ${core.core.id})`);
    assert.equal(await filesTab.getAttribute('aria-selected'), 'true', 'Copying the inactive Pi tab does not select it');
    await renamedPi.getByText('Agent idle', { exact: true }).waitFor();
    assert.equal(await screenTabs.getByRole('tab', { name: /^First task/ }).getByText('Agent error', { exact: true }).count(), 0);
    await desktop.evaluate(() => { globalThis.cancelTabMenu = true; });
    await tab.click({ button: 'right' });
    assert.deepEqual(await desktop.evaluate(() => globalThis.tabMenu), ['Rename Tab…']);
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

test('Pi and a subtask worker survive Electron closing, exchange peer reports, and request a restart', { timeout: 60_000, skip: !hcBinary || !piBinary }, async () => {
  const scratch = await mkdtemp(path.join('/tmp', 'ws-delegate-'));
  const root = path.join(scratch, 'workspace');
  const subtask = path.join(root, 'tasks', 'first', 'tasks', 'review');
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
  for (const key of ['HC_SOCKET', 'HC_TERMINAL_ID', 'HC_TERMINAL_SOCKET']) delete env[key];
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
    await mkdir(subtask, { recursive: true });
    await writeFile(path.join(subtask, 'review.md'), '# Review subtask');
    const subtaskCwd = await realpath(subtask);
    await writeFile(fixture, `
      import { existsSync, writeFileSync } from 'node:fs';
      import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
      export default function(pi) {
        const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
        pi.registerProvider('fixture', {
          baseUrl: 'http://127.0.0.1', apiKey: 'fixture', api: 'fixture-delegation',
          models: [{ id: 'offline-test', name: 'Offline Test', reasoning: false, input: ['text'], cost, contextWindow: 32000, maxTokens: 2048 }],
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
            const peer = lastUser.match(/Peer smoke (draft|ok): (Pi session: Herdr terminal t[a-z0-9]+ \\(core ID: [a-f0-9]{32}\\))/);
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
              if (process.cwd() !== ${JSON.stringify(subtaskCwd)}) {
                say('Worker started outside the subtask');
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
              emit([{ type: 'toolCall', id: 'delegate-fixture', name: 'workspace_delegate', arguments: { mode: 'spawn', name: 'Fixture reviewer', task: 'Return the offline report', cwd: 'tasks/review', argv: ['--thinking', 'off'] } }], 'toolUse');
            } else say('Parent is ready for a report');
            return stream;
          },
        });
        pi.on('agent_start', () => process.stdout.write('\\x1b]7501;state=working\\x07'));
        pi.on('agent_settled', () => process.stdout.write('\\x1b]7501;state=done\\x07'));
      }
    `);
    await writeFile(wrapper, `#!/bin/sh\nexport PI_CODING_AGENT_DIR=${quote(path.join(scratch, 'pi-home'))}\nif [ "$WORKSPACE_DELEGATION_ID" = "" ] && [ "\${PWD##*/}" = first ]; then\n  set -- --session ${quote(history)} "$@"\nfi\nexec ${quote(piBinary)} --offline --no-approve --model fixture/offline-test --no-extensions --no-skills --no-themes --no-prompt-templates -e ${quote(fixture)} "$@"\n`, { mode: 0o700 });
    const core = JSON.parse(await hc('server', 'start', '--json'));
    coreStarted = true;
    assert.equal(core.live, 0);
    desktop = await launch();
    await desktop.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
    }, root);
    const page = await desktop.firstWindow();
    await page.getByRole('button', { name: 'Open Workspace' }).click();
    await page.getByRole('button', { name: /^First task/ }).click();
    const parent = page.getByRole('region', { name: 'Zone', exact: true }).filter({ has: page.getByRole('tab', { name: 'first', exact: true }) });
    await parent.locator('.xterm-rows').getByText(/offline-test/).last().waitFor();
    await parent.locator('[data-terminal-input]').focus();
    await page.keyboard.insertText('Delegate once.');
    await page.keyboard.press('Enter');
    const leadTab = parent.getByRole('tab', { name: 'first', exact: true });
    const childTab = page.getByRole('tab', { name: 'Fixture reviewer', exact: true });
    const childZone = page.getByRole('region', { name: 'Zone', exact: true }).filter({ has: childTab });
    const parentMenu = () => parent.getByRole('button', { name: 'Subagents', exact: true });
    const childEntry = () => page.getByRole('dialog', { name: 'Subagents' }).getByRole('button', { name: /Fixture reviewer/ });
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
    assert.equal(before.cwd, subtaskCwd);
    assert.deepEqual(await page.evaluate((folder) => window.workspace.listSubagents(folder, 'second'), canonicalRoot), []);
    const leadInfo = () => hc('get', child.parent, '--json').then(JSON.parse);
    const originalLead = await leadInfo();
    await parentMenu().click();
    await childEntry().click();
    await focus('Fixture reviewer');
    await childZone.getByRole('button', { name: 'Go to parent agent' }).click();
    await focus('first');
    await copyPiReference(desktop, childTab, `Pi session: Herdr terminal ${child.address} (core ID: ${core.core.id})`);
    await copyPiReference(desktop, leadTab, `Pi session: Herdr terminal ${child.parent} (core ID: ${core.core.id})`);
    await selectDetachMenuItem(desktop, childTab);
    assert.equal(await childTab.count(), 0);
    await taskTab.getByText('Agent working', { exact: true }).waitFor();
    assert.equal((await childInfo()).pid, before.pid);
    await parentMenu().click();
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
    await childZone.getByRole('button', { name: 'Go to parent agent' }).click();
    await focus('first');
    await selectDetachMenuItem(desktop, leadTab);
    assert.equal(await leadTab.count(), 0);
    await childZone.getByRole('button', { name: 'Go to parent agent' }).click();
    await focus('first');
    assert.equal(await childZone.getByRole('tab', { name: 'first', exact: true }).count(), 1);
    assert.equal((await leadInfo()).pid, originalLead.pid, 'Reopening the lead attaches to the original process');
    assert.deepEqual((await list()).map(({ address }) => address), [child.address]);
    const piTerminals = JSON.parse(await hc('ls', '--json')).terminals.filter(({ address }) => [child.address, child.parent].includes(address));
    assert.equal(piTerminals.length, 2);
    await desktop.close();
    desktop = undefined;
    await writeFile(release, 'finish');
    const delivered = async () => {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const entries = await readFile(history, 'utf8');
        if (entries.includes('Parent handled the final report')) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const screen = await hc('read', child.address, '--lines', '30');
      throw new Error(`The parent did not process the final report while Electron was closed. Child: ${screen}\nParent: ${await hc('read', child.parent, '--lines', '30')}`);
    };
    await delivered();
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
    assert.equal(JSON.parse(await hc('ls', '--json')).terminals.length, 2, 'Follow-ups do not launch extra processes');
    const workerTab = restored.getByRole('tab', { name: 'Fixture reviewer', exact: true });
    await workerTab.getByText('Turn complete', { exact: true }).waitFor();
    const reopenedTask = reopened.getByRole('tab', { name: /^First task/ });
    await reopenedTask.getByText('Turn complete', { exact: true }).waitFor();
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
    const workerTabId = await splitWorkerTab.getAttribute('id');
    const workerEnd = splitWorkerTab.locator('..').getByRole('button', { name: 'End session' });
    await workerEnd.waitFor();
    reopened.once('dialog', (dialog) => dialog.accept());
    await workerEnd.click();
    await reopened.locator(`[id="${workerTabId}"]`).waitFor({ state: 'detached' });
    assert.deepEqual(await reopened.evaluate((folder) => window.workspace.listSubagents(folder, 'first'), canonicalRoot), []);
    assert.equal((await leadInfo()).pid, originalLead.pid);

    await reopened.getByRole('tab', { name: 'The Workspace' }).click();
    await reopened.getByRole('button', { name: /^Second task/ }).click();
    const peerPanel = reopened.getByRole('tabpanel', { name: 'second', exact: true });
    await peerPanel.locator('.xterm-rows').getByText(/offline-test/).last().waitFor();
    const otherAddress = JSON.parse(await hc('ls', '--json')).terminals.find(({ cwd, address }) => cwd?.endsWith('/tasks/second') && address !== child.parent)?.address;
    assert.ok(otherAddress, 'A second, independent Pi is already running');
    const otherTerminal = JSON.parse(await hc('get', otherAddress, '--json'));
    const peerRef = `Pi session: Herdr terminal ${otherTerminal.address} (core ID: ${core.core.id})`;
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
    assert.equal((await leadInfo()).pid, originalLead.pid, 'Approved app restart does not replace Pi');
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

test('MCP Apps open in the existing right zone and preserve independent views, consent and teardown', { timeout: 45_000, skip: !hcBinary || !piBinary || !adapterSource }, async () => {
  const scratch = await mkdtemp(path.join('/tmp', 'ws-mcp-apps-'));
  const root = path.join(scratch, 'workspace');
  const piHome = path.join(scratch, 'pi-home');
  const wrapper = path.join(scratch, 'pi-fixture');
  const browser = path.join(scratch, 'fixture-browser');
  const launchLog = path.join(scratch, 'browser-launched');
  const env = { ...process.env, HC_SESSION: path.basename(scratch), XDG_RUNTIME_DIR: path.join(scratch, 'run') };
  for (const key of ['HC_SOCKET', 'HC_TERMINAL_ID', 'MCP_UI_VIEWER']) delete env[key];
  for (const key of ['CONFIG', 'DATA', 'STATE', 'CACHE']) env[`XDG_${key}_HOME`] = path.join(scratch, key.toLowerCase());
  const hc = async (...args) => JSON.parse((await exec(hcBinary, args, { env, timeout: 8000 })).stdout);
  const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
  let desktop;
  let coreStarted = false;
  try {
    await Promise.all([createFixture(root), mkdir(piHome), mkdir(env.XDG_RUNTIME_DIR, { mode: 0o700 })]);
    await writeFile(path.join(piHome, 'settings.json'), JSON.stringify({ packages: [adapterSource], extensions: ['-builtin:mcp'] }));
    await writeFile(path.join(piHome, 'mcp-adapter.json'), JSON.stringify({ mcpServers: { charts: {
      command: process.execPath, args: [path.join(__dirname, 'fixtures', 'mcp-app-server.mjs')],
    } } }));
    const fixture = path.join(scratch, 'fixture.ts');
    await writeFile(fixture, `export default function (pi) {
      pi.registerCommand('fixture-chart', { handler: async (label, ctx) => {
        const request = { version: 1, server: 'charts', tool: 'chart', args: { label } };
        pi.events.emit('pi-mcp-adapter:runtime-tool-call:v1', request);
        const outcome = await request.result;
        ctx.ui.notify(outcome?.ok ? JSON.stringify(outcome.result.content.map(block => block.text)).replace(/http:\\/\\/[^ ]+/g, '[local URL]') : String(outcome?.error ?? 'Adapter unavailable'));
      } });
    }`);
    await writeFile(browser, `#!/bin/sh\ntouch ${quote(launchLog)}\n`, { mode: 0o700 });
    await writeFile(wrapper, `#!/bin/sh\nexport PI_CODING_AGENT_DIR=${quote(piHome)} BROWSER=${quote(browser)}\nexec ${quote(piBinary)} --offline --no-approve --no-skills --no-prompt-templates -e ${quote(fixture)} "$@"\n`, { mode: 0o700 });
    const core = await hc('server', 'start', '--json');
    coreStarted = true;
    assert.equal(core.live, 0);
    desktop = await launchDesktop(path.join(scratch, 'profile'), { ...env, WORKSPACE_HC_BIN: hcBinary, WORKSPACE_PI_BIN: wrapper });
    await desktop.evaluate(({ dialog }, fixture) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [fixture] }); }, root);
    const page = await desktop.firstWindow();
    page.setDefaultTimeout(6500);
    await page.getByRole('button', { name: 'Open Workspace' }).click();
    await page.getByRole('button', { name: /^First task/ }).click();
    const zones = page.getByRole('region', { name: 'Zone', exact: true });
    const input = zones.first().locator('[data-terminal-input]');
    await zones.first().getByRole('button', { name: 'Split side by side' }).click();
    const right = zones.nth(1);
    await right.getByRole('button', { name: 'Add Briefing' }).click();
    const briefing = right.getByRole('tab', { name: 'Briefing', exact: true });
    await briefing.waitFor();
    await zones.first().locator('.xterm-rows').getByText('MCP: 1 server enabled', { exact: false }).waitFor();
    async function chart(label) {
      await input.focus();
      await page.keyboard.insertText(`/fixture-chart ${label}`);
      await page.keyboard.press('Enter');
    }
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await chart('Alpha');
    const module = right.getByRole('region', { name: 'MCP Apps', exact: true });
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
    assert.equal(await first.locator('body').evaluate(() => typeof window.workspace), 'undefined');
    await first.getByRole('textbox', { name: 'Local state' }).fill('keep Alpha state');
    await first.locator('html[data-host-theme="dark"]').waitFor({ state: 'attached' });
    await host(0).locator('html[data-theme="dark"]').waitFor({ state: 'attached' });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    await first.locator('html[data-host-theme="light"]').waitFor({ state: 'attached' });
    await host(0).locator('html[data-theme="light"]').waitFor({ state: 'attached' });
    assert.equal(await first.getByRole('textbox', { name: 'Local state' }).inputValue(), 'keep Alpha state');
    await chart('Beta');
    const secondChoice = module.getByRole('button', { name: '2. charts · chart', exact: true });
    await secondChoice.waitFor();
    assert.equal(await secondChoice.getAttribute('aria-pressed'), 'false');
    assert.equal(await page.getByRole('tab', { name: 'MCP Apps', exact: true }).count(), 1);
    assert.equal(await input.evaluate((el) => document.activeElement === el), true);
    await first.getByText('Result Alpha', { exact: true }).waitFor();
    await secondChoice.click();
    const second = appFrame(1);
    // Beta does not return until its own app has called the details tool.
    await second.getByText('Waiting for data', { exact: true }).waitFor();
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
    await chart('Gamma');
    await secondChoice.click();
    await appFrame(1).getByText('Result Gamma', { exact: true }).waitFor();
    await Promise.all([
      teardownMessage('acknowledged', 'Alpha'), teardownMessage('requested', 'Gamma'),
      right.getByRole('button', { name: 'Close MCP Apps', exact: true }).click(),
    ]);
    await module.waitFor({ state: 'detached' });
    assert.equal(await briefing.count(), 1);
    await assert.rejects(readFile(launchLog), { code: 'ENOENT' });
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
    await page.getByRole('button', { name: 'Open Workspace' }).click();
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
    await right.getByRole('button', { name: 'Add Briefing' }).click();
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
    assert.equal(await reopened.getByRole('tab', { name: 'Image preview', exact: true }).count(), 0, 'Image previews are not saved in the layout');
    assert.equal((await hc('get', address, '--json')).pid, pid, 'Reattachment must keep the same Pi process');
  } finally {
    try { await desktop?.close(); }
    finally {
      try { if (coreStarted) await hc('server', 'stop', '--json'); }
      finally { await rm(scratch, { recursive: true, force: true }); }
    }
  }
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
    const originalMarkdown = `## Old answer before installation\n\n[Fixture docs](${docsHref}) · [Local file](file:///tmp/example.md)\n\n| Item | Count |\n| --- | --- |\n| Fixture | 42 |`;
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
    await page.getByRole('button', { name: 'Open Workspace' }).click();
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
      const label = '[ Open in Workspace ]';
      const rows = terminal.locator('.xterm-rows');
      let link;
      try {
        // xterm may replace rows on resize; find the link and its coordinates in one read.
        link = await (await page.waitForFunction(({ rows, label }) => {
          const row = [...rows.children].findLast((node) => node.textContent.replaceAll('\u00a0', ' ').includes(label));
          if (!row) return false;
          const column = row.textContent.replaceAll('\u00a0', ' ').indexOf(label);
          if (column !== 1) throw new Error(`Expected a one-cell indent, got column ${column}: ${row.textContent}`);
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
        }, { rows: await rows.elementHandle(), label }, { timeout: 4000 })).jsonValue();
      } catch (error) { throw new Error(`Preview link is missing: ${await rows.innerText()}`, { cause: error }); }
      await page.mouse.move(link.x, link.y);
      await page.mouse.click(link.x, link.y);
      const preview = page.getByRole('article', { name: 'Pi response' });
      await preview.getByRole('heading', { name: heading }).waitFor();
      return preview;
    }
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
    await zones.filter({ has: historyPreview }).getByRole('button', { name: 'Close Pi response' }).click();
    assert.equal(await piInput.evaluate((node) => node.isConnected), true, 'Previewing history must preserve the Pi view');
    assert.deepEqual((await readHistory()).filter((entry) => entry.type !== 'thinking_level_change'), oldSession,
      'Opening a historical reply must not add entries or change the original messages');
    await pi.getByRole('button', { name: 'Split side by side' }).click();
    assert.equal(await piInput.evaluate((node) => node.isConnected), true, 'Splitting must preserve the existing Pi view');
    await zones.nth(1).getByRole('button', { name: 'Add module' }).click();
    await page.getByRole('dialog', { name: 'Add module' }).getByRole('button', { name: 'Open Shell' }).click();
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
    await page.keyboard.press('Enter');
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
    await zones.nth(1).getByRole('button', { name: 'Open Pi terminal' }).click();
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
    assert.equal(await shellTab.locator('.agent-marker').count(), 0);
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
    await zones.nth(2).waitFor({ state: 'detached' });
    assert.equal(await pi.count(), 1);
    assert.equal((await activePi()).pid, before.pid);

    const [firstShell] = await terminalsFor('/bin/sh');
    await shell.getByRole('button', { name: 'Split top and bottom' }).click();
    await zones.last().getByRole('button', { name: 'Open Shell' }).click();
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
    await shell.getByRole('button', { name: 'Split top and bottom' }).click();
    await zones.last().getByRole('button', { name: 'Open Shell' }).click();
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
    assert.equal(await zones.count(), 2, 'Ending the last terminal in a maximized zone restores its siblings');
    assert.equal(await shell.count(), 1);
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
    await taskTab.locator('.agent-question-icon').waitFor();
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
    assert.equal(await reopened.getByRole('tab').count(), 2);
    await reopened.getByRole('tab', { name: /^First task/ }).waitFor();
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
    await writeFile(stimulus, '- close restart');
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
    assert.deepEqual(await terminalsFor('/bin/sh'), []);
    await reopened.getByRole('tab', { name: /^First task/ }).getByText('Agent idle', { exact: true }).waitFor();
    const recoveredPreview = await openPiPreview(reopened, restoredPi);
    await restoredZones.filter({ has: recoveredPreview }).getByRole('button', { name: 'Close Pi response' }).click();

    reopened.once('dialog', (dialog) => dialog.accept());
    await restoredPi.getByRole('button', { name: 'End session' }).click();
    await restoredPi.waitFor({ state: 'detached' });
    assert.deepEqual(await terminalsFor(wrapper), []);
    const foreign = JSON.parse(await hc('run', '--bg', '--no-parent', '--cwd', cwd, '--json', '/bin/sh'));
    await restoredZones.getByRole('button', { name: 'Open Pi terminal', exact: true }).click();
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
    await reviewZone.getByRole('button', { name: 'Add review to Pi draft' }).click();
    await reviewZone.getByText('Added to the Pi draft. Nothing was sent.').waitFor();
    // Verify the full multiline draft below from Pi's editor snapshot, not the viewport.
    assert.equal(await readFile(history, 'utf8'), transcript, 'Draft insertion must not submit a turn');
    assert.equal((await activePi()).pid, replacement.pid, 'Inserting review notes must not replace Pi');
    await reviewZone.getByRole('button', { name: 'Review notes (1)', exact: true }).click();
    async function quoteToDraft() {
      await responseForReview.getByRole('heading', { name: 'New offline answer' }).click();
      await reviewZone.getByRole('group', { name: 'Selection actions' }).getByRole('button', { name: 'Add selection to Pi draft' }).click();
      await reviewZone.getByText('Selection added to the Pi draft.').waitFor();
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
    assert.match(expected.source, /^workspace-pi:\/\/response\/.+:1:1$/);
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
    await reviewZone.getByRole('group', { name: 'Selection actions' }).getByRole('button', { name: 'Add selection to Pi draft' }).click();
    await reviewZone.getByText('Selection added to the Pi draft.').waitFor();
    assert.equal(await restoredPi.count(), 0, 'Sending a quote must not reopen a closed module');
    await reviewZone.getByRole('button', { name: 'Split side by side' }).click();
    await restoredZones.getByRole('button', { name: 'Open Pi terminal' }).click();
    await restoredPi.getByRole('button', { name: 'End session' }).waitFor();
    const livePi = await terminalsFor(wrapper);
    assert.equal(new Set(livePi.map(({ pid }) => pid)).size, 2, 'Opening Pi must not attach to the closed module’s process');
  } finally {
    try { await desktop?.close(); }
    finally {
      try { if (coreStarted) await hc('server', 'stop', '--json'); }
      finally { await rm(scratch, { recursive: true, force: true }); }
    }
  }
});
