const assert = require('node:assert/strict');
const { mkdir, mkdtemp, realpath, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

// Playwright debug mode can show windows, so clear it before importing the runner.
for (const key of ['PWDEBUG', 'npm_config_pwdebug', 'npm_package_config_pwdebug']) delete process.env[key];
const { _electron } = require('playwright');
const electron = require('electron');
const appDir = path.resolve(__dirname, '../..');
const button = (scope, name) => scope.getByRole('button', { name, exact: true });

async function shortcut(target) {
  await target.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f');
}

async function openFixture(t) {
  const scratch = await realpath(await mkdtemp(path.join(tmpdir(), 'ws-file-find-')));
  const root = path.join(scratch, 'workspace');
  const task = { id: 'find-fixture', title: 'Find fixture', path: path.join(root, 'tasks/find-fixture'), tags: [], archived: false, error: null };
  const scripts = path.join(root, '.agents/skills/the-workspace/scripts');
  const profile = path.join(scratch, 'profile');
  const notes = 'tasks/find-fixture/notes.md';
  const code = 'tasks/find-fixture/sample.ts';
  let desktop;
  t.after(async () => {
    try { await desktop?.close(); }
    finally { await rm(scratch, { recursive: true, force: true }); }
  });
  await Promise.all([scripts, task.path, profile, path.join(root, 'tools')].map(dir => mkdir(dir, { recursive: true })));
  await writeFile(path.join(profile, 'last-workspace.json'), JSON.stringify(root));
  await writeFile(path.join(root, 'tools/run-with-node.sh'), 'exec "$@"\n');
  await writeFile(path.join(scripts, 'task.mjs'), `
    const task = ${JSON.stringify(task)};
    if (process.argv[2] === 'list') console.log(JSON.stringify({ tasks: [task] }));
    else if (process.argv[2] === 'show') console.log(JSON.stringify({ ...task, markdown: '# Fixture' }));
    else throw new Error('Unexpected task command');
  `);
  await writeFile(path.join(root, notes), '# Find notes\n\n**Needle**+text\n\n'
    + 'Filler paragraph.\n\n'.repeat(120) + 'needle+TEXT\n\n[Link](https://example.invalid/source-only)\n');
  await writeFile(path.join(root, code), '// Match.one\n' + '// Filler\n'.repeat(120) + '// match.one\n');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:PI_|WORKSPACE_|HC_|HERDR_|ELECTRON_RENDERER_URL$)/.test(key)));
  desktop = await _electron.launch({ executablePath: electron,
    args: [appDir, `--user-data-dir=${profile}`, '--workspace-hidden-test-window', '--disable-background-networking'],
    env: { ...env, WORKSPACE_HC_BIN: path.join(scratch, 'missing-hc') } });
  const page = await desktop.firstWindow();
  page.setDefaultTimeout(7500);
  const win = await desktop.browserWindow(page);
  async function assertHidden() {
    assert.deepEqual(await win.evaluate(window => [window.isVisible(), window.isFocused()]), [false, false]);
  }
  await assertHidden();
  const taskButton = page.getByRole('button', { name: /^Find fixture/ });
  await taskButton.waitFor();
  await page.evaluate(({ root, task, notes }) => {
    const modules = [{ id: crypto.randomUUID(), value: 'files' }, { id: crypto.randomUUID(), value: 'files' }];
    const zone = module => ({ kind: 'zone', id: crypto.randomUUID(), modules: [module], activeId: module.id });
    localStorage.setItem(`workspace-task-layout:v1:${JSON.stringify([root, task.id, false])}`, JSON.stringify({
      tree: { kind: 'split', id: crypto.randomUUID(), direction: 'side-by-side', ratio: 0.5,
        first: zone(modules[0]), second: zone(modules[1]) },
      filePreviews: Object.fromEntries(modules.map(({ id }) => [id, notes])),
    }));
  }, { root, task, notes });
  await taskButton.click();
  const files = page.getByRole('tabpanel', { name: 'Files', exact: true });
  return { page, left: files.nth(0), right: files.nth(1), code: path.join(root, code), assertHidden };
}

const bar = scope => scope.getByRole('group', { name: 'Find in file' });
const field = scope => bar(scope).getByRole('textbox', { name: 'Find text in file' });
const status = (scope, value) => bar(scope).getByRole('status').getByText(value, { exact: true }).waitFor();
const article = scope => scope.getByRole('article', { name: 'Markdown preview' });

function activeRanges(page) {
  return page.evaluate(() => Array.from(CSS.highlights.get('workspace-file-find-active') ?? [], range => range.toString()));
}

test('Find in files searches rendered Markdown and Monaco and stays scoped to the current pane', { timeout: 40_000 }, async t => {
  const { page, left, right, code, assertHidden } = await openFixture(t);
  await article(left).getByRole('heading', { name: 'Find notes' }).waitFor();
  await article(right).getByRole('heading', { name: 'Find notes' }).waitFor();
  await shortcut(article(left));
  assert.equal(await bar(right).count(), 0);
  await field(left).and(page.locator(':focus')).waitFor();
  await field(left).fill('needle+text');
  await status(left, '1 / 2');
  assert.deepEqual(await activeRanges(page), ['Needle+text']);
  await field(left).press('Shift+Enter');
  await status(left, '2 / 2');
  assert.deepEqual(await activeRanges(page), ['needle+TEXT']);
  await article(left).evaluate(element => {
    const range = [...CSS.highlights.get('workspace-file-find-active')][0];
    const rect = range.getBoundingClientRect();
    const viewport = element.parentElement.getBoundingClientRect();
    if (rect.top < viewport.top || rect.bottom > viewport.bottom) throw new Error('The active match did not scroll into the preview');
    if (getSelection().toString()) throw new Error('Find must not replace the selection');
  });
  await button(bar(left), 'Next match').click();
  await status(left, '1 / 2');

  await button(right, 'Find in file').click();
  await field(right).fill('link');
  await status(right, '1 / 1');
  assert.deepEqual((await activeRanges(page)).sort(), ['Link', 'Needle+text']);
  await field(right).press('Escape');
  await bar(right).waitFor({ state: 'detached' });
  await button(right, 'Find in file').and(page.locator(':focus')).waitFor();
  assert.deepEqual(await activeRanges(page), ['Needle+text']);

  await field(left).fill('source-only');
  await status(left, 'No matches');
  assert.equal(await button(bar(left), 'Next match').isEnabled(), false);
  await button(left, 'Source').click();
  await status(left, '1 / 1');
  await left.locator('.monaco-editor .file-find-active').first().waitFor();
  await button(left, 'Preview').click();
  await status(left, 'No matches');

  await button(left, 'sample.ts').click();
  const editor = left.getByRole('textbox', { name: 'Code preview' });
  await shortcut(editor);
  await field(left).and(page.locator(':focus')).waitFor();
  await field(left).fill('match.one');
  await status(left, '1 / 2');
  await field(left).press('Enter');
  await status(left, '2 / 2');
  await left.locator('.monaco-editor .view-lines').getByText('// match.one', { exact: true }).waitFor();
  assert.equal(await left.getByRole('button', { name: 'Comment on selection' }).count(), 0);
  await writeFile(code, '// MATCH.ONE after disk edit\n');
  await status(left, '1 / 1');
  await left.locator('.monaco-editor .file-find-active').first().waitFor();
  await field(left).press('Escape');
  await bar(left).waitFor({ state: 'detached' });
  await left.locator('.monaco-editor .file-find-active').first().waitFor({ state: 'detached' });
  assert.deepEqual(await activeRanges(page), []);
  await assertHidden();
});
