const assert = require('node:assert/strict');
const { shareWithOnlyPi } = require('./browser-share.cjs');

async function checkBrowserCards({ page, right, terminal, desktop, origin, root, tool, changeConversation, visited }) {
  const browser = right.getByRole('region', { name: 'Workspace Browser' });
  const address = browser.getByRole('combobox', { name: 'Browser address' });
  const share = browser.getByRole('button', { name: 'Share with Pi' });
  const stop = browser.getByRole('button', { name: 'Stop sharing' });
  const picker = page.getByRole('dialog', { name: 'Choose Pi terminal' });
  const tab = (name) => right.getByRole('tab', { name, exact: true });
  const privateTitle = 'Private card sentinel';
  const secondTitle = 'Second shared card';
  const firstTitle = 'Local browser fixture';
  const firstUrl = `${origin}/slow-page`;
  const secondUrl = `${origin}/card-b`;
  const privateUrl = `${origin}/card-private`;
  const snapshot = (cardId) => ok({ action: 'snapshot', ...(cardId && { cardId }) }).then(JSON.parse);
  const list = () => ok({ action: 'list' }).then(JSON.parse).then(({ cards }) => cards);
  async function ok(args) {
    const reply = await tool(args);
    assert.equal(reply.isError, false, JSON.stringify(reply.content));
    return reply.content[0].text;
  }
  async function bad(args, error, whileRunning, isRunning) {
    const reply = await tool(args, whileRunning, isRunning);
    assert.equal(reply.isError, true, JSON.stringify(reply.content));
    assert.match(reply.content[0].text, error);
    return reply.content[0].text;
  }
  async function addCard(url, title) {
    await right.getByRole('button', { name: 'Add module' }).click();
    await page.getByRole('dialog', { name: 'Add module' }).getByRole('button', { name: 'Open Browser', exact: true }).click();
    await address.fill(url);
    await address.press('Enter');
    await tab(title).waitFor();
    await share.and(page.locator(':enabled')).waitFor();
  }
  async function waitProbes(url) {
    await desktop.evaluate(({ webContents }, url) => {
      const guest = webContents.getAllWebContents().find((contents) => contents.getURL() === url);
      const execute = guest.executeJavaScriptInIsolatedWorld.bind(guest);
      globalThis.browserFixtureProbes ??= 0;
      guest.executeJavaScriptInIsolatedWorld = async (...args) => {
        const result = await execute(...args);
        if (result?.value === false) globalThis.browserFixtureProbes++;
        return result;
      };
    }, url);
  }
  const never = (cardId) => ({ action: 'wait', cardId, timeoutMs: 10_000, until: { kind: 'text-present', text: 'WAIT must not match' } });

  assert.deepEqual(await list(), [], 'Listing grants does not expose the unshared initial card');
  assert.match(await share.getAttribute('title'), /without stopping access to other cards/);
  await share.click();
  await picker.waitFor();
  assert.equal(await picker.getByRole('button').count(), 1);
  assert.equal(await stop.count(), 0, 'Opening the picker does not grant access even with only one Pi');
  await page.keyboard.press('Escape');
  await picker.waitFor({ state: 'hidden' });
  assert.deepEqual(await list(), [], 'Cancelling the picker leaves the card private');
  await shareWithOnlyPi(page, share);
  await stop.waitFor();
  const [a] = await list();
  assert.deepEqual(a, { cardId: a.cardId, url: firstUrl, title: firstTitle });
  assert.equal((await snapshot()).url, firstUrl, 'A first sole grant is backward compatible');

  await addCard(secondUrl, secondTitle);
  assert.deepEqual(await list(), [a]);
  await shareWithOnlyPi(page, share);
  await stop.waitFor();
  await addCard(privateUrl, privateTitle);
  const shares = await list();
  const b = shares.find(({ url }) => url === secondUrl);
  assert.ok(b && b.cardId !== a.cardId);
  assert.deepEqual(shares, [a, { cardId: b.cardId, url: secondUrl, title: secondTitle }]);
  await bad({ action: 'snapshot' }, /Specify cardId/);
  await bad({ action: 'open', url: `${origin}/not-opened` }, /Specify cardId/);

  const aPage = await snapshot(a.cardId);
  const bPage = await snapshot(b.cardId);
  const aRef = aPage.controls.find(({ fillable }) => fillable).ref;
  const bRef = bPage.controls.find(({ fillable }) => fillable).ref;
  assert.equal(aPage.url, firstUrl);
  assert.equal(bPage.url, secondUrl);
  await bad({ action: 'fill', cardId: b.cardId, ref: aRef, text: 'Wrong card' }, /stale or unavailable/);
  const screenshot = await tool({ action: 'screenshot', cardId: a.cardId });
  assert.equal(screenshot.content[0].mimeType, 'image/jpeg', JSON.stringify(screenshot.content.map(({ text }) => text)));
  const { screenshotId } = JSON.parse(screenshot.content[1].text);
  await bad({ action: 'click-point', cardId: b.cardId, screenshotId, x: 0, y: 0 }, /screenshot is stale or unavailable/);
  await ok({ action: 'fill', cardId: b.cardId, ref: bRef, text: 'Only B' });
  const readField = (url) => desktop.evaluate(({ webContents }, url) => webContents.getAllWebContents()
    .find((contents) => contents.getURL() === url).executeJavaScript('document.querySelector("#name").value'), url);
  assert.equal(await readField(secondUrl), 'Only B');
  assert.equal(await readField(firstUrl), '');
  assert.equal(await readField(privateUrl), '');
  assert.equal(await tab(privateTitle).getAttribute('aria-selected'), 'true', 'All agent actions leave the private tab selected');
  assert.equal(await terminal.locator('[data-terminal-input]:visible').evaluate((input) => document.activeElement === input), true);

  await bad({ action: 'open', cardId: a.cardId, url: `http://localhost:${new URL(origin).port}/forbidden` }, /shared origin/);
  assert.ok(!visited.includes('/forbidden'));
  const beforeClick = await snapshot(b.cardId);
  assert.equal(beforeClick.url, secondUrl);
  await desktop.evaluate(({ webContents }, url) => {
    const guest = webContents.getAllWebContents().find((contents) => contents.getURL() === url);
    const send = guest.debugger.sendCommand.bind(guest.debugger);
    globalThis.browserMouseEvents = [];
    guest.debugger.sendCommand = async (method, parameters) => {
      const result = await send(method, parameters);
      if (method === 'Input.dispatchMouseEvent') {
        globalThis.browserMouseEvents.push(parameters.type);
        if (parameters.type === 'mousePressed') {
          const navigated = new Promise((resolve) => guest.once('did-navigate-in-page', resolve));
          await guest.executeJavaScript('history.pushState({}, "", "#during-click"); void 0;');
          await navigated;
        }
      }
      return result;
    };
  }, secondUrl);
  await bad({ action: 'click', cardId: b.cardId, ref: beforeClick.controls.find(({ label }) => label === 'Apply name').ref }, /shared page navigated/);
  assert.deepEqual(await desktop.evaluate(() => globalThis.browserMouseEvents), ['mousePressed'], 'A pending input sequence does not continue after navigation');
  await ok({ action: 'open', cardId: b.cardId, url: secondUrl });
  await waitProbes(secondUrl);
  await bad(never(b.cardId), /shared page navigated/, async () => {
    await desktop.evaluate(async ({ webContents }, url) => {
      const guest = webContents.getAllWebContents().find((contents) => contents.getURL() === url);
      await guest.executeJavaScript('history.pushState({}, "", "#next"); void 0;');
    }, secondUrl);
  });
  await bad(never(b.cardId), /no longer has browser access/, async () => {
    await tab(secondTitle).click();
    await stop.click();
    await share.waitFor();
  });
  assert.deepEqual(await list(), [a], 'Revoking B leaves A shared');
  await bad({ action: 'snapshot' }, /Specify cardId/);
  const revoked = await bad({ action: 'snapshot', cardId: b.cardId }, /not shared/);
  assert.equal(await bad({ action: 'open', cardId: b.cardId, url: `${origin}/not-opened` }, /not shared/), revoked);
  assert.ok(!visited.includes('/not-opened'));
  assert.equal((await snapshot(a.cardId)).url, firstUrl);

  await shareWithOnlyPi(page, share);
  await stop.waitFor();
  const redirected = (await list()).find(({ cardId }) => cardId !== a.cardId);
  assert.ok(redirected);
  await bad({ action: 'open', cardId: redirected.cardId, url: `${origin}/cross-origin` }, /redirects to another origin/);
  assert.ok(!visited.includes('/other'), 'Explicit Pi open never requests the redirected origin');
  assert.equal((await snapshot(redirected.cardId)).url, `${secondUrl}#next`);
  await stop.click();
  assert.deepEqual(await list(), [a]);
  await share.and(page.locator(':enabled')).waitFor();

  await terminal.getByRole('button', { name: 'Add module' }).click();
  await page.getByRole('dialog', { name: 'Add module' }).getByRole('button', { name: 'Open Pi terminal', exact: true }).click();
  const piTabs = terminal.getByRole('tab', { name: 'first', exact: true });
  assert.equal(await piTabs.count(), 2);
  await terminal.locator('.xterm-rows:visible').getByText('offline-test', { exact: false }).waitFor();
  assert.deepEqual(await list(), [], 'An independent Pi cannot list A or B by focusing its tab');
  assert.equal(await bad({ action: 'snapshot', cardId: a.cardId }, /not shared/), revoked, 'An ID granted to another Pi is indistinguishable from a revoked ID');
  await share.click();
  await picker.getByRole('button', { name: 'first', exact: true }).last().click();
  await stop.waitFor();
  const [moved] = await list();
  assert.equal(moved.url, `${secondUrl}#next`);
  assert.notEqual(moved.cardId, b.cardId, 'The explicit grant to another Pi has a fresh ID');
  await bad({ action: 'fill', cardId: moved.cardId, ref: bRef, text: 'Wrong Pi' }, /stale or unavailable/);
  const movedRef = (await snapshot(moved.cardId)).controls.find(({ fillable }) => fillable).ref;
  const movedScreenshot = await tool({ action: 'screenshot', cardId: moved.cardId });
  assert.equal(movedScreenshot.content[0].mimeType, 'image/jpeg');
  const oldScreenshotId = JSON.parse(movedScreenshot.content[1].text).screenshotId;
  await changeConversation();
  await bad({ action: 'click-point', cardId: moved.cardId, screenshotId: oldScreenshotId, x: 0, y: 0 }, /screenshot is stale or unavailable/);
  await bad({ action: 'fill', cardId: moved.cardId, ref: movedRef, text: 'Old conversation' }, /stale or unavailable/);
  assert.deepEqual(await list(), [moved], 'The grant belongs to the terminal, not its conversation');
  await piTabs.first().click();
  assert.deepEqual(await list(), [a], 'Sharing B with another Pi does not move A');
  assert.equal(await bad({ action: 'snapshot', cardId: moved.cardId }, /not shared/), revoked);
  await piTabs.last().click();
  await bad(never(moved.cardId), /no longer has browser access/, async () => {
    await right.getByRole('button', { name: `Close ${secondTitle}`, exact: true }).click();
  });
  assert.deepEqual(await list(), [], 'Closing B revokes that grant');
  await piTabs.first().click();
  assert.deepEqual(await list(), [a]);
  const history = () => page.evaluate(root => window.workspace.browserHistory(root), root);
  const beforePiNavigation = await history();
  assert.deepEqual(beforePiNavigation.map(visit => visit.origin), [origin]);
  const newUrl = `${origin}/card-a-next`;
  assert.equal(await ok({ action: 'open', cardId: a.cardId, url: newUrl }), `Opened ${newUrl}\nBrowser cardId: ${a.cardId}`);
  assert.deepEqual(await list(), [{ ...a, url: newUrl }]);
  assert.deepEqual(await history(), beforePiNavigation, 'Pi opening a page cannot update toolbar history');
  assert.deepEqual(await desktop.evaluate(() => globalThis.browserApprovals), []);
  await tab(firstTitle).click();
  await stop.waitFor();
  await page.evaluate(root => window.workspace.clearBrowserHistory(root), root);
  const piPath = '/card-a-held-by-pi';
  const userUrl = `${origin}/card-a-user-next`;
  await bad({ action: 'open', cardId: a.cardId, url: `${origin}${piPath}` }, /replaced or cancelled/, async () => {
    assert.deepEqual(await history(), [], 'An unfinished Pi navigation is not a visit');
    await address.fill(userUrl);
    await address.press('Enter');
  }, () => visited.includes(piPath));
  await page.waitForFunction(async root => (await window.workspace.browserHistory(root)).length === 1, root);
  assert.deepEqual((await history()).map(visit => visit.origin), [origin], 'Only the completed toolbar replacement is recorded');
  assert.deepEqual(await list(), [{ ...a, url: userUrl }], 'Same-origin toolbar takeover leaves the existing grant intact');
  return a.cardId;
}

module.exports = { checkBrowserCards };
