const assert = require('node:assert/strict');
const { mkdir, mkdtemp, realpath, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const electron = require('electron');
const { _electron } = require('playwright');

const appDir = path.resolve(__dirname, '../..');
const taskId = 'form-fixture';
const taskTitle = 'Form fixture';
const quote = 'A line to review.';
const screenshots = process.env.WORKSPACE_TEST_FORM_SCREENSHOTS;
const button = (within, name) => within.getByRole('button', { name, exact: true });
const focused = locator => locator.and(locator.page().locator(':focus')).waitFor();

async function openFixture(t) {
  const scratch = await realpath(await mkdtemp(path.join(tmpdir(), 'workspace-forms-')));
  const root = path.join(scratch, 'workspace');
  let desktop;
  t.after(async () => {
    try { await desktop?.close(); }
    finally { await rm(scratch, { recursive: true, force: true }); }
  });
  const scripts = path.join(root, '.agents/skills/the-workspace/scripts');
  const task = { id: taskId, title: taskTitle, path: path.join(root, 'tasks', taskId), tags: [], archived: false, error: null };
  const markdown = `# ${taskTitle}\n\n${quote}\n`;
  await Promise.all([scripts, task.path, path.join(root, 'tools')].map(dir => mkdir(dir, { recursive: true })));
  await writeFile(path.join(task.path, `${taskId}.md`), markdown);
  await writeFile(path.join(root, 'tools/run-with-node.sh'), 'exec "$@"\n');
  await writeFile(path.join(scripts, 'task.mjs'), `
    const task = ${JSON.stringify(task)};
    if (process.argv[2] === 'list') console.log(JSON.stringify({ tasks: [task] }));
    else if (process.argv[2] === 'show' && process.argv[3] === task.id) {
      console.log(JSON.stringify({ ...task, markdown: ${JSON.stringify(markdown)} }));
    } else throw new Error('Unexpected fixture CLI arguments');
  `);
  const { ELECTRON_RENDERER_URL, ...env } = process.env;
  desktop = await _electron.launch({
    executablePath: electron,
    args: [appDir, `--user-data-dir=${path.join(scratch, 'profile')}`, '--workspace-hidden-test-window'],
    env: { ...env, WORKSPACE_HC_BIN: path.join(scratch, 'missing-hc') },
  });
  const page = await desktop.firstWindow();
  page.setDefaultTimeout(5000);
  await desktop.evaluate(async ({ BrowserWindow, dialog, Menu }, root) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
    const open = Menu.getApplicationMenu().getMenuItemById('open-workspace');
    const deadline = Date.now() + 5000;
    while (!open.enabled && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
    if (!open.enabled) throw new Error('Open Workspace menu did not become enabled');
    open.click({}, BrowserWindow.getAllWindows()[0], {});
  }, root);
  await page.evaluate(({ root, taskId }) => {
    const inbox = { id: crypto.randomUUID(), value: 'inbox' };
    const briefing = { id: crypto.randomUUID(), value: 'briefing' };
    const key = `workspace-task-layout:v1:${JSON.stringify([root, taskId, false])}`;
    localStorage.setItem(key, JSON.stringify({
      tree: { kind: 'zone', id: crypto.randomUUID(), modules: [inbox, briefing], activeId: inbox.id },
    }));
  }, { root, taskId });
  await page.getByRole('button', { name: /^Form fixture/ }).click();
  const inbox = page.getByRole('region', { name: 'Inbox', exact: true });
  const add = button(inbox, 'Add');
  const panel = page.getByRole('dialog', { name: 'Add case' });
  const title = panel.getByRole('textbox', { name: 'Title', exact: true });
  const associate = panel.getByRole('checkbox', { name: 'Link to this task' });
  const briefing = page.getByRole('tabpanel', { name: 'Briefing', exact: true });
  async function openComment() {
    await briefing.getByRole('article', { name: 'Briefing' }).getByText(quote, { exact: true }).evaluate(node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
      node.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    await button(briefing, 'Comment on selection').click();
    const comment = briefing.getByRole('textbox', { name: 'Review comment' });
    await focused(comment);
    return comment;
  }
  return { desktop, page, root, inbox, add, panel, title, associate, briefing, openComment };
}

test('Task Inbox forms preserve keyboard interaction and checked/unchecked submission', { timeout: 25_000 }, async t => {
  const { page, root, inbox, add, panel, title, associate } = await openFixture(t);
  const source = inbox.getByRole('combobox', { name: 'Source filter' });
  const scope = inbox.getByRole('combobox', { name: 'Task filter' });
  for (const select of [source, scope]) {
    assert.equal(await select.evaluate(el => el.tagName), 'SELECT');
    assert.equal(await select.getAttribute('data-slot'), 'native-select');
  }
  for (const [name, linked] of [['Linked case', true], ['Unlinked case', false]]) {
    await add.press('Space');
    await focused(title);
    assert.equal(await title.getAttribute('data-slot'), 'input');
    assert.equal(await associate.getAttribute('data-slot'), 'checkbox');
    assert.equal(await associate.isChecked(), true);
    if (!linked) {
      await associate.press('Space');
      assert.equal(await associate.isChecked(), false);
      await panel.getByText('Link to this task', { exact: true }).click();
      assert.equal(await associate.isChecked(), true);
      await associate.press('Space');
    }
    assert.equal(await panel.locator('form').evaluate(form => new FormData(form).get('associate')), linked ? 'on' : null);
    await title.fill(name);
    await title.press('Enter');
    await panel.waitFor({ state: 'hidden' });
    await focused(add);
    await inbox.getByRole('heading', { name, exact: true }).waitFor();
    const { items } = await page.evaluate(root => window.workspace.getInbox(root), root);
    const item = items.find(item => item.title === name);
    assert.equal(item.taskId, linked ? taskId : undefined);
    assert.equal(item.deadlineAt, undefined);
  }
  assert.equal(await scope.inputValue(), 'workspace');
  await scope.selectOption('task');
  await inbox.getByRole('heading', { name: 'Unlinked case' }).waitFor({ state: 'hidden' });
  await scope.selectOption('workspace');
  const linked = inbox.getByRole('listitem').filter({ has: page.getByRole('heading', { name: 'Linked case', exact: true }) });
  const unlinked = inbox.getByRole('listitem').filter({ has: page.getByRole('heading', { name: 'Unlinked case', exact: true }) });
  const move = button(unlinked, 'Move to end');
  assert.equal(await move.getAttribute('data-slot'), 'button');
  await move.press('Enter');
  await inbox.getByRole('listitem').last().getByRole('heading', { name: 'Unlinked case', exact: true }).waitFor();
  assert.equal(await inbox.getByRole('status').count(), 0);
  await button(linked, 'Done').press('Enter');
  await linked.waitFor({ state: 'hidden' });
  const undo = button(inbox, 'Undo');
  await undo.waitFor();
  assert.equal(await inbox.getByRole('status').count(), 0);
  await undo.press('Space');
  await linked.waitFor();
  await undo.waitFor({ state: 'detached' });
  assert.equal(await inbox.getByRole('status').count(), 0);
});

test('Review textarea keeps multiline input, Enter submit and Escape cancellation', { timeout: 25_000 }, async t => {
  const { page, briefing, openComment } = await openFixture(t);
  await page.getByRole('tab', { name: 'Briefing', exact: true }).click();
  let comment = await openComment();
  assert.equal(await comment.getAttribute('data-slot'), 'textarea');
  await comment.press('Enter');
  await focused(comment);
  await comment.fill('First line');
  await comment.press('Shift+Enter');
  await page.keyboard.insertText('Second line');
  assert.equal(await comment.inputValue(), 'First line\nSecond line');
  await comment.press('Enter');
  await comment.waitFor({ state: 'hidden' });
  const notes = briefing.getByRole('list', { name: 'Task review notes' });
  await notes.getByText('First line Second line', { exact: true }).waitFor();
  comment = await openComment();
  await comment.fill('Discard this');
  await comment.press('Escape');
  await comment.waitFor({ state: 'hidden' });
  assert.equal(await notes.getByRole('listitem').count(), 1);
});

test('Capture task Inbox fields and the review composer', { timeout: 30_000, skip: !screenshots }, async t => {
  const { desktop, page, add, panel, title, associate, openComment } = await openFixture(t);
  const window = await desktop.browserWindow(page);
  await mkdir(screenshots, { recursive: true });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const [width, height] of [[720, 600], [1100, 750]]) {
    await window.evaluate((view, dimensions) => view.setContentSize(...dimensions), [width, height]);
    await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      const capture = async (name, target) => {
        const box = await target.boundingBox();
        assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height,
          `${name} must fit within ${width}x${height}: ${JSON.stringify(box)}`);
        await page.screenshot({ path: path.join(screenshots, `${name}-${theme}-${width}x${height}.png`), animations: 'disabled', scale: 'css' });
      };
      await page.getByRole('tab', { name: 'Inbox', exact: true }).click();
      await add.press('Enter');
      await focused(title);
      await capture('task-add', panel);
      await associate.press('Space');
      await capture('task-add-unchecked', panel);
      await page.keyboard.press('Escape');
      await panel.waitFor({ state: 'hidden' });
      await page.getByRole('tab', { name: 'Briefing', exact: true }).click();
      const comment = await openComment();
      await comment.fill('Check the wording.\nKeep this on a separate line.');
      await capture('review-comment', comment);
      await comment.press('Escape');
    }
  }
});
