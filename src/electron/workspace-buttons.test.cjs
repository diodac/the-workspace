const assert = require('node:assert/strict');
const { mkdir, mkdtemp, readFile, realpath, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const electron = require('electron');
const { _electron } = require('playwright');

const screenshots = process.env.WORKSPACE_TEST_ACTION_SCREENSHOTS;
const markdown = `# Workspace action fixture

Copy the *original* Markdown. Visit [**Portal**](https://example.com/docs?q=1&mode=full) with \`inline code\`.

1. First item
2. Second item

| Service | Status |
| --- | --- |
| API | Ready |`;
const taskId = 'action-fixture';
const button = (within, name) => within.getByRole('button', { name, exact: true });
const region = (within, name) => within.getByRole('region', { name, exact: true });
const focus = (target) => target.and(target.page().locator(':focus')).waitFor();

async function openFixture(t, values = ['files', 'git', 'pi', 'pi-response', 'image-preview'], imageType = 'image/png') {
  const scratch = await realpath(await mkdtemp(path.join(tmpdir(), 'ws-actions-')));
  const root = path.join(scratch, 'workspace');
  const task = path.join(root, 'tasks', taskId);
  let desktop;
  t.after(async () => {
    try { await desktop?.close(); }
    finally { await rm(scratch, { recursive: true, force: true }); }
  });
  const scripts = path.join(root, '.agents/skills/the-workspace/scripts');
  await Promise.all([scripts, task, path.join(root, 'tools')].map(dir => mkdir(dir, { recursive: true })));
  await writeFile(path.join(task, 'notes.md'), '# File preview fixture\n\nThis file has a Markdown preview and a source view.');
  await writeFile(path.join(root, 'tools/run-with-node.sh'), 'exec "$@"\n');
  await writeFile(path.join(scripts, 'task.mjs'), `
    const task = ${JSON.stringify({ id: taskId, title: 'Action fixture', path: task, tags: [], archived: false, error: null })};
    if (process.argv[2] === 'list') console.log(JSON.stringify({ tasks: [task] }));
    else if (process.argv[2] === 'show') console.log(JSON.stringify({ ...task, markdown: '# Action fixture' }));
    else throw new Error('Unexpected task command');
  `);
  desktop = await _electron.launch({
    executablePath: electron,
    args: [path.resolve(__dirname, '../..'), `--user-data-dir=${path.join(scratch, 'profile')}`, '--workspace-hidden-test-window'],
    env: { ...process.env, WORKSPACE_HC_BIN: path.join(scratch, 'missing-hc') },
  });
  const page = await desktop.firstWindow();
  page.setDefaultTimeout(6000);
  const win = await desktop.browserWindow(page);
  const fixture = await desktop.evaluateHandle(async ({ BrowserWindow, dialog, ipcMain, Menu }, { root, taskId }) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
    const counters = { gitReads: 0, historyReads: 0, exports: 0, attachments: 0, sessionId: 'fixture-session' };
    const mock = (channel, reply) => { ipcMain.removeHandler(channel); ipcMain.handle(channel, reply); };
    let agents = [];
    mock('agent:activity', () => agents);
    counters.reportActivity = reports => {
      agents = reports.map(({ terminalKey, address, activity }) => ({ context: { kind: 'task', id: taskId },
        session: { kind: 'pi-session', terminalKey }, address, activity: { question: false, ...activity } }));
      BrowserWindow.getAllWindows()[0].webContents.send('agent:activity-changed');
    };
    mock('workspace:git-changes', async () => {
      if (++counters.gitReads === 2) await new Promise(resolve => { counters.finishGitRefresh = resolve; });
      return [{ id: 'fixture-repo', files: [{ path: 'notes.md', index: ' ', working: 'M' }] }];
    });
    mock('workspace:git-patch', () => '@@ -1 +1 @@\n-before\n+after\n');
    mock('terminal:attach', () => ({ attachment: `fixture-pi-${++counters.attachments}`, browserAvailable: false }));
    mock('terminal:read', () => new Promise(() => {}));
    for (const channel of ['terminal:resize', 'terminal:colors', 'terminal:detach']) mock(channel, () => {});
    mock('pi:view-state', () => ({ apps: [], sessionId: counters.sessionId, historySessionId: counters.sessionId }));
    mock('pi:read-history', (_event, { attachment, sessionId }) => {
      counters.historyReads++;
      counters.lastHistoryRead = { attachment, sessionId };
      return { sessionId, items: counters.historyItems ?? [{
        kind: 'message', id: 'fixture-turn', role: 'assistant', timestamp: '2030-01-02T11:00:00Z',
        text: `Fixture response (read ${counters.historyReads})`,
        images: counters.historyReads > 2 ? [{ mimeType: 'image/png',
          data: 'iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAIAAADbtmxLAAAAMElEQVR42u3OMQkAAAwDsPo33ZkouwIRkDTZ6EaEhISEhISEhISEhISEhISEhD5DB6UT93mdqcouAAAAAElFTkSuQmCC' }] : [],
      }] };
    });
    mock('pi:open-history', async () => {
      counters.exports++;
      await new Promise(resolve => { counters.finishExport = resolve; });
    });
    const open = Menu.getApplicationMenu().getMenuItemById('open-workspace');
    const deadline = Date.now() + 5000;
    while (!open.enabled && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
    if (!open.enabled) throw new Error('Open Workspace menu did not become enabled.');
    open.click({}, BrowserWindow.getAllWindows()[0], {});
    return counters;
  }, { root, taskId });
  const card = page.getByRole('button', { name: /^Action fixture/ });
  await card.waitFor();
  const modules = await page.evaluate(async ({ root, taskId, markdown, values, imageType }) => {
    const modules = values.map(value => ({ id: crypto.randomUUID(), value }));
    const key = `workspace-task-layout:v1:${JSON.stringify([root, taskId, false])}`;
    localStorage.setItem(key, JSON.stringify({ tree: { kind: 'zone', id: crypto.randomUUID(), modules, activeId: modules[0].id } }));
    const canvas = document.createElement('canvas');
    canvas.width = 300;
    canvas.height = 180;
    const context = canvas.getContext('2d');
    context.fillStyle = '#164e63';
    context.fillRect(0, 0, 300, 180);
    context.fillStyle = '#ecfeff';
    context.font = 'bold 24px sans-serif';
    context.fillText('Image fixture', 74, 98);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, imageType));
    const image = { kind: 'image-preview', id: 'fixture-image', openedAt: 0, width: canvas.width, height: canvas.height, blob };
    const response = { kind: 'pi-response', href: 'workspace://pi/response/fixture/turn', markdown };
    await new Promise((resolve, reject) => {
      const request = indexedDB.open('workspace-previews', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('screens');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction('screens', 'readwrite');
        tx.objectStore('screens').put({ image, response, recent: [response, image] }, key);
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
    });
    return modules;
  }, { root, taskId, markdown, values, imageType });
  await card.click();
  return { page, win, fixture, modules, root };
}

function openModule(page, name) {
  return page.getByRole('tab', { name, exact: true }).click();
}

async function expectAction(locator, variant, size, slot = 'button') {
  assert.deepEqual(await locator.evaluate(element => ({
    tag: element.tagName, type: element.type, slot: element.dataset.slot, variant: element.dataset.variant, size: element.dataset.size,
  })), { tag: 'BUTTON', type: 'button', slot, variant, size });
}

async function releaseRequest(fixture, counter, expected, releaseKey) {
  assert.equal(await fixture.evaluate(async (state, { counter, releaseKey }) => {
    const deadline = Date.now() + 3000;
    while (!state[releaseKey] && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    if (!state[releaseKey]) throw new Error(`No pending ${counter} request`);
    state[releaseKey]();
    return state[counter];
  }, { counter, releaseKey }), expected);
}

test('hovering Pi History highlights only its source tab in another zone', { timeout: 20_000 }, async t => {
  const { page } = await openFixture(t, ['pi', 'pi']);
  const piTabs = page.getByRole('tab', { name: taskId, exact: true });
  const source = piTabs.first();
  const other = piTabs.last();
  await button(source.locator('..'), 'Open full conversation history').click();
  const historyTab = page.getByRole('tab', { name: 'Pi History', exact: true });
  const history = region(page, 'Pi conversation history');
  await history.getByText('Fixture response (read 1)', { exact: true }).waitFor();
  await other.click();

  const hints = page.locator('[data-referenced]');
  await historyTab.hover();
  await source.and(hints).waitFor();
  assert.equal(await hints.count(), 1);
  assert.equal(await source.getAttribute('aria-selected'), 'false');
  assert.equal(await other.getAttribute('aria-selected'), 'true');
  assert.equal(await historyTab.getAttribute('aria-selected'), 'true');

  await button(history, 'Refresh history').hover();
  await hints.waitFor({ state: 'detached' });
});

test('Pi History opens at the newest message and follows updates only from the end', { timeout: 20_000 }, async t => {
  const { page, fixture, modules } = await openFixture(t, ['pi', 'pi']);
  const item = (id, text) => ({ kind: 'message', id, role: 'assistant', timestamp: '2030-01-02T11:00:00Z', text, images: [] });
  const items = [{ kind: 'compaction', id: 'summary', summary: 'Older context summary' },
    ...Array.from({ length: 40 }, (_, index) => item(`answer-${index}`, `Earlier answer ${index}`)),
    item('latest-answer', `Start of the latest answer\n\n${'Long answer paragraph.\n\n'.repeat(40)}End of the latest answer`)];
  const piTabs = page.getByRole('tab', { name: taskId, exact: true });
  const source = piTabs.first();
  const other = piTabs.last();
  const report = (tab, state, completionId) => ({ terminalKey: modules[tab].id, address: `t${tab}`, activity: { state, completionId } });
  await fixture.evaluate((state, items) => { state.historyItems = items; }, items);
  await button(source.locator('..'), 'Open full conversation history').click();
  const history = region(page, 'Pi conversation history');
  const inHistoryViewport = locator => locator.evaluate(el => {
    const bounds = el.getBoundingClientRect();
    const viewport = el.closest('.overflow-auto').getBoundingClientRect();
    return bounds.top >= viewport.top && bounds.bottom <= viewport.bottom;
  });
  assert.equal(await inHistoryViewport(history.getByText('Start of the latest answer', { exact: true })), true);
  assert.equal(await inHistoryViewport(history.getByText('End of the latest answer', { exact: true })), false);
  await history.getByText('Conversation context compacted', { exact: true }).click();
  const earlier = await history.getByText('Earlier answer 12', { exact: true }).elementHandle();
  const scrollTop = await earlier.evaluate(el => {
    const scroller = el.closest('.overflow-auto');
    scroller.scrollTop += el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 40;
    return scroller.scrollTop;
  });
  assert.ok(scrollTop > 0);

  await fixture.evaluate((state, { items, agents }) => {
    state.historyItems = items;
    state.reportActivity(agents);
  }, { items: [...items, item('new-answer', 'Fresh Pi answer')], agents: [report(0, 'working'), report(1, 'done', 'other-turn')] });
  await source.getByText('Agent working', { exact: true }).waitFor();
  await other.getByText('Turn complete', { exact: true }).waitFor();
  assert.equal(await fixture.evaluate(state => state.historyReads), 1);

  await fixture.evaluate((state, agents) => state.reportActivity(agents), [report(0, 'done', 'source-turn')]);
  await history.getByText('Fresh Pi answer', { exact: true }).waitFor({ state: 'attached' });
  assert.equal(await fixture.evaluate(state => state.historyReads), 2);
  assert.equal(await earlier.evaluate(el => el.closest('.overflow-auto')?.scrollTop), scrollTop);
  assert.ok(await earlier.evaluate(el => el.isConnected), 'Earlier Markdown remains mounted');
  assert.equal(await history.getByText('Older context summary', { exact: true }).isVisible(), true);

  await earlier.evaluate(el => {
    const scroller = el.closest('.overflow-auto');
    scroller.scrollTop = scroller.scrollHeight;
  });
  await fixture.evaluate((state, { newest, agents }) => {
    state.historyItems = [...state.historyItems, newest];
    state.reportActivity(agents);
  }, {
    newest: item('followed', `${'Next long answer paragraph.\n\n'.repeat(40)}End of the new answer`),
    agents: [report(0, 'done', 'next-source-turn')],
  });
  assert.equal(await inHistoryViewport(history.getByText('End of the new answer', { exact: true })), true);
  assert.equal(await fixture.evaluate(state => state.historyReads), 3);

  await earlier.evaluate(el => { el.closest('.overflow-auto').scrollTop = 0; });
  await fixture.evaluate((state, newest) => { state.historyItems = [...state.historyItems, newest]; }, item('reopened', 'Newest on reopen'));
  await button(source.locator('..'), 'Open full conversation history').click();
  assert.equal(await inHistoryViewport(history.getByText('Newest on reopen', { exact: true })), true);
});

test('a general screen restores its history tab but waits for the same Pi conversation', { timeout: 25_000 }, async t => {
  const { page, fixture, root } = await openFixture(t, ['pi']);
  await button(page, 'New general tab').click();
  const create = page.getByRole('dialog', { name: 'New general tab' });
  await create.getByLabel('Tab name').fill('History workspace');
  await button(create, 'Create tab').click();
  await button(page, 'Open full conversation history').click();
  const history = region(page, 'Pi conversation history');
  await history.getByText('Fixture response (read 1)', { exact: true }).waitFor();
  const original = await fixture.evaluate(state => state.lastHistoryRead);
  const saved = await page.evaluate(root => {
    const prefix = `workspace-general-layout:v1:${JSON.stringify([root]).slice(0, -1)},`;
    const key = Object.keys(localStorage).find(key => key.startsWith(prefix));
    return JSON.parse(localStorage.getItem(key));
  }, root);
  const savedModule = saved.tree.second.modules[0];
  assert.match(savedModule.value, /^pi-history:/);
  assert.deepEqual(savedModule.state, { sessionId: original.sessionId });
  assert.ok(!JSON.stringify(savedModule).includes(original.attachment));
  assert.match(await readFile(path.join(root, '.the-workspace/app/open-tabs.json'), 'utf8'), /History workspace/);

  await fixture.evaluate(state => { state.sessionId = 'another-conversation'; });
  await page.reload();
  await history.getByText('The source Pi is showing a different conversation.', { exact: true }).waitFor();
  assert.equal(await button(history, 'Refresh history').isDisabled(), true);
  assert.equal(await fixture.evaluate(state => state.historyReads), 1);

  await fixture.evaluate(state => { state.sessionId = 'fixture-session'; });
  await history.getByText('Fixture response (read 2)', { exact: true }).waitFor();
  const restored = await fixture.evaluate(state => state.lastHistoryRead);
  assert.equal(restored.sessionId, original.sessionId);
  assert.notEqual(restored.attachment, original.attachment);
});

test('Pi response copies the full response or selected text as rich HTML and plain text', { timeout: 20_000 }, async t => {
  const { page } = await openFixture(t, ['pi-response']);
  const article = page.getByRole('article', { name: 'Pi response', exact: true });
  await article.waitFor();
  await page.evaluate(() => {
    // Capture both clipboard paths without replacing the host clipboard.
    navigator.clipboard.write = async ([item]) => {
      window.copiedResponse = Object.fromEntries(await Promise.all(item.types.map(async type => [type, await (await item.getType(type)).text()])));
    };
    document.addEventListener('copy', event => {
      window.copiedSelection = Object.fromEntries([...event.clipboardData.types].map(type => [type, event.clipboardData.getData(type)]));
      event.preventDefault();
    });
  });
  const formatted = button(page, 'Copy formatted');
  await expectAction(formatted, 'compact-outline', 'status');
  await formatted.press('Enter');
  await page.getByText('Formatted response copied.', { exact: true }).waitFor();
  const full = await page.evaluate(() => window.copiedResponse);
  assert.match(full['text/plain'], /Visit Portal with inline code/);
  const html = full['text/html'];
  assert.match(html, /<h1>Workspace action fixture<\/h1>/);
  assert.match(html, /<em>original<\/em>/);
  assert.match(html, /<a href="https:\/\/example\.com\/docs\?q=1&amp;mode=full"><strong>Portal<\/strong><\/a>/);
  assert.match(html, /<code>inline code<\/code>/);
  assert.match(html, /<ol>\s*<li>First item<\/li>/);
  assert.match(html, /<table>[\s\S]*<th>Service\s*<\/th>[\s\S]*<td>Ready<\/td>[\s\S]*<\/table>/);
  assert.doesNotMatch(html, /<button|data-review|↕/);

  await article.evaluate(element => {
    element.focus();
    const text = element.querySelector('a strong').firstChild;
    window.getSelection().setBaseAndExtent(text, 1, text, 4);
  });
  await page.keyboard.press('ControlOrMeta+c');
  await page.waitForFunction(() => window.copiedSelection);
  assert.deepEqual(await page.evaluate(() => window.copiedSelection), {
    'text/plain': 'ort',
    'text/html': '<p><a href="https://example.com/docs?q=1&amp;mode=full"><strong>ort</strong></a></p>',
  });
});

for (const type of ['image/png', 'image/jpeg']) {
  test(`Image preview copies ${type} at full size as PNG`, { timeout: 20_000 }, async t => {
    const { page } = await openFixture(t, ['image-preview'], type);
    const image = region(page, 'Image preview');
    const preview = image.getByRole('img', { name: 'Terminal image' });
    await preview.waitFor();
    assert.equal(await preview.evaluate(async img => (await (await fetch(img.src)).blob()).type), type);
    await button(image, 'Zoom in').click();
    await image.getByText('1.25×', { exact: true }).waitFor();
    await page.evaluate(() => {
      navigator.clipboard.write = async ([item]) => {
        const blob = await item.getType('image/png');
        const bitmap = await createImageBitmap(blob);
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const context = canvas.getContext('2d');
        context.drawImage(bitmap, 0, 0);
        window.copiedImage = { types: item.types, type: blob.type, width: bitmap.width, height: bitmap.height,
          pixel: [...context.getImageData(4, 4, 1, 1).data] };
        bitmap.close();
      };
    });
    await button(image, 'Copy image').press('Enter');
    await image.getByText('Image copied.', { exact: true }).waitFor();
    const { pixel, ...copied } = await page.evaluate(() => window.copiedImage);
    assert.deepEqual(copied, { types: ['image/png'], type: 'image/png', width: 300, height: 180 });
    assert.ok(pixel.every((value, index) => Math.abs(value - [0x16, 0x4e, 0x63, 0xff][index]) <= 2), `Unexpected copied pixel: ${pixel}`);
  });
}

test('Workspace actions retain preview, keyboard and busy behavior', { timeout: 45_000 }, async t => {
  const { page, win, fixture } = await openFixture(t);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const zone = region(page, 'Zone');
  await button(zone, 'notes.md').press('Enter');
  await zone.getByRole('article', { name: 'Markdown preview' }).waitFor();
  await expectAction(button(zone, 'Hide file list'), 'compact-outline', 'icon-xs');
  await button(zone, 'Hide file list').press('Space');
  await zone.getByRole('group', { name: 'Directory entries' }).waitFor({ state: 'hidden' });
  const showList = button(zone, 'Show file list');
  await focus(showList);
  assert.equal(await showList.getAttribute('aria-expanded'), 'false');
  await showList.press('Enter');
  await zone.getByRole('group', { name: 'Directory entries' }).waitFor();
  await button(zone, 'Source').press('Enter');
  await zone.locator('.monaco-editor').waitFor();
  await focus(button(zone, 'Preview'));
  await button(zone, 'Preview').press('Space');
  await zone.getByRole('article', { name: 'Markdown preview' }).waitFor();

  await openModule(page, 'Git changes');
  const git = zone.getByRole('toolbar', { name: 'Git changes' });
  await git.getByRole('combobox', { name: 'Checkout' }).getByText('fixture-repo (1)', { exact: true }).waitFor({ state: 'attached' });
  const layout = git.getByRole('radiogroup', { name: 'Diff layout' });
  await layout.getByRole('radio', { name: 'Split', exact: true }).press('Enter');
  assert.equal(await layout.getByRole('radio', { checked: true }).getAttribute('aria-label'), 'Split');
  await layout.getByRole('radio', { name: 'Stacked', exact: true }).press('Space');
  assert.equal(await layout.getByRole('radio', { checked: true }).getAttribute('aria-label'), 'Stacked');
  await button(git, 'Text view').press('Enter');
  await button(zone, 'Unstaged M · notes.md').press('Enter');
  await zone.getByText('+after', { exact: false }).waitFor();
  const refresh = button(git, 'Refresh');
  await refresh.press('Enter');
  await refresh.and(page.locator(':disabled')).waitFor();
  await refresh.evaluate(element => element.click());
  await releaseRequest(fixture, 'gitReads', 2, 'finishGitRefresh');
  await git.getByRole('combobox', { name: 'Checkout' }).getByText('fixture-repo (1)', { exact: true }).waitFor({ state: 'attached' });
  await button(zone, 'Unstaged M · notes.md').click();
  await zone.getByText('+after', { exact: false }).waitFor();

  await openModule(page, 'Pi response');
  // Keep the host clipboard intact while checking exactly what the renderer would copy.
  await page.evaluate(() => Object.defineProperty(navigator.clipboard, 'writeText', {
    value: async text => { globalThis.copiedMarkdown = text; },
  }));
  const copy = button(zone, 'Copy Markdown');
  await expectAction(copy, 'compact-outline', 'status');
  await copy.press('Space');
  await zone.getByText('Markdown copied.', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => globalThis.copiedMarkdown), markdown);
  await focus(copy);
  assert.ok(await copy.evaluate(element => element.matches(':focus-visible')));

  await openModule(page, 'Image preview');
  const image = region(zone, 'Image preview');
  const stage = image.getByRole('group', { name: 'Pan and zoom image' });
  const zoomIn = button(image, 'Zoom in');
  const fit = button(image, 'Fit image');
  await image.getByRole('img', { name: 'Terminal image' }).waitFor();
  await expectAction(zoomIn, 'compact-ghost', 'icon-xs');
  assert.equal(await fit.isDisabled(), true);
  assert.equal(await button(image, 'Zoom out').isDisabled(), true);
  await stage.press('=');
  await image.getByText('1.25×', { exact: true }).waitFor();
  await focus(stage);
  await stage.press('0');
  await image.getByText('1×', { exact: true }).waitFor();
  await zoomIn.press('Enter');
  await image.getByText('1.25×', { exact: true }).waitFor();
  await focus(zoomIn);

  await openModule(page, taskId);
  await button(zone, 'Open full conversation history').click();
  const history = region(zone, 'Pi conversation history');
  await history.getByText('Fixture response (read 1)', { exact: true }).waitFor();
  await button(history, 'Refresh history').press('Enter');
  await history.getByText('Fixture response (read 2)', { exact: true }).waitFor();
  const exportHtml = button(history, 'Export HTML');
  await expectAction(exportHtml, 'compact-outline', 'status');
  await exportHtml.press('Enter');
  await exportHtml.and(page.locator(':disabled')).waitFor();
  await exportHtml.evaluate(element => element.click());
  await releaseRequest(fixture, 'exports', 1, 'finishExport');
  await exportHtml.and(page.locator(':enabled')).waitFor();

  const jira = button(page.getByRole('contentinfo', { name: 'Application status' }), 'Jira synchronization');
  const jiraPanel = page.getByRole('dialog', { name: 'Jira sync details' });
  await expectAction(jira, 'compact-ghost', 'status', 'popover-trigger');
  assert.equal(await jira.getAttribute('aria-haspopup'), 'dialog');
  assert.equal(await jira.locator('button').count(), 0);
  await jira.press('Enter');
  await jiraPanel.waitFor();
  const refreshJira = button(jiraPanel, 'Refresh now');
  await expectAction(refreshJira, 'compact-outline', 'status');
  assert.equal(await refreshJira.isDisabled(), true);
  await page.keyboard.press('Escape');
  await jiraPanel.waitFor({ state: 'hidden' });
  await focus(jira);

  if (screenshots) await captureActions(page, win, zone);
  await button(history, 'Refresh history').press('Enter');
  const attachment = button(history, 'Open attachment 1');
  await expectAction(attachment, 'compact-outline', 'status');
  await page.waitForFunction(img => img.naturalWidth === 48, await attachment.locator('img').elementHandle());
  await attachment.press('Enter');
  await page.waitForFunction(() => document.querySelector('[aria-label="Image preview"] img')?.naturalWidth === 48);
});

async function captureActions(page, win, zone) {
  await mkdir(screenshots, { recursive: true });
  for (const [width, height] of [[1100, 750], [664, 600]]) {
    await win.evaluate((view, dimensions) => view.setContentSize(...dimensions), [width, height]);
    await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      for (const [module, action, name] of [
        ['Files', 'Source', 'files'], ['Git changes', 'Tree view', 'git'], ['Pi response', 'Copy Markdown', 'markdown'],
        ['Image preview', 'Zoom in', 'image'], ['Pi History', 'Export HTML', 'history'],
      ]) {
        await openModule(page, module);
        const target = button(zone, action);
        await target.waitFor();
        const box = await target.boundingBox();
        assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height, `${action} fits at ${width}×${height}`);
        await page.mouse.move(10, height - 50);
        await page.screenshot({ path: path.join(screenshots, `${name}-${theme}-${width}x${height}.png`), animations: 'disabled', scale: 'css' });
      }
    }
  }
}
