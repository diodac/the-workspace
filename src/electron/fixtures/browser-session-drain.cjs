const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createConnection } = require('node:net');

// Real host/socket and WebContents, with two controlled dispatch queues at the
// Electron API boundary. This allows unrelated DOM readings while the submitted
// work is held, without depending on a renderer busy loop or arbitrary sleeps.
async function checkBrowserSessionDrain({ desktop, endpoint, firstUrl, secondUrl, until }) {
  const sockets = new Set();
  const old = randomUUID(), next = randomUUID();
  function exchange(sessionToken, request) {
    return new Promise((resolve, reject) => {
      const socket = createConnection(endpoint);
      sockets.add(socket);
      let response = '';
      socket.setEncoding('utf8');
      socket.setTimeout(8000, () => socket.destroy(new Error('Browser drain fixture timed out')));
      socket.once('connect', () => socket.write(`${JSON.stringify({ sessionToken, request })}\n`));
      socket.on('data', (chunk) => { response += chunk; });
      socket.once('error', reject);
      socket.once('end', () => {
        try { resolve(JSON.parse(response)); }
        catch (error) { reject(error); }
      });
      socket.once('close', () => { sockets.delete(socket); reject(new Error('Browser drain fixture socket closed')); });
    });
  }
  const field = () => desktop.evaluate(({ webContents }, url) => webContents.getAllWebContents()
    .find((contents) => contents.getURL() === url).executeJavaScript('document.querySelector("#name").value'), firstUrl);
  const state = () => desktop.evaluate(() => globalThis.drainState);
  const release = (...names) => desktop.evaluate((_electron, names) => names.forEach((name) => globalThis.releaseDrain?.[name]?.()), names);
  function pending(promise) { void promise.catch(() => {}); return promise; }
  try {
    const list = { action: 'list' };
    const neverStarted = randomUUID();
    assert.deepEqual(await exchange(neverStarted, { action: 'session-done' }), { text: 'OK' });
    const { cards } = JSON.parse((await exchange(old, list)).text);
    assert.match((await exchange(neverStarted, list)).error, /session ended/);
    assert.deepEqual(JSON.parse((await exchange(old, list)).text).cards, cards, 'a late request for an ended token does not replace the active one');
    const a = cards.find(({ url }) => url === firstUrl);
    const b = cards.find(({ url }) => url === secondUrl);
    assert.ok(a && b);
    const snap = (card) => ({ action: 'snapshot', cardId: card.cardId });
    const ref = JSON.parse((await exchange(old, snap(a))).text).controls.find(({ fillable }) => fillable).ref;
    await desktop.evaluate(({ webContents }, { firstUrl, secondUrl, endpoint, next }) => {
      const state = globalThis.drainState = { fill: false, wait: false, received: false, replied: false };
      const release = globalThis.releaseDrain = {};
      for (const [action, url] of [['fill', firstUrl], ['wait', secondUrl]]) {
        const guest = webContents.getAllWebContents().find((contents) => contents.getURL() === url);
        const execute = guest.executeJavaScriptInIsolatedWorld.bind(guest);
        guest.executeJavaScriptInIsolatedWorld = async (world, scripts, userGesture) => {
          if (scripts.some(({ code }) => code.includes(`{"action":"${action}",`))) {
            guest.executeJavaScriptInIsolatedWorld = execute;
            state[action] = true;
            const { promise, resolve } = Promise.withResolvers();
            release[action] = resolve;
            await promise;
          }
          return execute(world, scripts, userGesture);
        };
      }
      // Observe receipt/reply on the actual host socket, without inserting a
      // response, changing dispatch order or adding a production test API.
      const { Server } = process.getBuiltinModule('node:net');
      const emit = Server.prototype.emit;
      Server.prototype.emit = function (event, ...args) {
        const result = emit.call(this, event, ...args);
        if (event !== 'connection' || this.address() !== endpoint) return result;
        const [socket] = args;
        const end = socket.end;
        let input = '';
        socket.on('data', function receive(chunk) {
          input += chunk;
          const newline = input.indexOf('\n');
          if (newline < 0) return;
          socket.off('data', receive);
          const { sessionToken, request } = JSON.parse(input.slice(0, newline));
          if (sessionToken !== next || request.action !== 'list') return;
          state.received = true;
          socket.end = function (...args) { state.replied = true; return end.apply(this, args); };
          Server.prototype.emit = emit;
        });
        return result;
      };
    }, { firstUrl, secondUrl, endpoint, next });

    const filling = pending(exchange(old, { action: 'fill', cardId: a.cardId, ref, text: 'Already submitted' }));
    await until(async () => (await state()).fill, 'old fill reached the renderer queue');
    assert.equal(await field(), '', 'the queued fill has not run yet');
    assert.equal(JSON.parse((await exchange(old, snap(b))).text).url, secondUrl, 'a busy card does not block a different card in the same session');
    const waiting = pending(exchange(old, { action: 'wait', cardId: b.cardId, timeoutMs: 20_000, until: { kind: 'control-ready', label: 'Not on page' } }));
    await until(async () => (await state()).wait, 'old wait reached the renderer with its debugger attached');
    const debuggerAttached = () => desktop.evaluate(({ webContents }, url) => webContents.getAllWebContents()
      .find((contents) => contents.getURL() === url).debugger.isAttached(), secondUrl);
    assert.equal(await debuggerAttached(), true);
    assert.match((await exchange(old, snap(b))).error, /already in progress/);
    assert.deepEqual(await exchange(old, { action: 'session-done' }), { text: 'OK' });
    assert.match((await waiting).error, /session ended/, 'wait responds to cancellation even with its probe blocked');

    const listing = pending(exchange(next, list));
    await until(async () => (await state()).received, 'the new session submitted its list');
    assert.match((await exchange(old, list)).error, /session ended/);
    assert.equal((await state()).replied, false, 'new list cannot observe the page before old renderer work drains');
    assert.equal(await field(), '');
    await release('fill');
    assert.match((await filling).error, /session ended/);
    assert.equal(await field(), 'Already submitted', 'previously submitted Chromium work completes on the old side of the barrier');
    assert.equal((await state()).replied, false, 'the new session also waits for the cancelled wait probe');
    assert.equal(await debuggerAttached(), true);
    await release('wait');
    assert.deepEqual(JSON.parse((await listing).text).cards, cards);
    assert.equal(await debuggerAttached(), false);
    assert.equal(await field(), 'Already submitted');
    assert.equal(JSON.parse((await exchange(next, snap(b))).text).url, secondUrl, 'the new session can use the card without stale busy/debugger state');
  } finally {
    await release('fill', 'wait');
    for (const socket of sockets) socket.destroy();
  }
}

module.exports = { checkBrowserSessionDrain };
