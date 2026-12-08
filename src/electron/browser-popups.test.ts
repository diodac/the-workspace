import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { lstat, mkdtemp, rm } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { setImmediate as nextTurn, setTimeout as delay } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import type { BrowserWindow, BrowserWindowConstructorOptions, HandlerDetails, Rectangle, Session, WebContents, WebContentsView, WebContentsViewConstructorOptions } from 'electron';
import { browserPopupBarHeight, readBrowserToolAction, type BrowserOpenRequest, type BrowserPopupCommand, type BrowserScope, type BrowserState, type BrowserToolAction } from '../shared/browser';
import { createBrowserViews, readBrowserRequest } from './browser-views';
import { browserPopupPresentationMs } from './browser-popups';
import type { BrowserPiEndpoint } from './browser-bridge';

const sourceUrl = 'https://example.test/source';
const targetUrl = 'https://example.test/child';
const redirected = 'https://redirect.test/final?fixture=1';

class FakeContents extends EventEmitter {
  mainFrame = { url: 'about:blank', detached: false, isDestroyed: () => false, processId: 1, routingId: 1 };
  destroyed = false;
  delayClose = false;
  closeRequested = false;
  navigationHistory = { canGoBack: () => false, canGoForward: () => false };
  handler?: Parameters<WebContents['setWindowOpenHandler']>[0];
  constructor(readonly session: Session) { super(); }
  focused = true;
  backgroundThrottling = true;
  setBackgroundThrottling = (allowed: boolean) => { this.backgroundThrottling = allowed; };
  isFocused = () => this.focused;
  isDestroyed = () => this.destroyed;
  isLoadingMainFrame = () => false;
  isLoading = () => false;
  getURL = () => this.mainFrame.url;
  getTitle = () => 'Page title';
  async executeJavaScriptInIsolatedWorld(_world?: number, _scripts?: { code: string }[]) { return { value: this.getURL() } as { value: unknown }; }
  async capturePage(_rect?: Rectangle, _options?: { stayHidden: boolean }) {
    return { isEmpty: () => false, getSize: () => ({ width: 400, height: 300 }), resize: () => ({ toJPEG: () => Buffer.from(this.getURL()) }) };
  }
  debugger = {
    attach() {}, isAttached: () => true, detach() {},
    async sendCommand(_method: string, _params?: object) { return { nodeIds: [] }; },
  };
  close() { this.closeRequested = true; if (!this.delayClose) this.destroy(); }
  destroy() { this.destroyed = true; this.emit('destroyed'); }
  setWindowOpenHandler(handler: NonNullable<typeof this.handler>) { this.handler = handler; }
  click() { this.emit('before-mouse-event', {}, { type: 'mouseUp', button: 'left' }); }
  open(url = targetUrl, disposition = 'new-window') {
    return this.handler!({ url, disposition, features: 'frame=no,nodeIntegration=yes,zoomFactor=10', get postBody() {
      throw new Error('Host must not read or replay the POST body');
    } } as HandlerDetails);
  }
  start(url: string, isSameDocument = false) { this.emit('did-start-navigation', { url, isMainFrame: true, isSameDocument }); }
  commit(url: string, inPage = false) {
    this.mainFrame.url = url;
    if (inPage) this.emit('did-navigate-in-page', {}, url, true, this.mainFrame.processId, this.mainFrame.routingId);
    else this.emit('did-navigate', {}, url);
  }
  async loadURL(url: string) {
    this.start(url);
    this.emit('did-frame-navigate', {}, url, 200, 'OK', true, this.mainFrame.processId, this.mainFrame.routingId);
    this.commit(url);
    this.emit('did-frame-finish-load', {}, true, this.mainFrame.processId, this.mainFrame.routingId);
    this.emit('did-finish-load');
    this.emit('did-stop-loading');
  }
  blocked(event: 'will-frame-navigate' | 'will-redirect', url: string, isMainFrame = true) {
    let prevented = false;
    this.emit(event, { url, isMainFrame, preventDefault: () => { prevented = true; } });
    return prevented;
  }
}

class FakeView {
  contents: FakeContents;
  visible = false;
  bounds?: Rectangle;
  calls: (boolean | Rectangle)[] = [];
  constructor(readonly options: WebContentsViewConstructorOptions) {
    this.contents = options.webContents as unknown as FakeContents ?? new FakeContents(options.webPreferences!.session!);
  }
  get webContents() { return this.contents; }
  setVisible(value: boolean) { this.calls.push(value); this.visible = value; }
  setBounds(bounds: Rectangle) { this.calls.push(bounds); this.bounds = bounds; }
}

function fixture(t: TestContext) {
  const scope: BrowserScope = { root: '/workspace', taskId: 'task', id: randomUUID() };
  const clearProfile = t.mock.fn(async () => {});
  const regular = { clearData: clearProfile, cookies: { flushStore: async () => {} } } as unknown as Session;
  const history = { clear: t.mock.fn(async () => {}), record: t.mock.fn(async () => false) };
  const views = new Set<FakeView>();
  const states = new Map<string, BrowserState>();
  const windowState = { visible: true, minimized: false, focused: true, width: 800, height: 600, zoom: 1 };
  const owner = {
    isDestroyed: () => false, isVisible: () => windowState.visible,
    isMinimized: () => windowState.minimized, isFocused: () => windowState.focused,
    webContents: { getZoomFactor: () => windowState.zoom }, getContentSize: () => [windowState.width, windowState.height],
    contentView: { addChildView: (view: FakeView) => views.add(view), removeChildView: (view: FakeView) => views.delete(view) },
  } as unknown as BrowserWindow;
  const resolvePi = t.mock.fn((): BrowserPiEndpoint | undefined => undefined);
  const linkMenu: (() => void)[] = [];
  const linkRequests: BrowserOpenRequest[] = [];
  const approveOrigin = t.mock.fn(async (_owner: BrowserWindow, _origin: string, _signal: AbortSignal) => false);
  const browser = createBrowserViews({
    View: FakeView as unknown as typeof WebContentsView, profile: root => root === scope.root ? regular : {} as Session,
    nativePopups: true,
    openExternal: async () => assert.fail('Must not open an external window'), resolvePi, validatePi: async () => true,
    history: history as unknown as Parameters<typeof createBrowserViews>[0]['history'], historyChanged() {},
    watchPiEnd: () => () => {}, publish: (_owner, state) => states.set(state.id, state), publishFind() {},
    offerLink: (_owner, click) => linkMenu.push(click), requestOpen: (_owner, request) => linkRequests.push(request), approveOrigin,
  });
  t.after(() => { browser.resetViews(); browser.dispose(); for (const { contents } of views) if (contents.delayClose) contents.destroy(); });
  const place = { action: 'place', bounds: { x: 10, y: 120, width: 500, height: 400 } } as const;
  const latestView = () => [...views].at(-1)!;
  const status = (card: BrowserScope = scope) => states.get(card.id)?.popup;
  const popup = (command: BrowserPopupCommand, card: BrowserScope = scope) => browser.popupCommand(owner, card.root, card, command);
  let sequence = 0;
  const layout = (card: BrowserScope = scope, options: Partial<Extract<BrowserPopupCommand, { action: 'present' }>> = {}) => {
    const token = states.get(card.id)?.popupLayout?.token;
    assert.ok(token);
    const child = status(card);
    const chrome = child?.kind === 'open' && child.selected ? { ...place.bounds, height: browserPopupBarHeight } : null;
    const bounds = chrome ? { ...place.bounds, y: chrome.y + chrome.height, height: place.bounds.height - chrome.height } : place.bounds;
    return { action: 'present' as const, token, sequence: ++sequence, bounds, chrome,
      viewport: { width: Math.round(windowState.width / windowState.zoom), height: Math.round(windowState.height / windowState.zoom) }, ...options };
  };
  const present = (card: BrowserScope = scope) => popup(layout(card), card);
  const mount = async (card: BrowserScope = scope, compatible = true) => {
    await browser.command(owner, card, compatible ? { action: 'mount', popupPresentation: true } : { action: 'mount' });
    await browser.command(owner, card, place);
    return latestView();
  };
  const navigate = (url = sourceUrl, card: BrowserScope = scope) => browser.command(owner, card, { action: 'navigate', url });
  async function click(source: FakeContents) {
    assert.equal(await present(), true);
    source.click();
  }
  function attach(source: FakeContents, reply = source.open(), session = source.session) {
    assert.equal(reply.action, 'allow');
    assert.equal(reply.outlivesOpener, false);
    assert.ok(reply.createWindow);
    const guest = new FakeContents(session);
    const options = { webContents: guest, show: true, frame: false, alwaysOnTop: true } as unknown as BrowserWindowConstructorOptions;
    assert.equal(reply.createWindow(options), guest);
    return guest;
  }
  async function connectPi() {
    const directory = await mkdtemp('/tmp/ws-popup-pi-mock-');
    t.after(() => rm(directory, { recursive: true, force: true }));
    const path = join(directory, 'browser.sock');
    const attachment = randomUUID();
    resolvePi.mock.mockImplementation(() => ({ path, coreId: 'test', address: 't1' }));
    assert.equal(browser.attachPi(owner, scope, attachment), true);
    const isListening = () => lstat(path).then(file => file.isSocket(), () => false);
    for (let i = 0; i < 100 && !await isListening(); i++) await delay(5);
    assert.equal(await isListening(), true, 'Browser test socket did not start');
    const sessionToken = randomUUID();
    async function action(request: BrowserToolAction | { action: 'context-list' }): Promise<{ text?: string; image?: string; error?: string }> {
      const socket = createConnection(path, () => socket.write(`${JSON.stringify({ sessionToken, request })}\n`));
      socket.setTimeout(3000, () => socket.destroy(new Error('Browser test request timed out')));
      socket.setEncoding('utf8');
      let reply = '';
      for await (const chunk of socket) reply += chunk;
      return JSON.parse(reply);
    }
    const list = async (): Promise<{ cards: { cardId: string; url: string; title: string }[] }> => JSON.parse((await action({ action: 'list' })).text!);
    const share = (card: BrowserScope = scope, token = states.get(card.id)?.sharePage ?? randomUUID()) =>
      browser.command(owner, card, { action: 'share', attachment, token });
    const stop = (card: BrowserScope = scope) => browser.command(owner, card, { action: 'stop' });
    return { attachment, action, list, share, stop };
  }
  return { scope, owner, browser, windowState, views, states, status, history, regular, clearProfile, approveOrigin, place, popup, layout, present, mount, navigate, click, attach, latestView, linkMenu, linkRequests, connectPi };
}

const denied = { action: 'deny' };
const unavailable = /popup is no longer available/;

test('a presented native popup can offer a detached unshared link, but its stale menu cannot open one', async t => {
  const f = fixture(t);
  const { contents: source } = await f.mount();
  await f.navigate();
  await f.click(source);
  const child = f.attach(source);
  child.commit(targetUrl);
  child.emit('context-menu', {}, { linkURL: redirected });
  assert.equal(f.linkMenu.length, 0, 'unpresented child');
  assert.equal(await f.present(), true);
  child.emit('context-menu', {}, { linkURL: redirected });
  assert.equal(f.linkMenu.length, 1);
  child.start(redirected);
  f.linkMenu[0]();
  assert.equal(f.linkRequests.length, 0);
  child.commit(redirected);
  assert.equal(await f.present(), true);
  child.emit('context-menu', {}, { linkURL: targetUrl });
  f.linkMenu[1]();
  f.linkMenu[1]();
  assert.equal(f.linkRequests.length, 1);
  const [request] = f.linkRequests;
  assert.ok('link' in request);
  assert.deepEqual(request.link, { url: targetUrl, sourceId: f.scope.id });
  const detached = await f.mount({ ...f.scope, id: request.id });
  assert.equal(child.session, source.session);
  assert.equal(detached.contents.session, child.session, 'Detached GET uses the workspace profile, not the opener');
  await f.browser.command(f.owner, request, { action: 'follow-link', url: request.link.url, attachments: [] });
  assert.equal(detached.contents.getURL(), targetUrl);
  assert.equal(f.states.get(request.id)?.sharedAttachment, undefined);
});

test('cards use the workspace session and record typed visits, including former manual cards', async t => {
  const f = fixture(t);
  const open = await f.mount();
  assert.equal(open.contents.session, f.regular);
  const legacy = { ...f.scope, id: '41d63bda-66b1-8c76-b97d-ddafeeec35f5' };
  const restored = await f.mount(legacy, false);
  assert.equal(restored.contents.session, f.regular);
  await f.browser.command(f.owner, legacy, { action: 'restore', url: targetUrl });
  assert.equal(restored.contents.getURL(), 'about:blank', 'A stale restore for a former manual ID is rejected');
  await f.navigate(sourceUrl, legacy);
  assert.equal(restored.visible, true);
  restored.contents.click();
  assert.deepEqual(restored.contents.open(), denied, 'Old preload cannot acknowledge popup layout');
  assert.equal(f.states.get(legacy.id)?.popupLayout, undefined);
  const pi = await f.connectPi();
  await pi.share(legacy);
  assert.equal((await pi.list()).cards[0].url, sourceUrl);
  await pi.stop(legacy);
  assert.deepEqual(f.history.record.mock.calls[0].arguments, [legacy.root, new URL(sourceUrl).origin]);

  const presentation = f.layout();
  await assert.rejects(f.popup(presentation, { ...f.scope, taskId: 'another-task' }), unavailable);
  await assert.rejects(f.browser.popupCommand({} as BrowserWindow, f.scope.root, f.scope, presentation), unavailable);
  const alternate = { ...f.scope, root: '/another-workspace', id: randomUUID() };
  assert.notEqual((await f.mount(alternate)).contents.session, f.regular);
  const token = randomUUID();
  for (const action of ['prepare', 'arm', 'disarm', 'present', 'close']) {
    assert.throws(() => readBrowserToolAction({ action, token }), /Invalid Workspace Browser action/);
    assert.throws(() => readBrowserRequest(f.scope.root, f.scope, { action, token }), /Invalid browser command/);
  }
  for (const action of ['prepare', 'arm', 'disarm']) {
    await assert.rejects(f.browser.popupCommand(f.owner, alternate.root, alternate, { action, token }), unavailable);
  }
});

test('normal card sharing, background grants and native popups remain card-scoped', async t => {
  const f = fixture(t);
  const { contents } = await f.mount();
  await f.navigate();
  const pi = await f.connectPi();
  assert.deepEqual(await pi.list(), { cards: [] }, 'Manual opening does not share');
  const neighbor = { ...f.scope, id: randomUUID() };
  const neighborUrl = `${sourceUrl}/neighbor`;
  await f.mount(neighbor);
  await f.navigate(neighborUrl, neighbor);
  await f.present(neighbor);
  await pi.share(neighbor); // Same origin, separate card.
  const [other] = (await pi.list()).cards;
  assert.equal(other.url, neighborUrl);

  await f.present();
  await pi.share();
  const [card] = (await pi.list()).cards.filter(card => card.url === sourceUrl);
  assert.ok(card);
  const child = f.attach(contents);
  child.commit(targetUrl);
  assert.equal(await f.present(), true);
  assert.equal(f.states.get(f.scope.id)?.url, sourceUrl);
  assert.equal(f.states.get(f.scope.id)?.externalPage, undefined);
  child.start(redirected);
  child.commit(redirected);
  assert.equal(await f.present(), true);
  const cards = (await pi.list()).cards;
  assert.deepEqual(cards.find(item => item.cardId === card.cardId), card, 'Popup keeps the exact source grant');
  assert.equal(cards.length, 2);
  assert.deepEqual(JSON.parse((await pi.action({ action: 'context-list' })).text!).cards,
    cards.map(({ cardId, url }) => ({ cardId, origin: new URL(url).origin })));
  assert.match((await pi.action({ action: 'open', cardId: card.cardId, url: redirected })).error!, /only open URLs on the shared origin/);

  const childScript = t.mock.method(child, 'executeJavaScriptInIsolatedWorld');
  const childCapture = t.mock.method(child, 'capturePage');
  const childInput = t.mock.method(child.debugger, 'sendCommand');
  const sourceInput = t.mock.method(contents.debugger, 'sendCommand');
  const capture = t.mock.method(contents, 'capturePage');
  const ref = t.mock.method(contents, 'executeJavaScriptInIsolatedWorld', async (_world?: number, scripts?: { code: string }[]) => {
    const code = scripts?.[0]?.code ?? '';
    if (code.includes('"action":"snapshot"')) return { value: { text: 'Source-only text', ref: `${/"token":"([^\"]+)"/.exec(code)![1]}:1` } };
    if (code.includes('"action":"viewport"')) return { value: { url: sourceUrl, width: 400, height: 300 } };
    return { value: { x: 15, y: 25 } };
  });
  const snapshot = JSON.parse((await pi.action({ action: 'snapshot', cardId: card.cardId })).text!);
  assert.equal(snapshot.url, sourceUrl);
  assert.equal(snapshot.text, 'Source-only text');
  const screenshot = await pi.action({ action: 'screenshot', cardId: card.cardId });
  assert.equal(Buffer.from(screenshot.image!, 'base64').toString(), sourceUrl);
  assert.deepEqual(capture.mock.calls[0].arguments, [undefined, { stayHidden: true }]);
  assert.match((await pi.action({ action: 'click', cardId: card.cardId, ref: snapshot.ref })).text!, /Clicked/);
  assert.equal(sourceInput.mock.calls.filter(({ arguments: [method] }) => method === 'Input.dispatchMouseEvent').length, 2);
  assert.equal(ref.mock.callCount(), 4);
  assert.equal(childScript.mock.callCount() + childCapture.mock.callCount() + childInput.mock.callCount(), 0, 'No DOM, screenshot, or pointer call targets the child');
  assert.equal(f.latestView().visible, true);
  assert.equal([...f.views].find(view => view.contents === contents)?.visible, false);

  const state = f.status();
  assert.ok(state?.kind === 'open');
  await pi.stop();
  assert.equal(contents.backgroundThrottling, false, 'Revoking Pi access does not throttle an active opener');
  assert.deepEqual(f.status(), state, 'Explicit Stop sharing leaves the popup in place');
  assert.equal(f.latestView().visible, true);
  assert.deepEqual(await pi.list(), { cards: [other] });
  await assert.rejects(pi.share(), /no longer available for sharing/);
  child.delayClose = true;
  await f.popup({ action: 'close', token: state.token });
  assert.equal(contents.backgroundThrottling, true, 'An unshared opener returns to normal after closing its popup');
  await assert.rejects(pi.share(), /no longer available for sharing/);
  assert.equal(await f.present(), true);
  assert.deepEqual(await pi.list(), { cards: [other] }, 'Returning source is never implicitly shared');
  await pi.share();
  child.destroy();
  await nextTurn();
  const [next] = (await pi.list()).cards.filter(card => card.url === sourceUrl);
  assert.notEqual(next.cardId, card.cardId);
  await f.navigate(redirected);
  assert.deepEqual(await pi.list(), { cards: [other] }, 'User cross-origin navigation revokes only the source grant');
});

test('popup teardown cannot authorize a hidden source, regardless of ACK and destruction order', async t => {
  const f = fixture(t);
  const source = await f.mount();
  await f.navigate();
  const pi = await f.connectPi();
  for (const hideBeforeDestruction of [true, false]) {
    await f.click(source.contents);
    const stale = f.states.get(f.scope.id)?.sharePage;
    assert.ok(stale);
    const child = f.attach(source.contents);
    child.delayClose = true;
    child.commit(targetUrl);
    await f.present();
    const popup = f.status();
    assert.ok(popup?.kind === 'open');
    await f.popup({ action: 'close', token: popup.token });
    if (hideBeforeDestruction) {
      await f.present(); // Geometry can return before the opener's child is destroyed.
      assert.equal(source.visible, true);
      assert.ok(f.states.get(f.scope.id)?.sharePage, 'Verified source presentation is enough for explicit sharing');
      await f.popup(f.layout(f.scope, { bounds: null }));
      assert.equal(source.visible, false);
    }
    child.destroy();
    await nextTurn();
    assert.equal(f.states.get(f.scope.id)?.sharePage, undefined);
    await f.popup(f.layout(f.scope, { bounds: null, sharePicker: true }));
    await assert.rejects(pi.share(f.scope, stale), /no longer available for sharing/);
    assert.deepEqual(await pi.list(), { cards: [] });
    await f.present();
    assert.notEqual(f.states.get(f.scope.id)?.sharePage, stale);
    await assert.rejects(pi.share(f.scope, stale), /no longer available for sharing/);
    await pi.share();
    assert.equal((await pi.list()).cards[0].url, sourceUrl);
    await pi.stop();
  }
});

test('only the same displayed document can be explicitly shared through a covering picker', async t => {
  const f = fixture(t);
  const { contents } = await f.mount();
  const pi = await f.connectPi();
  await f.navigate();
  await f.present();
  const ticket = f.states.get(f.scope.id)?.sharePage;
  assert.ok(ticket);
  await f.popup(f.layout(f.scope, { bounds: null, sharePicker: true }));
  assert.equal(f.states.get(f.scope.id)?.sharePage, ticket);
  await f.popup(f.layout(f.scope, { bounds: null })); // Cover changes to tab hide/drag, not the picker.
  await assert.rejects(pi.share(f.scope, ticket), /no longer available for sharing/);
  assert.deepEqual(await pi.list(), { cards: [] });
  await f.present();
  const before = f.states.get(f.scope.id)?.sharePage;
  assert.ok(before);
  await f.popup(f.layout(f.scope, { bounds: null, sharePicker: true }));
  await contents.loadURL(sourceUrl); // Replacement commits even though the URL is identical.
  await assert.rejects(pi.share(f.scope, before), /no longer available for sharing/);
  await f.present();
  await f.popup(f.layout(f.scope, { bounds: null, sharePicker: true }));
  await pi.share();
  const [shared] = (await pi.list()).cards;
  assert.equal(shared.url, sourceUrl);
  await f.popup(f.layout(f.scope, { bounds: null }));
  assert.deepEqual(await pi.list(), { cards: [shared] }, 'Hiding a card does not revoke a grant already issued');
});

for (const revoke of [false, true]) test(`native popup opens while a ${revoke ? 'revoked' : 'shared'} source action is still outstanding`, async t => {
  const f = fixture(t);
  const { contents } = await f.mount();
  await f.navigate();
  await f.present();
  const pi = await f.connectPi();
  await pi.share();
  const [card] = (await pi.list()).cards;
  let submitted!: () => void;
  let finish!: (value: { value: boolean }) => void;
  const held = new Promise<void>(resolve => { submitted = resolve; });
  const execute = t.mock.method(contents, 'executeJavaScriptInIsolatedWorld');
  execute.mock.mockImplementationOnce(async () => {
    submitted();
    return new Promise<{ value: boolean }>(resolve => { finish = resolve; });
  });
  const action = pi.action({ action: 'wait', cardId: card.cardId, until: { kind: 'text-present', text: 'fixture' }, timeoutMs: 2000 });
  await held;
  try {
    if (revoke) await pi.stop();
    await f.click(contents);
    const child = f.attach(contents);
    child.commit(targetUrl);
    assert.equal(await f.present(), true);
    assert.deepEqual(await pi.list(), { cards: revoke ? [] : [card] });
    if (revoke) assert.match((await action).error!, /no longer has browser access/);
    finish({ value: true });
    if (!revoke) assert.match((await action).text!, /matched/);
    assert.equal(f.latestView().visible, true);
  } finally { finish({ value: true }); await action; }
});

test('a Browser tool click uses the same native popup admission as any other source click', async t => {
  const f = fixture(t);
  const { contents } = await f.mount();
  await f.navigate();
  await f.present();
  const pi = await f.connectPi();
  await pi.share();
  const [{ cardId }] = (await pi.list()).cards;
  t.mock.method(contents, 'executeJavaScriptInIsolatedWorld', async (_world?: number, scripts?: { code: string }[]) => {
    const token = /"token":"([^\"]+)"/.exec(scripts?.[0]?.code ?? '')?.[1];
    return { value: token ? { ref: `${token}:1` } : { x: 15, y: 25 } };
  });
  const { ref } = JSON.parse((await pi.action({ action: 'snapshot', cardId })).text!);
  const outcomes: ReturnType<FakeContents['open']>[] = [];
  t.mock.method(contents.debugger, 'sendCommand', async (method: string) => {
    if (method === 'Input.dispatchMouseEvent') outcomes.push(contents.open());
    return { nodeIds: [] };
  });
  assert.match((await pi.action({ action: 'click', cardId, ref })).text!, /Clicked/);
  assert.deepEqual(outcomes.map(outcome => outcome.action), ['allow', 'deny']);
  const child = f.attach(contents, outcomes[0]);
  child.commit(targetUrl);
  await f.present();
  const next = `${sourceUrl}/same-origin`;
  assert.match((await pi.action({ action: 'open', cardId, url: next })).text!, /Opened/);
  assert.equal(child.destroyed, true, 'Source navigation follows the normal popup teardown policy');
  assert.deepEqual((await pi.list()).cards.map(card => [card.cardId, card.url]), [[cardId, next]]);
});

test('explicit modified-link sharing waits for its own settled source layout', async t => {
  const f = fixture(t);
  await f.mount();
  await f.present();
  const pi = await f.connectPi();
  await f.browser.command(f.owner, f.scope, { action: 'follow-link', url: sourceUrl, attachments: [pi.attachment] });
  assert.deepEqual(await pi.list(), { cards: [] }, 'Source is not yet presented');
  assert.equal(await f.present(), true);
  assert.equal((await pi.list()).cards[0].url, sourceUrl);
});

test('user navigation replaces pending Pi approval before a popup can open', async t => {
  const f = fixture(t);
  const pi = await f.connectPi();
  let requested!: (signal: AbortSignal) => void;
  let allow!: (value: boolean) => void;
  const pending = new Promise<AbortSignal>(resolve => { requested = resolve; });
  f.approveOrigin.mock.mockImplementation(async (_owner, _origin, signal) => {
    requested(signal);
    return new Promise<boolean>(resolve => { allow = resolve; });
  });
  const result = pi.action({ action: 'open', url: 'https://approval.test/initial' });
  for (let i = 0; i < 100 && !f.linkRequests.length; i++) await delay(5);
  const [request] = f.linkRequests;
  assert.ok(request && 'deadline' in request);
  await f.browser.command(f.owner, request, { action: 'mount', popupPresentation: true, openRequest: true });
  const { contents } = f.latestView();
  const signal = await pending;
  assert.equal(signal.aborted, false);
  await f.navigate(sourceUrl, request);
  assert.equal(signal.aborted, true);
  assert.equal(await f.present(request), true);
  contents.click();
  const child = f.attach(contents);
  child.commit(redirected);
  allow(true); // A late dialog reply is not a grant for the source or child.
  assert.match((await result).error!, /no longer available/);
  assert.equal(contents.getURL(), sourceUrl);
  assert.deepEqual(await pi.list(), { cards: [] });
  await assert.rejects(pi.share(request), /no longer available for sharing/);
});

test('popup admission checks the foreground source and web target without requiring input', async t => {
  const f = fixture(t);
  const { contents } = await f.mount();
  await f.navigate();
  assert.equal(await f.present(), true);
  for (const url of ['javascript:void 0', 'file:///path', 'data:text/html,test', 'https://user:pass@example.test/']) {
    assert.deepEqual(contents.open(url), denied);
  }
  assert.deepEqual(contents.open(targetUrl, 'save-to-disk'), denied);
  f.windowState.focused = false;
  assert.deepEqual(contents.open(), denied);
  f.windowState.focused = true;
  contents.focused = false;
  assert.deepEqual(contents.open(), denied);
  contents.focused = true;
  await f.popup(f.layout(f.scope, { bounds: null }));
  assert.deepEqual(contents.open(), denied);
  assert.equal(await f.present(), true);
  const pending = contents.open(targetUrl, 'other');
  assert.deepEqual(contents.open(), denied);
  await f.navigate(`${sourceUrl}?other=1`); // Source command is blocked while a guest is pending.
  contents.start('https://different.test'); // Native main-document change invalidates the reservation.
  assert.equal(f.attach(contents, pending).destroyed, true);
  assert.equal(f.views.size, 1);
});

for (const initialUrl of ['', 'about:blank', `${targetUrl}?state=${'x'.repeat(3000)}`]) {
  test(`login popup supports ${initialUrl.length > 100 ? 'long web URLs' : initialUrl || 'no initial URL'}`, async t => {
    const f = fixture(t);
    const { contents } = await f.mount();
    await f.navigate();
    assert.equal(await f.present(), true);
    const child = f.attach(contents, contents.open(initialUrl, 'default'));
    const view = f.latestView();
    assert.equal(child.blocked('will-frame-navigate', 'about:blank'), false);
    child.commit('about:blank');
    assert.equal(child.destroyed, false);
    assert.equal(view.visible, false);
    assert.equal((f.status() as { page?: unknown }).page, undefined);
    const destination = initialUrl.length > 100 ? initialUrl : redirected;
    assert.equal(child.blocked('will-frame-navigate', destination), false);
    child.commit(destination);
    assert.equal(view.visible, false, 'The child still needs a layout acknowledgement');
    assert.equal(await f.present(), true);
    assert.equal(view.visible, true);
    assert.equal(child.blocked('will-frame-navigate', 'about:blank'), true);
    assert.equal(child.destroyed, true);
  });
}

test('a late native adoption is destroyed without changing a newly shared, redisplayed source', async t => {
  const f = fixture(t);
  const { contents } = await f.mount();
  await f.navigate();
  const pi = await f.connectPi();
  await f.click(contents);
  const request = contents.open();
  const state = f.status();
  assert.ok(state?.kind === 'open');
  await f.popup({ action: 'close', token: state.token });
  await assert.rejects(pi.share(), /no longer available for sharing/);
  assert.equal(await f.present(), true);
  await pi.share();
  const before = await pi.list();
  assert.equal(before.cards[0].url, sourceUrl);
  assert.equal(f.attach(contents, request).destroyed, true);
  await nextTurn();
  assert.deepEqual(await pi.list(), before);
});

test('a missing native adoption gives reopen guidance and retains the one-popup fence only', async t => {
  const f = fixture(t);
  const { contents } = await f.mount();
  await f.navigate();
  const pi = await f.connectPi();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await f.click(contents);
  const abandoned = contents.open();
  const state = f.status();
  assert.ok(state?.kind === 'open');
  await f.popup({ action: 'close', token: state.token });
  // Closing the waiting UI must not lose the missing-adoption deadline.
  t.mock.timers.tick(30_000);
  assert.deepEqual(f.status(), { kind: 'idle', notice: 'The popup could not be verified. Close and reopen this Browser card to try again.' });
  await f.present();
  await pi.share();
  const shared = await pi.list();
  assert.equal(shared.cards[0].url, sourceUrl);
  contents.click();
  assert.deepEqual(contents.open(), denied);
  const late = f.attach(contents, abandoned);
  assert.equal(late.destroyed, true);
  await nextTurn();
  assert.deepEqual(f.status(), { kind: 'idle', notice: undefined });
  assert.deepEqual(await pi.list(), shared);
});

test('native child is adopted as supplied, nested popup denied, actual address gates visibility, redirects stay native', async t => {
  const f = fixture(t);
  const opener = await f.mount();
  await f.navigate();
  await f.click(opener.contents);
  const response = opener.contents.open(targetUrl, 'foreground-tab');
  assert.equal(response.action, 'allow');
  assert.equal(response.overrideBrowserWindowOptions?.webPreferences?.sandbox, true);
  assert.equal(response.overrideBrowserWindowOptions?.webPreferences?.contextIsolation, true);
  assert.equal(response.overrideBrowserWindowOptions?.webPreferences?.nodeIntegration, false);
  assert.equal(response.overrideBrowserWindowOptions?.webPreferences?.zoomFactor, 1);
  assert.equal(response.overrideBrowserWindowOptions?.webPreferences?.preload, undefined);
  assert.deepEqual(opener.contents.open(), denied);
  const child = f.attach(opener.contents, response);
  const childView = f.latestView();
  assert.equal(childView.contents, child);
  assert.deepEqual(childView.options.webPreferences, response.overrideBrowserWindowOptions?.webPreferences, 'Adoption must not reset preferences for later renderer processes');
  assert.equal(opener.visible, false);
  assert.equal(childView.visible, false);
  child.commit('about:blank');
  assert.equal(childView.visible, false);
  assert.equal(child.destroyed, false);
  assert.deepEqual(child.open(), denied);
  assert.equal(child.blocked('will-redirect', redirected), false);
  assert.equal(child.blocked('will-frame-navigate', 'data:text/html,test', false), true);
  child.commit(redirected);
  const state = f.status();
  assert.ok(state?.kind === 'open' && state.page);
  assert.equal(state.page.url, redirected);
  assert.equal(childView.visible, false);
  await f.popup(f.layout(f.scope, { token: randomUUID() }));
  await f.popup(f.layout(f.scope, { bounds: f.place.bounds })); // Would overlap trusted chrome.
  assert.equal(childView.visible, false);
  const presented = f.layout();
  childView.calls.length = 0;
  await f.popup(presented);
  assert.deepEqual(childView.calls, [false, presented.bounds, true]);
  assert.equal(childView.bounds!.y, f.place.bounds.y + browserPopupBarHeight);
  const staleHide = f.layout(f.scope, { sequence: presented.sequence - 1, bounds: null });
  await f.popup(staleHide);
  assert.equal(childView.visible, true, 'An out-of-order hide cannot undo a verified placement');
  child.start(`${redirected}#rewrite`, true);
  assert.equal(childView.visible, false);
  child.commit(`${redirected}#rewrite`, true);
  await f.popup(presented);
  assert.equal(childView.visible, false);
  await f.present();
  assert.equal(childView.visible, true);
  child.emit('did-navigate-in-page', {}, redirected, true, 1, 1);
  child.emit('did-fail-load', {}, -2, 'failure', `${redirected}#rewrite`, true, 8, 8);
  assert.equal(childView.visible, true, 'A stale event cannot invalidate the newer frame address');
  assert.equal(child.blocked('will-redirect', 'https://a:b@example.test'), true);
  assert.equal(child.destroyed, true);
  assert.equal(opener.visible, false);
  assert.equal(f.status()?.kind, 'idle');
  const recovery = f.layout(f.scope, { bounds: { ...f.place.bounds, y: 170 } });
  opener.calls.length = 0;
  await f.popup(presented);
  await f.browser.command(f.owner, f.scope, f.place);
  assert.deepEqual(opener.calls, [], 'Old acknowledgements and legacy placement cannot restore source');
  await f.popup(recovery);
  assert.deepEqual(opener.calls, [false, recovery.bounds, true]);
});

test('selecting the source keeps the popup alive and fences both native placements', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t);
  const source = await f.mount();
  await f.navigate();
  assert.equal(await f.present(), true);
  const child = f.attach(source.contents);
  const childView = f.latestView();
  const opened = f.status();
  assert.ok(opened?.kind === 'open' && opened.selected);
  const before = f.layout();
  const select = (tab: 'source' | 'popup', token = opened.token) => f.popup({ action: 'select', token, tab });

  await select('source', randomUUID());
  assert.equal(f.layout().token, before.token, 'A stale tab cannot select a different popup');
  await select('source');
  assert.equal(await f.popup(before), false, 'A stale popup placement cannot cover source chrome');
  const sourceLayout = f.layout();
  assert.equal(await f.popup(sourceLayout), true);
  assert.equal(source.visible, true);
  assert.equal(childView.visible, false);
  child.commit(targetUrl);
  t.mock.timers.tick(browserPopupPresentationMs + 1);
  assert.equal(child.destroyed, false, 'A background commit needs no presentation acknowledgement');
  assert.equal(f.layout().token, sourceLayout.token, 'A background commit does not disturb the source');
  await f.popup(f.layout(f.scope, { bounds: null, popover: true }));
  assert.equal(child.destroyed, false, 'A source toolbar popover does not close the background popup');
  assert.equal(await f.present(), true);

  await select('popup');
  assert.equal(source.visible, false);
  assert.equal(childView.visible, false, 'The popup waits for the selected tab’s geometry');
  assert.equal(await f.popup(sourceLayout), false, 'A stale source placement cannot cover popup chrome');
  assert.equal(await f.present(), true);
  assert.equal(childView.visible, true);
  await select('source');
  assert.equal(await f.present(), true);
  await f.navigate(`${sourceUrl}?other=1`);
  assert.equal(child.destroyed, true, 'Navigating the original page still closes its popup');
});

test('unacknowledged committed child has a bounded lifetime even with URL churn', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t);
  const source = await f.mount();
  await f.navigate();
  await f.click(source.contents);
  const child = f.attach(source.contents);
  child.commit(targetUrl);
  const childView = f.latestView();
  t.mock.timers.tick(browserPopupPresentationMs - 1);
  child.commit(`${targetUrl}#next`, true);
  const late = f.layout();
  assert.equal(child.destroyed, false);
  assert.equal(source.visible, false);
  assert.equal(childView.visible, false);
  t.mock.timers.tick(1);
  assert.equal(child.destroyed, true);
  assert.match((f.status() as { notice?: string }).notice ?? '', /could not display/);
  await f.popup(late);
  assert.equal(source.visible, false, 'Source also needs a fresh post-timeout placement');
  await f.present();
  assert.equal(source.visible, true);

  await f.click(source.contents);
  const resized = f.attach(source.contents);
  resized.commit(targetUrl);
  await f.present();
  f.windowState.height -= 30;
  f.browser.resizePopupSurfaces(f.owner);
  t.mock.timers.tick(browserPopupPresentationMs);
  assert.equal(resized.destroyed, true, 'Presentation lost during resize also has a deadline');
});

test('resize fences delayed placements and an expired acknowledgement cannot beat the timer', async t => {
  const f = fixture(t);
  const source = await f.mount();
  await f.navigate();
  const clock = t.mock.method(performance, 'now', () => 1_000);
  await f.click(source.contents);
  const child = f.attach(source.contents);
  child.commit(targetUrl);
  const first = f.layout();
  await f.popup(first);
  const childView = f.latestView();
  assert.equal(childView.visible, true);
  f.windowState.width -= 100;
  f.browser.resizePopupSurfaces(f.owner);
  assert.equal(childView.visible, false);
  await f.popup({ ...first, sequence: first.sequence + 100 });
  const newLayout = f.layout();
  await f.popup({ ...newLayout, viewport: first.viewport });
  assert.equal(childView.visible, false);
  await f.present();
  assert.equal(childView.visible, true);
  child.start(redirected);
  child.commit(redirected);
  clock.mock.mockImplementation(() => 1_000 + browserPopupPresentationMs);
  await f.present(); // Monotonic deadline already elapsed, even if its timer has not run.
  assert.equal(child.destroyed, true);
  assert.equal(source.visible, false);
  const after = f.layout();
  await f.popup(after);
  assert.equal(source.visible, true);
  // Delayed geometry across a following native source navigation cannot resurrect the old layout.
  source.contents.start(`${sourceUrl}#edited`, true);
  source.contents.commit(`${sourceUrl}#edited`, true);
  await f.popup({ ...after, sequence: after.sequence + 1 });
  assert.equal(source.visible, false);
  await f.present();
  assert.equal(source.visible, true);
});

test('a zoom change without resize rejects current-token geometry before it can flash either view', async t => {
  const f = fixture(t);
  const source = await f.mount();
  await f.navigate();
  await f.click(source.contents);
  const child = f.attach(source.contents);
  child.commit(targetUrl);
  const childView = f.latestView();
  let requested = f.layout();
  assert.equal(await f.popup(requested), true);

  f.windowState.zoom = 1.25;
  source.calls.length = childView.calls.length = 0;
  const stale = f.layout(); // Correct viewport numbers, but a token minted before this zoom.
  assert.equal(stale.token, requested.token);
  assert.equal(await f.popup(stale), false);
  assert.deepEqual(source.calls, [false]);
  assert.deepEqual(childView.calls, [false]);
  requested = f.layout();
  assert.notEqual(requested.token, stale.token);
  assert.equal(await f.popup(requested), true);

  const open = f.status();
  assert.ok(open?.kind === 'open');
  await f.popup({ action: 'close', token: open.token });
  f.windowState.zoom = 1;
  source.calls.length = childView.calls.length = 0;
  const retiredSource = f.layout();
  assert.equal(await f.popup(retiredSource), false);
  assert.deepEqual(source.calls, [false]);
  assert.deepEqual(childView.calls, []);
  const fresh = f.layout();
  assert.notEqual(fresh.token, retiredSource.token);
  assert.equal(await f.popup(fresh), true);
  assert.deepEqual(source.calls, [false, false, fresh.bounds, true]);
  source.calls.length = 0;
  assert.equal(await f.popup(f.layout()), true, 'A reply lost after placement is safe to retry');
  assert.deepEqual(source.calls, [], 'An identical retry does not flash or move an already placed view');
  assert.equal(await f.popup(retiredSource), false);
});

test('popup closes on user request, source hide or close, and data clear waits for retiring views', async t => {
  const f = fixture(t);
  const { contents } = await f.mount();
  await f.navigate();
  await f.click(contents);
  const child = f.attach(contents);
  const state = f.status();
  assert.ok(state?.kind === 'open');
  await f.popup({ action: 'close', token: state.token });
  assert.equal(child.destroyed, true);
  await f.click(contents);
  const hidden = f.attach(contents);
  f.browser.suspendPopups(f.owner, true);
  assert.equal(hidden.destroyed, true);
  await f.click(contents);
  const overlay = f.attach(contents);
  await f.popup(f.layout(f.scope, { bounds: null }));
  assert.equal(overlay.destroyed, true);
  assert.deepEqual(contents.open(), denied);
  assert.equal(f.status()?.kind, 'idle');
  await f.click(contents);
  const foreign = f.attach(contents, contents.open(), {} as Session);
  assert.equal(foreign.destroyed, true);
  await f.click(contents);
  const delayed = f.attach(contents);
  delayed.delayClose = true;
  await f.browser.command(f.owner, f.scope, { action: 'unmount' });
  assert.equal(delayed.closeRequested, true);
  const clear = f.browser.clearData(f.scope.root);
  try { assert.equal(f.clearProfile.mock.callCount(), 0); }
  finally { delayed.destroy(); }
  await clear;
  assert.equal(f.clearProfile.mock.callCount(), 1);
  const { contents: fresh } = await f.mount();
  assert.notEqual(fresh, contents);
  assert.equal(fresh.session, contents.session);
  await f.navigate();
  await f.click(fresh);
  const withOpener = f.attach(fresh);
  fresh.destroy();
  assert.equal(withOpener.destroyed, true);
});

test('clear data replaces the source, closes the child and clears only the workspace profile', async t => {
  const f = fixture(t);
  const { contents } = await f.mount();
  await f.navigate();
  await f.click(contents);
  const child = f.attach(contents);
  child.commit(targetUrl);
  const oldLayout = f.layout();
  await f.browser.clearData(f.scope.root);
  assert.equal(contents.destroyed, true);
  assert.equal(child.destroyed, true);
  assert.equal(f.clearProfile.mock.callCount(), 1);
  const fresh = f.latestView().contents;
  assert.notEqual(fresh, contents);
  assert.equal(fresh.session, contents.session);
  assert.equal(f.states.get(f.scope.id)?.url, '');
  assert.equal(fresh.getURL(), 'about:blank');
  assert.equal(await f.popup(oldLayout), false);
  assert.equal(f.history.record.mock.callCount(), 1);
  assert.equal(f.history.clear.mock.callCount(), 1);
});
