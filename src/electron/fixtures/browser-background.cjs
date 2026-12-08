const assert = require('node:assert/strict');
const { shareWithOnlyPi } = require('./browser-share.cjs');
const { readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');

// Drive a still-running offline Pi through Herdr, not through an xterm view.
async function checkBrowserBackground({ desktop, page, terminal, origin, external, scratch, root, hc, until, detach, mode }) {
  const dashboard = page.getByRole('tab', { name: 'The Workspace', exact: true });
  const screenName = mode === 'task' ? 'First task' : 'Browser fixture';
  const screen = page.getByRole('tablist', { name: 'Workspace screens' }).getByRole('tab', { name: new RegExp(`^${screenName}`) });
  const browser = page.getByRole('region', { name: 'Workspace Browser' });
  const share = browser.getByRole('button', { name: 'Share with Pi', exact: true });
  const stop = browser.getByRole('button', { name: 'Stop sharing', exact: true });
  await shareWithOnlyPi(page, share);
  await stop.waitFor();
  const running = async () => (await hc('ls', '--json')).terminals.filter(({ state }) => state === 'live');
  const [pi] = await running();
  assert.ok(pi);
  let serial = 0;
  async function tool(input, expectedError) {
    const id = `background-browser-${++serial}`;
    await hc('send', '--wait', '--timeout', '8', '--json', pi.address, JSON.stringify({ id, ...input }));
    const file = path.join(scratch, `${id}.json`);
    let reply;
    await until(async () => { reply = await readFile(file, 'utf8').then(JSON.parse, () => undefined); return reply; }, `Pi did not report ${input.action}`);
    if (expectedError) {
      assert.equal(reply.isError, true);
      assert.match(reply.content[0].text, expectedError);
    } else assert.equal(reply.isError, false, JSON.stringify(reply.content));
    return reply.content[0];
  }
  const list = async () => JSON.parse((await tool({ action: 'list' })).text).cards;
  const attachments = () => desktop.evaluate(() => [...backgroundFixtureAttachments]);
  const guest = url => desktop.evaluate(({ BrowserWindow }, url) => {
    const view = BrowserWindow.getAllWindows()[0].contentView.children.find(view => view.webContents?.getURL() === url);
    return view && { visible: view.getVisible(), id: view.webContents.id, bounds: view.getBounds() };
  }, url);
  async function rememberFocus() {
    await page.evaluate(() => { window.backgroundFixtureFocus = document.activeElement; });
  }
  async function unchanged() {
    assert.equal(await dashboard.getAttribute('aria-selected'), 'true');
    assert.equal(await page.evaluate(() => document.activeElement === window.backgroundFixtureFocus), true, 'Background operation must not move DOM focus');
  }
  async function interact(cardId, url, text) {
    const shot = await tool({ action: 'screenshot', cardId });
    assert.equal(shot.mimeType, 'image/jpeg');
    const snapshot = JSON.parse((await tool({ action: 'snapshot', cardId })).text);
    assert.equal(snapshot.url, url);
    assert.match(snapshot.text, /Native Browser Page/);
    const name = snapshot.controls.find(control => control.label === 'Name');
    const apply = snapshot.controls.find(control => control.label === 'Apply name');
    assert.ok(name?.ref && apply?.ref);
    await tool({ action: 'fill', cardId, ref: name.ref, text });
    await tool({ action: 'click', cardId, ref: apply.ref });
    assert.match(JSON.parse((await tool({ action: 'snapshot', cardId })).text).text, new RegExp(text));
    assert.equal((await guest(url)).visible, false);
    await unchanged();
  }

  await dashboard.click();
  await rememberFocus();
  const [original] = await list();
  assert.equal(original.url, `${origin}/slow-page`);
  assert.equal((await attachments()).length, 1, 'Hiding the screen does not detach its terminal view');
  await unchanged();
  await screen.click();
  await detach(terminal.getByRole('tab', { selected: true }));
  await until(async () => !(await attachments()).length, 'Herdr view should really detach');
  await dashboard.click();
  await rememberFocus();
  assert.deepEqual(await list(), [original]);
  await interact(original.cardId, original.url, 'Input from a detached Pi');

  if (mode === 'task') {
    await page.getByRole('button', { name: `Close tab: ${screenName}`, exact: true }).click();
    await screen.waitFor({ state: 'detached' });
  } else {
    await screen.click();
    await stop.click();
    await dashboard.click();
  }
  await rememberFocus();
  assert.deepEqual(await list(), [], 'Closing the Task screen or stopping sharing revokes its grant');
  const before = await desktop.evaluate(() => backgroundFixtureExternalRequests.length);
  await tool({ action: 'open', url: `${external}/must-not-load` }, /not approved/);
  assert.equal(await desktop.evaluate(() => backgroundFixtureExternalRequests.length), before, 'External denial precedes the request');
  assert.deepEqual(await list(), []);
  await unchanged();
  const url = `${origin}/background-${mode}`;
  assert.match((await tool({ action: 'open', url })).text, /Browser cardId:/);
  await screen.waitFor();
  const [opened] = await list();
  assert.equal(opened.url, url);
  assert.notEqual(opened.cardId, original.cardId);
  assert.equal((await guest(url)).visible, false);
  assert.ok((await guest(url)).bounds.width > 200, 'A never-presented guest has a usable viewport');
  assert.deepEqual(await attachments(), [], 'Mounting the Browser never reattaches or starts Pi');
  assert.equal((await running()).length, 1);
  await tool({ action: 'open', url: `${external}/second-origin` }, /only open URLs on the shared origin/);
  assert.deepEqual(await list(), [opened]);
  await interact(opened.cardId, url, 'Input on a new background card');

  const cardAt = address => browser.filter({ has: page.locator(`input[aria-label="Browser address"][value=${JSON.stringify(address)}]`) });
  await screen.click();
  await cardAt(url).getByRole('button', { name: 'Stop sharing', exact: true }).click();
  await dashboard.click();
  await rememberFocus();
  const approvedUrl = `${external}/allowed-in-background`;
  const opening = tool({ action: 'open', url: approvedUrl });
  void opening.catch(() => {});
  await until(() => desktop.evaluate(() => Boolean(globalThis.backgroundFixtureApproval)), 'The origin approval should be pending');
  const confirmation = await desktop.evaluate(({ BrowserWindow }) => ({
    owner: backgroundFixtureApproval.owner, window: BrowserWindow.getAllWindows()[0].id,
    message: backgroundFixtureApproval.message,
  }));
  assert.equal(confirmation.owner, confirmation.window);
  assert.equal(confirmation.message, `Allow Pi to use ${external}?`);
  assert.equal(await desktop.evaluate(() => backgroundFixtureExternalRequests.length), before, 'No requests while approval is pending');
  await unchanged();
  await desktop.evaluate(() => backgroundFixtureApproval.allow());
  assert.match((await opening).text, /Browser cardId:/);
  assert.ok((await desktop.evaluate(() => backgroundFixtureExternalRequests)).includes(approvedUrl));
  const [approved] = await list();
  assert.equal(approved.url, approvedUrl, 'The launch that requested approval receives the exact approved card');
  assert.match(JSON.parse((await tool({ action: 'snapshot', cardId: approved.cardId })).text).text, /Native Browser Page/);
  assert.equal((await guest(approvedUrl)).visible, false);
  assert.deepEqual(await attachments(), []);
  await unchanged();

  if (mode === 'task') {
    // Keep the renderer's task deliberately stale. Only the authoritative
    // backend refresh is allowed to revoke the grant in this exercise.
    await desktop.evaluate((_electron, url) => {
      if (!backgroundFixtureBrowserStates.get(url)?.shared) throw new Error('Expected the approved card to be shared');
      globalThis.backgroundFixtureHoldTaskChanges = true;
    }, approvedUrl);
    await writeFile(path.join(root, 'tasks/first/first.md'), '# Archive fixture');
    await until(() => desktop.evaluate((_electron, url) => backgroundFixtureBrowserStates.get(url)?.shared === undefined, approvedUrl),
      'The backend must revoke the archived task grant before the renderer unmounts it');
    assert.ok(await guest(approvedUrl), 'The Browser card stayed mounted for the test');
    assert.equal((await running())[0].address, pi.address, 'Herdr still reports the original Pi as live');
    await unchanged();
  }
  await hc('kill', pi.address, '--json');
  await screen.click();
  const loaded = cardAt(approvedUrl);
  // Check the specific previously shared card, not an adjacent unshared one.
  await loaded.getByRole('combobox', { name: 'Browser address' }).waitFor();
  await loaded.getByRole('button', { name: 'Share with Pi', exact: true }).waitFor();
  assert.equal(await loaded.getByRole('button', { name: 'Stop sharing', exact: true }).count(), 0);
}

module.exports = { checkBrowserBackground };
