const assert = require('node:assert/strict');
const { shareWithOnlyPi } = require('./browser-share.cjs');
const { randomUUID } = require('node:crypto');

function diagnosticsSite() {
  let replyToOldRequest;
  const traffic = new Set();
  const secrets = ['diag-query-secret', 'diag-fragment-secret', 'diag-header-secret', 'diag-body-secret', 'diag-cookie-secret',
    'diag-log-secret', 'diag-path-secret', 'diag-exception-secret', 'diag-credential-secret'];
  const [query, fragment, header, body, cookie, log, path, exception, credential] = secrets;
  const href = `/diag-fail/${path}?${query}#${fragment}`;
  const miss = '/diag-resource-missing';
  function page(title, script, frames = '') {
    return `<!doctype html><title>${title}</title>${frames}<script>${script}</script>`;
  }
  const calls = `const request = (path, options) => void fetch(path, options).catch(() => {});
    window.noise = () => { console.error(${JSON.stringify(log)}, { password: ${JSON.stringify(credential)} }); request('/diag-private-fail'); };`;
  function route(req, res, port) {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    if (!pathname.startsWith('/diag-')) return false;
    traffic.add(pathname);
    const foreign = `http://localhost:${port}`;
    const responseHeaders = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' };
    if (pathname === '/diag-main') {
      res.writeHead(200, { ...responseHeaders, 'set-cookie': `fixture=${cookie}; HttpOnly; SameSite=Strict` }).end(page('Diagnostics fixture', `${calls}
        window.runDiagnostics = () => {
          console.error('${log}', { credential: '${credential}', location: '${href}' });
          setTimeout(() => { throw new Error('${exception}'); }, 10);
          request('${href}', { method: 'POST', headers: { 'x-fixture': '${header}' }, body: '${body}' });
          request('/diag-reset', { method: 'POST', body: '${body}' });
          document.body.append(Object.assign(new Image(), { src: '${miss}?${query}#${fragment}' }));
          window.foreignConsole();
          request('${foreign}/diag-foreign-fail');
          request('/diag-redirect');
          document.querySelectorAll('iframe').forEach(frame => frame.contentWindow.postMessage('start', '*'));
        };
        window.oldDiagnostics = () => { console.error('old ${log}'); request('/diag-old-pending'); };
        window.floodDiagnostics = () => { for (let i = 0; i < 48; i++) console.error('${log}', i); };
      `, `<script src="${foreign}/diag-foreign.js"></script><iframe src="/diag-frame"></iframe><iframe src="${foreign}/diag-frame"></iframe>`));
    } else if (pathname === '/diag-foreign.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' }).end(`window.foreignConsole = () => console.error('${log} foreign script');`);
    } else if (pathname === '/diag-private' || pathname === '/diag-next') {
      res.writeHead(200, responseHeaders).end(page(pathname === '/diag-private' ? 'Private diagnostics fixture' : 'Next diagnostics fixture', calls));
    } else if (pathname === '/diag-frame') {
      res.writeHead(200, responseHeaders).end(page('Diagnostics frame', `addEventListener('message', () => {
        console.error('${log} iframe'); void fetch('/diag-frame-fail');
      });`));
    } else if (pathname === '/diag-old-pending') {
      replyToOldRequest = () => res.writeHead(498, responseHeaders).end(body);
    } else if (pathname === '/diag-reset') {
      req.resume();
      req.once('end', () => req.socket.destroy());
    } else if (pathname === '/diag-redirect') {
      res.writeHead(302, { location: `${foreign}/diag-return`, 'access-control-allow-origin': '*' }).end();
    } else if (pathname === '/diag-return') {
      res.writeHead(302, { location: `http://127.0.0.1:${port}/diag-return-fail`, 'access-control-allow-origin': '*' }).end();
    } else {
      const status = ({ [new URL(href, 'http://127.0.0.1').pathname]: 503, [miss]: 404, '/diag-foreign-fail': 451,
        '/diag-frame-fail': 418, '/diag-private-fail': 422, '/diag-return-fail': 429 })[pathname] ?? 500;
      res.writeHead(status, { ...responseHeaders, 'x-fixture': header, 'access-control-allow-origin': '*' }).end(body);
    }
    return true;
  }
  return { route, traffic, secrets, finishOld: () => replyToOldRequest?.(), hasOld: () => Boolean(replyToOldRequest) };
}

async function checkBrowserDiagnostics({ desktop, page, right, origin, external, tool, site, until, changeConversation }) {
  const browser = right.getByRole('region', { name: 'Workspace Browser' });
  const address = browser.getByRole('combobox', { name: 'Browser address' });
  const share = browser.getByRole('button', { name: 'Share with Pi' });
  const stop = browser.getByRole('button', { name: 'Stop sharing' });
  const tab = (name) => right.getByRole('tab', { name, exact: true });
  const main = `${origin}/diag-main`;
  const privateUrl = `${origin}/diag-private`;
  const next = `${origin}/diag-next`;
  const abroad = `${external}/diagnostics`;
  const guest = (url, script) => desktop.evaluate(({ webContents }, { url, script }) => webContents.getAllWebContents()
    .find((contents) => contents.getURL() === url).executeJavaScript(script), { url, script });
  async function navigate(url, title) {
    await address.fill(url);
    await address.press('Enter');
    await tab(title).locator('svg.lucide-globe').waitFor();
  }
  async function addCard(url, title) {
    await right.getByRole('button', { name: 'Add module' }).click();
    await page.getByRole('dialog', { name: 'Add module' }).getByRole('button', { name: 'Open Browser', exact: true }).click();
    await navigate(url, title);
  }
  async function ok(args) {
    const result = await tool(args);
    assert.equal(result.isError, false, JSON.stringify(result.content));
    const text = result.content[0].text;
    if (args.action === 'diagnostics') {
      for (const secret of site.secrets) assert.ok(!text.includes(secret), 'Diagnostics never includes a raw sentinel');
      assert.doesNotMatch(text, /https?:|net::/);
    }
    return JSON.parse(text);
  }
  async function bad(args, error) {
    const result = await tool(args);
    assert.equal(result.isError, true, JSON.stringify(result.content));
    assert.match(result.content[0].text, error);
  }
  const list = () => ok({ action: 'list' }).then(({ cards }) => cards);
  const diag = cardId => ({ action: 'diagnostics', cardId });
  const empty = { limited: false, errors: [] };
  const state = () => desktop.evaluate(() => globalThis.diagnosticsFixture);
  async function onObservation(url, script, privateScript) {
    await desktop.evaluate(({ webContents }, { url, privateUrl, script, privateScript }) => {
      const find = url => webContents.getAllWebContents().find(contents => contents.getURL() === url);
      const contents = find(url);
      const send = contents.debugger.sendCommand;
      const state = globalThis.diagnosticsFixture = { started: false, commands: [] };
      contents.debugger.sendCommand = async function (method, ...args) {
        state.commands.push(method);
        const result = await send.call(this, method, ...args);
        if (method === 'Network.enable') setTimeout(() => {
          state.started = true;
          if (script) void contents.executeJavaScript(script).catch(() => {});
          if (privateScript) void find(privateUrl).executeJavaScript(privateScript).catch(() => {});
        }, 50).unref();
        return result;
      };
      contents.debugger.once('detach', () => { contents.debugger.sendCommand = send; });
    }, { url, privateUrl, script, privateScript });
  }
  const attached = (url) => desktop.evaluate(({ webContents }, url) => webContents.getAllWebContents()
    .find(contents => contents.getURL() === url).debugger.isAttached(), url);

  await navigate(main, 'Diagnostics fixture');
  await guest(main, 'window.oldDiagnostics();');
  await until(site.hasOld, 'a private request must already be in flight');
  assert.deepEqual(await list(), []);
  await bad(diag(randomUUID()), /not shared/);
  assert.equal(await attached(main), false);
  await shareWithOnlyPi(page, share);
  await stop.waitFor();
  const [a] = await list();
  await bad({ action: 'diagnostics' }, /explicit cardId/);
  await addCard(privateUrl, 'Private diagnostics fixture');
  assert.deepEqual(await list(), [a]);

  await onObservation(main, 'window.runDiagnostics();', 'window.noise();');
  const collecting = ok(diag(a.cardId));
  void collecting.catch(() => {});
  await until(async () => (await state()).started, 'diagnostics must start collecting');
  site.finishOld();
  const result = await collecting;
  assert.equal(result.limited, false);
  assert.deepEqual(result.errors.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))), [
    { source: 'page', type: 'console-error', count: 1 },
    { source: 'page', type: 'exception', count: 1 },
    { source: 'request', type: 'http', status: 503, count: 1 },
    { source: 'request', type: 'transport', count: 1 },
    { source: 'resource', type: 'http', status: 404, count: 1 },
  ]);
  for (const request of ['/diag-private-fail', '/diag-foreign-fail', '/diag-frame-fail', '/diag-return-fail']) {
    assert.ok(site.traffic.has(request), `${request} must exercise the corresponding exclusion`);
  }
  assert.deepEqual((await state()).commands, ['Page.enable', 'Page.getFrameTree', 'Runtime.enable', 'Network.enable', 'Page.getFrameTree']);
  assert.equal(await attached(main), false);
  assert.equal(await attached(privateUrl), false);
  assert.equal(await tab('Private diagnostics fixture').getAttribute('aria-selected'), 'true', 'reading A does not select A');

  await changeConversation();
  assert.deepEqual(await ok(diag(a.cardId)), empty, 'a new conversation sees no replay');
  await shareWithOnlyPi(page, share);
  await stop.waitFor();
  const b = (await list()).find(card => card.url === privateUrl);
  assert.ok(b && b.cardId !== a.cardId);
  assert.deepEqual(await ok(diag(b.cardId)), empty, 'sharing the previously private card does not expose its past errors');

  await onObservation(main, 'window.floodDiagnostics();');
  assert.deepEqual(await ok(diag(a.cardId)), { limited: true, errors: [{ source: 'page', type: 'console-error', count: 32 }] });
  assert.equal(await attached(main), false);
  // A different shared card remains independent of A's capture rate limit.
  assert.deepEqual(await ok(diag(b.cardId)), empty);

  await onObservation(main, 'window.runDiagnostics(); setTimeout(() => history.pushState({}, "", "#diag-fragment-secret"), 150);');
  await bad(diag(a.cardId), /shared page navigated|did not complete/);
  assert.equal(await attached(`${main}#diag-fragment-secret`), false);
  await tab('Diagnostics fixture').click();
  await navigate(next, 'Next diagnostics fixture');
  // Let the per-card minimum interval elapse after the aborted capture.
  assert.deepEqual(await ok(diag(b.cardId)), empty);
  assert.deepEqual(await ok(diag(a.cardId)), empty, 'a new document does not inherit errors');

  await onObservation(next, 'window.noise();');
  const cancelled = await tool(diag(a.cardId), cancel => cancel(), async () => (await state()).started);
  assert.equal(cancelled.isError, true, JSON.stringify(cancelled.content));
  assert.match(cancelled.content[0].text, /cancel|abort/i);
  await changeConversation();
  assert.deepEqual(await ok(diag(b.cardId)), empty);
  assert.equal(await attached(next), false, 'the old diagnostic attachment drains before the new conversation uses Browser');

  await onObservation(next, 'window.noise();');
  const revoked = bad(diag(a.cardId), /no longer has browser access/);
  void revoked.catch(() => {});
  await until(async () => (await state()).started, 'diagnostics must be active when sharing stops');
  await stop.click();
  await revoked;
  assert.equal(await attached(next), false);
  await bad(diag(a.cardId), /not shared/);
  await shareWithOnlyPi(page, share);
  await stop.waitFor();
  const fresh = (await list()).find(card => card.url === next);
  assert.ok(fresh && fresh.cardId !== a.cardId);
  assert.deepEqual(await ok(diag(b.cardId)), empty);
  assert.deepEqual(await ok(diag(fresh.cardId)), empty, 'a replacement grant does not inherit errors');

  await addCard(abroad, 'Local browser fixture');
  await shareWithOnlyPi(page, share);
  await stop.waitFor();
  const nonLocal = (await list()).find(card => card.url === abroad);
  assert.ok(nonLocal);
  await bad(diag(nonLocal.cardId), /only available on shared loopback/);
  assert.equal(await attached(abroad), false);
}

module.exports = { diagnosticsSite, checkBrowserDiagnostics };
