const assert = require('node:assert/strict');
const { cp, mkdir, mkdtemp, realpath, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const electron = require('electron');
const { _electron } = require('playwright');

const appDir = path.resolve(__dirname, '../..');
const taskId = 'review-fixture';
const firstPi = '11111111-1111-4111-8111-111111111111';
const secondPi = '22222222-2222-4222-8222-222222222222';
const file = 'tasks/review-fixture/notes.md';
const screenshots = process.env.WORKSPACE_TEST_REVIEW_POPOVER_SCREENSHOTS;

async function clickMenuItem(desktop, id) {
  await desktop.evaluate(async ({ Menu, BrowserWindow }, id) => {
    const deadline = Date.now() + 5000;
    do {
      const item = Menu.getApplicationMenu().getMenuItemById(id);
      if (item?.enabled) {
        item.click({}, BrowserWindow.getAllWindows()[0], {});
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 25));
    } while (Date.now() < deadline);
    throw new Error(`Application menu item ${id} is not enabled`);
  }, id);
}

async function openFixture(t, { canvasFile, reviewerTitle = 'Reviewer Pi' } = {}) {
  const scratch = await realpath(await mkdtemp(path.join(tmpdir(), 'ws-review-popovers-')));
  const root = path.join(scratch, 'workspace');
  const scripts = path.join(root, '.agents/skills/the-workspace/scripts');
  let desktop;
  t.after(async () => {
    try { await desktop?.close(); }
    finally { await rm(scratch, { recursive: true, force: true }); }
  });
  await Promise.all([scripts, path.join(root, 'tools'), path.dirname(path.join(root, file))].map(dir => mkdir(dir, { recursive: true })));
  await writeFile(path.join(root, 'tools/run-with-node.sh'), 'exec "$@"\n');
  if (canvasFile) await cp(path.join(appDir, 'prototypes/canvas/example.canvas.json'), path.join(root, 'tasks', taskId, canvasFile));
  await writeFile(path.join(root, file), '# Fixture notes\n\nA paragraph to review.\n\nA link to [example](https://example.com).\n\n- Outer item\n  - Inner item\n');
  const task = { id: taskId, title: 'Review fixture', path: path.join(root, 'tasks', taskId), tags: [], archived: false, error: null };
  await writeFile(path.join(scripts, 'task.mjs'), `
    const task = ${JSON.stringify(task)};
    if (process.argv[2] === 'list') console.log(JSON.stringify({ tasks: [task] }));
    else if (process.argv[2] === 'show') console.log(JSON.stringify({ ...task, markdown: '# Fixture briefing' }));
    else throw new Error('Unexpected task command');
  `);
  desktop = await _electron.launch({
    executablePath: electron,
    args: [appDir, `--user-data-dir=${path.join(scratch, 'profile')}`, '--workspace-hidden-test-window'],
    env: { ...process.env, WORKSPACE_HC_BIN: path.join(scratch, 'missing-hc') },
  });
  const page = await desktop.firstWindow();
  page.setDefaultTimeout(5000);
  await desktop.evaluate(({ dialog, ipcMain }, root) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
    globalThis.reviewDrafts = [];
    for (const action of ['append', 'insert']) {
      const channel = `pi:${action}-draft`;
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (_, root, task, text, target) => { globalThis.reviewDrafts.push({ action, task, text, target }); });
    }
  }, root);
  await clickMenuItem(desktop, 'open-workspace');
  await clickMenuItem(desktop, 'show-performance');
  await page.evaluate(async ({ root, taskId, file, firstPi, secondPi, canvasFile, reviewerTitle }) => {
    const files = { id: crypto.randomUUID(), value: 'files' };
    const briefing = { id: crypto.randomUUID(), value: 'briefing' };
    const response = { id: crypto.randomUUID(), value: 'pi-response' };
    const canvas = canvasFile ? [{ id: crypto.randomUUID(), value: 'canvas', state: { file: canvasFile } }] : [];
    const zone = (active, ...others) => ({ kind: 'zone', id: crypto.randomUUID(), modules: [active, ...others], activeId: active.id });
    const key = `workspace-task-layout:v1:${JSON.stringify([root, taskId, false])}`;
    localStorage.setItem(key, JSON.stringify({
      tree: { kind: 'split', id: crypto.randomUUID(), direction: 'side-by-side', ratio: 0.5,
        first: zone(files, { id: firstPi, value: 'pi', title: 'Author Pi' }),
        second: zone(briefing, response, ...canvas, { id: secondPi, value: 'pi', title: reviewerTitle }),
      },
      filePreviews: { [files.id]: file },
    }));
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('workspace-previews', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('screens');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const preview = { kind: 'pi-response', href: 'workspace://fixture/answer', markdown: '# Saved answer\n\nA fixture Pi response.' };
    await new Promise((resolve, reject) => {
      const tx = db.transaction('screens', 'readwrite');
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
      tx.objectStore('screens').put({ recent: [{ kind: 'files', path: file }, preview], response: preview }, key);
    });
    db.close();
  }, { root, taskId, file, firstPi, secondPi, canvasFile, reviewerTitle });
  await page.getByRole('button', { name: /^Review fixture/ }).click();
  const files = page.getByRole('tabpanel', { name: 'Files', exact: true });
  await files.getByRole('heading', { name: 'Fixture notes' }).waitFor();
  return { desktop, page, files };
}

function button(scope, name) {
  return scope.getByRole('button', { name, exact: true });
}

function focused(locator) {
  return locator.and(locator.page().locator(':focus')).waitFor();
}

async function selectText(files, length) {
  await files.getByRole('article', { name: 'Markdown preview' }).getByText('A paragraph to review.', { exact: true }).evaluate((node, length) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    if (length !== undefined) range.setEnd(node.firstChild, length);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    node.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  }, length);
}

async function addNote(files) {
  await selectText(files);
  await button(files, 'Comment on selection').click();
  const comment = files.getByRole('textbox', { name: 'Review comment' });
  await comment.fill('Check the wording.');
  await comment.press('Enter');
  await files.getByText('Check the wording.', { exact: true }).waitFor();
}

async function assertPlacement(dialog, trigger) {
  assert.equal(await dialog.evaluate(node => !node.closest('[role="tabpanel"]')), true, 'Picker is portalled outside its source panel');
  assert.equal(await dialog.getAttribute('data-align'), 'end');
  const panel = await dialog.boundingBox();
  const anchor = await trigger.boundingBox();
  const { width, height } = await dialog.page().evaluate(() => ({ width: innerWidth, height: innerHeight }));
  assert.equal(await dialog.getAttribute('data-side'), 'bottom');
  assert.ok(Math.abs(panel.y - (anchor.y + anchor.height + 4)) < 1, 'Picker opens 4px below the trigger');
  assert.ok(panel.x >= 7.5 && panel.y >= 7.5 && panel.x + panel.width <= width - 7.5 && panel.y + panel.height <= height - 7.5,
    `Picker must fit inside ${width}x${height}: ${JSON.stringify(panel)}`);
}

test('Recent previews restores focus on dismissal and same-kind selection, but not on cross-kind navigation', { timeout: 25_000 }, async t => {
  const { page, files } = await openFixture(t);
  const trigger = button(files, 'Recent previews');
  const dialog = page.getByRole('dialog', { name: 'Recent previews' });
  const fileChoice = button(dialog, `File ${file}`);
  const piChoice = button(dialog, 'Pi response Saved answer');

  await trigger.press('Enter');
  await focused(fileChoice);
  await assertPlacement(dialog, trigger);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  await focused(trigger);

  await trigger.press('Enter');
  await focused(fileChoice);
  await page.keyboard.press('Enter');
  await dialog.waitFor({ state: 'detached' });
  await focused(trigger);

  await trigger.press('Enter');
  await focused(fileChoice);
  await page.keyboard.press('Tab');
  await focused(piChoice);
  await page.keyboard.press('Enter');
  await dialog.waitFor({ state: 'detached' });
  await page.getByRole('tabpanel', { name: 'Pi response', exact: true }).getByRole('heading', { name: 'Saved answer' }).waitFor();
  assert.equal(await trigger.isVisible(), true, 'The source remains visible in its own zone');
  // Radix defers close autofocus until after unmount.
  assert.equal(await trigger.evaluate(async node => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return node === document.activeElement;
  }), false);

  await trigger.press('Enter');
  await focused(piChoice);
  const outside = button(files, 'Hide file list');
  await outside.click();
  await dialog.waitFor({ state: 'detached' });
  await focused(button(files, 'Show file list'));
});

test('Markdown review highlights the hovered block and keeps it active through the comment composer', { timeout: 25_000 }, async t => {
  const { page, files } = await openFixture(t);
  const markdown = files.getByRole('article', { name: 'Markdown preview' });
  const heading = markdown.getByRole('heading', { name: 'Fixture notes' });
  const paragraph = markdown.getByText('A paragraph to review.', { exact: true });
  const link = markdown.getByRole('link', { name: 'example' });
  const inner = markdown.locator('li li');
  const outer = markdown.locator('li').filter({ hasText: 'Outer item' });
  const menu = files.getByRole('group', { name: 'Selection actions' });
  const comment = files.getByRole('textbox', { name: 'Review comment' });
  const active = markdown.locator('[data-review-active]');
  const outline = locator => locator.evaluate(node => {
    const { outlineStyle, outlineWidth } = getComputedStyle(node);
    return outlineStyle === 'none' ? '0px' : outlineWidth;
  });

  await inner.hover();
  assert.equal(await outline(inner), '1px');
  assert.equal(await outline(outer), '0px', 'Only the block that would be commented on is highlighted');
  await link.hover();
  assert.equal(await outline(markdown.getByText('A link to example.')), '0px', 'Links are not comment targets');

  await heading.hover();
  assert.equal(await outline(heading), '1px');
  await heading.click();
  await menu.waitFor();
  await heading.and(active).waitFor();
  assert.equal(await outline(heading), '2px');
  await inner.hover();
  assert.equal(await outline(heading), '2px');
  assert.equal(await outline(inner), '1px');
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  await active.waitFor({ state: 'detached' });
  assert.equal(await outline(heading), '0px');

  await paragraph.click();
  await button(menu, 'Comment on selection').click();
  await focused(comment);
  await paragraph.and(active).waitFor();
  await comment.fill('Check this block.');
  await comment.press('Enter');
  await active.waitFor({ state: 'detached' });
  await paragraph.and(markdown.locator('.review-mark')).waitFor();

  await selectText(files, 'A paragraph'.length);
  await button(menu, 'Comment on selection').click();
  await focused(comment);
  assert.equal(await active.count(), 0, 'An exact text selection does not activate the whole block');
  assert.equal(await files.locator('form blockquote').textContent(), 'A paragraph');
  await comment.press('Escape');
  await comment.waitFor({ state: 'detached' });
});

test('Review draft picker keeps keyboard and selection behavior and routes to the chosen recipient', { timeout: 25_000 }, async t => {
  const { desktop, page, files } = await openFixture(t);
  await addNote(files);
  const review = button(files, 'Add review to Pi draft');
  const dialog = page.getByRole('dialog', { name: 'Choose Pi draft' });
  const choices = dialog.getByRole('button');
  await review.press('Enter');
  await focused(choices.first());
  await assertPlacement(dialog, review);
  await page.keyboard.press('Tab');
  await focused(choices.last());
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  await focused(review);
  assert.deepEqual(await desktop.evaluate(() => globalThis.reviewDrafts), []);

  await review.press('Enter');
  await button(dialog, 'Reviewer Pi · 22222222').click();
  await dialog.waitFor({ state: 'detached' });
  await files.getByText('Review added to Reviewer Pi · 22222222. Nothing was sent.').waitFor();

  await selectText(files);
  const selection = button(files, 'Add selection to Pi draft');
  await selection.click();
  await focused(choices.first());
  await assertPlacement(dialog, selection);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  await focused(selection);
  await selection.press('Enter');
  await button(dialog, 'Reviewer Pi · 22222222').hover();
  await page.locator('[role="tab"][data-referenced="true"]').waitFor();
  await button(dialog, 'Reviewer Pi · 22222222').click();
  await dialog.waitFor({ state: 'detached' });
  await selection.waitFor({ state: 'detached' });
  await page.getByRole('tab', { name: 'Reviewer Pi', exact: true, selected: true }).waitFor();
  const drafts = await desktop.evaluate(() => globalThis.reviewDrafts);
  assert.deepEqual(drafts.map(({ action, task, target }) => ({ action, task, target })), ['insert', 'append'].map(action => ({
    action, task: taskId, target: { kind: 'terminal', key: secondPi },
  })));
  const note = '[Text note]\n' + JSON.stringify({ source: `${file}:3:1`, quote: 'A paragraph to review.' }, null, 2);
  assert.deepEqual(drafts.map(({ text }) => text), [`${note}\nCheck the wording.`, note]);
});

test('Canvas Ask Pi fits long labels and highlights the referenced tab without switching', { timeout: 25_000 }, async t => {
  const reviewerTitle = 'Review the rollout across all regions before removing the Kafka kill switches';
  const { desktop, page } = await openFixture(t, { canvasFile: 'rollout.canvas.json', reviewerTitle });
  const canvasTab = page.getByRole('tab', { name: 'rollout', exact: true });
  const authorTab = page.getByRole('tab', { name: 'Author Pi', exact: true });
  const reviewerTab = page.getByRole('tab', { name: reviewerTitle, exact: true });
  const referenced = page.locator('[role="tab"][data-referenced="true"]');
  await canvasTab.click();
  const panel = page.getByRole('tabpanel', { name: 'rollout', exact: true });
  await panel.getByTestId('rf__node-01a23c3b-348c-7996-9611-9fe7ab5b8b0a').click();
  const ask = button(panel, 'Ask Pi');
  const picker = page.getByRole('dialog', { name: 'Choose Pi chat', exact: true });
  const author = button(picker, 'Author Pi · 11111111');
  const reviewer = button(picker, `${reviewerTitle} · 22222222`);
  await ask.press('Enter');
  await focused(author);
  await authorTab.and(referenced).waitFor();

  const { width, textWidth, fits } = await reviewer.evaluate(option => {
    const range = document.createRange();
    range.selectNodeContents(option);
    const text = range.getBoundingClientRect();
    const dialog = option.closest('[role="dialog"]').getBoundingClientRect();
    return { width: dialog.width, textWidth: text.width, fits: text.right <= dialog.right && dialog.right <= innerWidth && dialog.left >= 0 };
  });
  assert.ok(textWidth > 256 && width > textWidth && fits, 'The menu grows to contain the long label within the window');

  await reviewer.hover();
  await reviewerTab.and(referenced).waitFor();
  assert.equal(await canvasTab.getAttribute('aria-selected'), 'true', 'Hover must not switch tabs');
  await picker.getByText('Choose Pi chat', { exact: true }).hover();
  await authorTab.and(referenced).waitFor();
  await page.keyboard.press('Tab');
  await focused(reviewer);
  await reviewerTab.and(referenced).waitFor();
  await page.keyboard.press('Escape');
  await picker.waitFor({ state: 'detached' });
  await referenced.waitFor({ state: 'detached' });
  await focused(ask);
  assert.deepEqual(await desktop.evaluate(() => globalThis.reviewDrafts), []);

  await ask.press('Enter');
  await reviewer.click();
  await picker.waitFor({ state: 'detached' });
  await reviewerTab.and(page.locator('[aria-selected="true"]')).waitFor();
  assert.deepEqual(await desktop.evaluate(() => globalThis.reviewDrafts.map(({ action, task, target }) => ({ action, task, target }))), [
    { action: 'append', task: taskId, target: { kind: 'terminal', key: secondPi } },
  ]);
});

test('Capture the review and preview popovers in both themes and sizes', { timeout: 30_000, skip: !screenshots }, async t => {
  const { desktop, page, files } = await openFixture(t);
  await addNote(files);
  await mkdir(screenshots, { recursive: true });
  const window = await desktop.browserWindow(page);
  const dialog = name => page.getByRole('dialog', { name, exact: true });
  const capture = async (trigger, picker, name) => {
    await trigger.click();
    await focused(picker.getByRole('button').first());
    await assertPlacement(picker, trigger);
    await page.screenshot({ path: path.join(screenshots, `${name}.png`), animations: 'disabled', scale: 'css' });
    await page.keyboard.press('Escape');
    await picker.waitFor({ state: 'detached' });
  };
  for (const [width, height] of [[720, 600], [1280, 750]]) {
    await window.evaluate((view, [width, height]) => view.setContentSize(width, height), [width, height]);
    await page.waitForFunction(([width, height]) => innerWidth === width && innerHeight === height, [width, height]);
    for (const theme of ['light', 'dark']) {
      await clickMenuItem(desktop, `theme-${theme}`);
      await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
      const suffix = `${theme}-${width}x${height}`;
      await capture(button(files, 'Recent previews'), dialog('Recent previews'), `previews-${suffix}`);
      await capture(button(files, 'Add review to Pi draft'), dialog('Choose Pi draft'), `review-${suffix}`);
      await selectText(files);
      await capture(button(files, 'Add selection to Pi draft'), dialog('Choose Pi draft'), `selection-${suffix}`);
      await page.keyboard.press('Escape');
    }
  }
});
