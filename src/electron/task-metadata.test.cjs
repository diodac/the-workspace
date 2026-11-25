const assert = require('node:assert/strict');
const { mkdir, mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { test } = require('node:test');
const electron = require('electron');
const { _electron } = require('playwright');

const appDir = path.resolve(__dirname, '../..');
const jiraLinks = [
  ['Task', 'jira', 'DEMO-1'],
  ['Epic', 'epic', 'DEMO-2'],
  ['Initiative', 'initiative', 'DEMO-3'],
];
const jiraUrl = (key) => `https://example.invalid/browse/${key}`;

async function createFixture(root) {
  const scripts = path.join(root, '.agents/skills/the-workspace/scripts');
  const taskPath = path.join(root, 'tasks/demo');
  const tagFile = path.join(taskPath, 'saved-tags.json');
  await Promise.all([scripts, taskPath, path.join(root, 'tools')].map(dir => mkdir(dir, { recursive: true })));
  await writeFile(path.join(taskPath, 'demo.md'), '# Metadata fixture');
  await writeFile(tagFile, JSON.stringify(['frontend', 'needs-review', 'status:In Progress']));
  await writeFile(path.join(root, 'tools/run-with-node.sh'), 'exec "$@"\n');
  const task = {
    id: 'demo', title: 'Metadata fixture', path: taskPath, archived: false, error: null,
    ...Object.fromEntries(jiraLinks.map(([, field, key]) => [field, jiraUrl(key)])),
  };
  await writeFile(path.join(scripts, 'task.mjs'), `
    import { readFileSync, writeFileSync } from 'node:fs';
    const tagFile = ${JSON.stringify(tagFile)};
    const task = ${JSON.stringify(task)};
    task.tags = JSON.parse(readFileSync(tagFile, 'utf8'));
    const [command, id, option, format] = process.argv.slice(2);
    if (command === 'list' && id === '--all' && option === '--json') console.log(JSON.stringify({ tasks: [task] }));
    else if (command === 'show' && id === task.id && option === '--json') {
      console.log(JSON.stringify({ ...task, markdown: '# Metadata fixture' }));
    } else if (command === 'tags' && id === task.id && format === '--json') {
      const [, action, tag] = /^--(add|remove)-tag=(.+)$/.exec(option);
      task.tags = action === 'add' ? [...task.tags, tag] : task.tags.filter(value => value !== tag);
      writeFileSync(tagFile, JSON.stringify(task.tags));
      console.log(JSON.stringify(task));
    } else throw new Error('Unexpected fixture CLI arguments');
  `);
  return tagFile;
}

async function clickMenuItem(desktop, id) {
  const deadline = Date.now() + 5000;
  do {
    const clicked = await desktop.evaluate(({ Menu, BrowserWindow }, id) => {
      const item = Menu.getApplicationMenu().getMenuItemById(id);
      if (!item?.enabled) return false;
      item.click({}, BrowserWindow.getAllWindows()[0], {});
      return true;
    }, id);
    if (clicked) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  } while (Date.now() < deadline);
  throw new Error(`Menu item ${id} was unavailable.`);
}

async function expectFocus(page, locator) {
  const element = await locator.elementHandle();
  try {
    await page.waitForFunction(node => node === document.activeElement, element);
  } finally {
    await element.dispose();
  }
}

async function expectPanelPosition(trigger, panel, width, height, align) {
  const anchor = await trigger.boundingBox();
  const surface = await panel.boundingBox();
  assert.ok(surface.x >= 12 && surface.x + surface.width <= width - 12);
  assert.ok(surface.y + surface.height <= height - 12);
  assert.ok(Math.abs(surface.y - anchor.y - anchor.height - 6) < 1, 'The panel is below its trigger');
  const rightAligned = anchor.x + anchor.width - surface.width;
  const expectedX = align === 'end' ? Math.min(rightAligned, width - 12 - surface.width) : Math.max(anchor.x, 12);
  assert.ok(Math.abs(surface.x - expectedX) < 1, `The panel is ${align}-aligned with collision padding`);
}

test('task metadata popovers preserve keyboard navigation, dismissal, and editing', { timeout: 45_000 }, async () => {
  const scratch = await mkdtemp(path.join(appDir, 'out/task-metadata-fixture-'));
  const root = path.join(scratch, 'workspace');
  const captures = process.env.WORKSPACE_TEST_TASK_METADATA_SCREENSHOTS;
  let desktop;
  try {
    const tagFile = await createFixture(root);
    const { ELECTRON_RENDERER_URL, ...env } = process.env;
    desktop = await _electron.launch({
      executablePath: electron,
      args: [appDir, `--user-data-dir=${path.join(scratch, 'profile')}`, '--workspace-hidden-test-window'],
      env: { ...env, WORKSPACE_HC_BIN: path.join(scratch, 'missing-hc') },
    });
    const page = await desktop.firstWindow();
    page.setDefaultTimeout(5000);
    const window = await desktop.browserWindow(page);
    assert.equal(await window.evaluate(view => view.isVisible()), false);
    await desktop.evaluate(({ dialog, shell }, root) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] });
      globalThis.openedFixtureLinks = [];
      shell.openExternal = async (href) => { globalThis.openedFixtureLinks.push(href); };
    }, root);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await clickMenuItem(desktop, 'open-workspace');
    const fixture = page.getByRole('button', { name: /^Metadata fixture/ });
    await fixture.click();
    const taskTab = page.getByRole('tab', { name: 'Metadata fixture', exact: true });
    const dashboard = page.getByRole('tab', { name: 'The Workspace', exact: true });
    const jiraTrigger = page.getByRole('button', { name: 'Jira links' });
    const jiraPanel = page.getByRole('dialog', { name: 'Jira links' });
    const navigation = jiraPanel.getByRole('navigation', { name: 'Jira links' });
    const links = jiraLinks.map(([kind, , key]) => navigation.getByRole('link', { name: `${kind}: ${key}` }));
    const toolbar = page.getByRole('group', { name: 'Task tags' });
    const tagsTrigger = toolbar.getByRole('button', { name: 'Edit tags' });
    const tagsPanel = page.getByRole('dialog', { name: 'Task tags' });
    const removeFrontend = tagsPanel.getByRole('button', { name: 'Remove tag frontend' });
    const newTag = tagsPanel.getByRole('textbox', { name: 'New tag' });
    const add = tagsPanel.getByRole('button', { name: 'Add', exact: true });
    if (captures) await mkdir(captures, { recursive: true });

    for (const [size, width, height] of [['narrow', 664, 480], ['wide', 1324, 700]]) {
      await window.evaluate((view, [width, height]) => view.setContentSize(width, height), [width, height]);
      await page.waitForFunction(([width, height]) => innerWidth === width && innerHeight === height, [width, height]);
      for (const theme of ['light', 'dark']) {
        await clickMenuItem(desktop, `theme-${theme}`);
        await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
        const shot = (panel) => captures && page.screenshot({
          path: path.join(captures, `${size}-${theme}-${panel}.png`), animations: 'disabled', scale: 'css',
        });

        await jiraTrigger.press('Enter');
        await jiraPanel.waitFor();
        assert.equal(await jiraTrigger.getAttribute('aria-expanded'), 'true');
        assert.equal(await jiraTrigger.getAttribute('aria-controls'), await jiraPanel.getAttribute('id'));
        await expectFocus(page, jiraPanel);
        await expectPanelPosition(jiraTrigger, jiraPanel, width, height, 'end');
        await shot('jira');
        await page.keyboard.press('Tab');
        await expectFocus(page, links[0]);
        await page.keyboard.press('Tab');
        await expectFocus(page, links[1]);
        await page.keyboard.press('Tab');
        await expectFocus(page, links[2]);
        assert.deepEqual(await navigation.getByRole('link').evaluateAll(nodes => nodes.map(node => node.href)), jiraLinks.map(([, , key]) => jiraUrl(key)));
        await page.keyboard.press('Enter');
        await jiraPanel.waitFor();
        await page.keyboard.press('Escape');
        await jiraPanel.waitFor({ state: 'detached' });
        await expectFocus(page, jiraTrigger);

        await tagsTrigger.press('Space');
        await tagsPanel.waitFor();
        assert.equal(await tagsTrigger.getAttribute('aria-expanded'), 'true');
        await expectFocus(page, removeFrontend);
        await expectPanelPosition(tagsTrigger, tagsPanel, width, height, 'start');
        assert.equal(await add.isDisabled(), true);
        await shot('tags');
        await tagsTrigger.click();
        await tagsPanel.waitFor({ state: 'detached' });
        assert.equal(await tagsTrigger.getAttribute('aria-expanded'), 'false');

        await jiraTrigger.click();
        await jiraPanel.waitFor();
        await tagsTrigger.click();
        await jiraPanel.waitFor({ state: 'detached' });
        await tagsPanel.waitFor();
        await dashboard.click();
        await tagsPanel.waitFor({ state: 'detached' });
        assert.equal(await dashboard.getAttribute('aria-selected'), 'true');
        await fixture.click();
        assert.equal(await taskTab.getAttribute('aria-selected'), 'true');
      }
    }
    assert.deepEqual(await desktop.evaluate(() => globalThis.openedFixtureLinks), Array(4).fill(jiraUrl('DEMO-3')));

    await tagsTrigger.press('Enter');
    await expectFocus(page, removeFrontend);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expectFocus(page, newTag);
    await page.keyboard.type('  verified  ');
    await page.keyboard.press('Enter');
    const verified = toolbar.locator('[data-task-tag="verified"]');
    const removeVerified = tagsPanel.getByRole('button', { name: 'Remove tag verified' });
    await verified.waitFor();
    assert.equal(await newTag.inputValue(), '');
    assert.ok(JSON.parse(await readFile(tagFile, 'utf8')).includes('verified'));
    await removeVerified.press('Enter');
    await verified.waitFor({ state: 'detached' });
    assert.deepEqual(JSON.parse(await readFile(tagFile, 'utf8')), ['frontend', 'needs-review', 'status:In Progress']);
    await page.keyboard.press('Escape');
    await tagsPanel.waitFor({ state: 'detached' });
    await expectFocus(page, tagsTrigger);
  } finally {
    await desktop?.close();
    await rm(scratch, { recursive: true, force: true });
  }
});
