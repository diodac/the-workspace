import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { test, type TestContext } from 'node:test';
import type { BrowserWindow, BrowserWindowConstructorOptions, HandlerDetails, Rectangle, Session, WebContents, WebContentsView, WebContentsViewConstructorOptions } from 'electron';
import { browserPopupBarHeight, readBrowserToolAction, type BrowserPopupCommand, type BrowserScope, type BrowserState } from '../shared/browser';
import { createBrowserViews, readBrowserRequest } from './browser-views';
import { browserPopupPresentationMs } from './browser-popups';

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
  isDestroyed = () => this.destroyed;
  isLoadingMainFrame = () => false;
  isLoading = () => false;
  getURL = () => this.mainFrame.url;
  getTitle = () => 'Page title';
  close() { this.closeRequested = true; if (!this.delayClose) this.destroy(); }
  destroy() { this.destroyed = true; this.emit('destroyed'); }
  setWindowOpenHandler(handler: NonNullable<typeof this.handler>) { this.handler = handler; }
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
  const scope = { root: '/workspace', taskId: 'task', id: randomUUID() };
  const regular = { clearData: async () => {}, cookies: { flushStore: async () => {} } } as unknown as Session;
  const history = { clear: t.mock.fn(async () => {}), record: t.mock.fn(async () => false) };
  const profiles = new Map<string, Session>();
  const clearPrivate = t.mock.fn(async (_profile: Session | undefined) => {});
  const views = new Set<FakeView>();
  const states = new Map<string, BrowserState>();
  const windowState = { visible: true, minimized: false, focused: true, width: 800, height: 600, zoom: 1 };
  const owner = {
    isDestroyed: () => false, isVisible: () => windowState.visible,
    isMinimized: () => windowState.minimized, isFocused: () => windowState.focused,
    webContents: { getZoomFactor: () => windowState.zoom }, getContentSize: () => [windowState.width, windowState.height],
    contentView: { addChildView: (view: FakeView) => views.add(view), removeChildView: (view: FakeView) => views.delete(view) },
  } as unknown as BrowserWindow;
  const resolvePi = t.mock.fn(() => undefined);
  const browser = createBrowserViews({
    View: FakeView as unknown as typeof WebContentsView, profile: () => regular,
    popupProfiles: {
      acquire(root) { if (!profiles.has(root)) profiles.set(root, {} as Session); return profiles.get(root)!; },
      retire(root) { const profile = profiles.get(root); profiles.delete(root); return () => clearPrivate(profile); },
    },
    openExternal: async () => assert.fail('Must not open an external window'), resolvePi,
    history: history as unknown as Parameters<typeof createBrowserViews>[0]['history'], historyChanged() {},
    watchPiEnd: () => () => {}, publish: (_owner, state) => states.set(state.id, state), publishFind() {}, requestOpen() {}, approveOrigin: async () => false,
  });
  t.after(() => { browser.resetViews(); browser.dispose(); for (const { contents } of views) if (contents.delayClose) contents.destroy(); });
  const place = { action: 'place', bounds: { x: 10, y: 120, width: 500, height: 400 } } as const;
  const latestView = () => [...views].at(-1)!;
  const status = (card = scope) => states.get(card.id)?.privatePopup;
  const popup = (command: BrowserPopupCommand, card = scope) => browser.popupCommand(owner, card.root, card, command);
  let sequence = 0;
  const layout = (card = scope, options: Partial<Extract<BrowserPopupCommand, { action: 'present' }>> = {}) => {
    const token = states.get(card.id)?.privateLayout?.token;
    assert.ok(token);
    const child = status(card)?.kind === 'open';
    const chrome = child ? { ...place.bounds, height: browserPopupBarHeight } : null;
    const bounds = chrome ? { ...place.bounds, y: chrome.y + chrome.height, height: place.bounds.height - chrome.height } : place.bounds;
    return { action: 'present' as const, token, sequence: ++sequence, bounds, chrome,
      viewport: { width: Math.round(windowState.width / windowState.zoom), height: Math.round(windowState.height / windowState.zoom) }, ...options };
  };
  const present = (card = scope) => popup(layout(card), card);
  const mount = async (card = scope) => {
    await browser.command(owner, card, { action: 'mount' });
    await browser.command(owner, card, place);
    return latestView();
  };
  async function prepare(card = scope) {
    const token = states.get(card.id)?.popupSetup;
    assert.ok(token);
    await popup({ action: 'prepare', token }, card);
    return latestView();
  }
  const navigate = (url = sourceUrl, card = scope) => browser.command(owner, card, { action: 'navigate', url });
  async function arm(card = scope) {
    await present(card);
    const state = status(card);
    assert.ok(state?.kind === 'idle' && state.token);
    await popup({ action: 'arm', token: state.token }, card);
    return state.token;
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
  return { scope, owner, browser, windowState, views, states, status, history, regular, clearPrivate, resolvePi, place, popup, layout, present, mount, prepare, navigate, arm, attach, latestView };
}

const denied = { action: 'deny' };
const unavailable = /private popup is no longer available/;

test('popup source is a fresh, isolated, never-shareable card and stale setup cannot retarget', async t => {
  const f = fixture(t);
  const original = await f.mount();
  assert.deepEqual(original.contents.open(), denied);
  const setup = f.states.get(f.scope.id)!.popupSetup!;
  await assert.rejects(f.popup({ action: 'prepare', token: setup }, { ...f.scope, taskId: 'another-task' }), unavailable);
  await assert.rejects(f.browser.popupCommand({} as BrowserWindow, f.scope.root, f.scope, { action: 'prepare', token: setup }), unavailable);
  const privateView = await f.prepare();
  assert.notEqual(privateView.contents, original.contents);
  assert.notEqual(privateView.contents.session, f.regular);
  assert.equal(original.contents.destroyed, true);
  assert.deepEqual(original.contents.open(), denied, 'Previously submitted input still uses the regular deny handler');
  await assert.rejects(f.popup({ action: 'prepare', token: setup }), unavailable);
  await f.browser.command(f.owner, f.scope, { action: 'restore', url: targetUrl });
  assert.equal(privateView.contents.getURL(), 'about:blank');
  await f.navigate();
  await assert.rejects(f.browser.command(f.owner, f.scope, { action: 'share', attachment: randomUUID() }), /cannot be shared with Pi/);
  assert.equal(f.resolvePi.mock.callCount(), 0);
  assert.equal(f.history.record.mock.callCount(), 0);
  await f.browser.command(f.owner, f.scope, { action: 'unmount' });
  assert.equal((await f.mount()).contents.session, privateView.contents.session, 'Remount must not downgrade isolation');
  const alternate = { ...f.scope, root: '/another-workspace', id: randomUUID() };
  await f.mount(alternate);
  assert.notEqual((await f.prepare(alternate)).contents.session, privateView.contents.session);
  const otherCard = { ...f.scope, id: randomUUID() };
  const regularCard = await f.mount(otherCard);
  await f.navigate(sourceUrl, otherCard);
  assert.equal(regularCard.contents.session, f.regular);
  assert.equal(f.history.record.mock.callCount(), 1);
  assert.deepEqual(regularCard.contents.open(), denied);
  for (const action of ['prepare', 'arm', 'disarm', 'present', 'close']) {
    assert.throws(() => readBrowserToolAction({ action, token: setup }), /Invalid Workspace Browser action/);
    assert.throws(() => readBrowserRequest(f.scope.root, f.scope, { action, token: setup }), /Invalid browser command/);
  }
});

test('one-shot approval is narrow across refused requests, deadlines, navigation and visibility', async t => {
  const f = fixture(t);
  await f.mount();
  const { contents } = await f.prepare();
  await f.navigate();
  assert.deepEqual(contents.open(), denied);
  for (const url of ['about:blank', 'javascript:void 0', 'file:///path', 'data:text/html,test', 'https://user:pass@example.test/', `https://example.test/${'x'.repeat(2048)}`]) {
    const old = await f.arm();
    assert.deepEqual(contents.open(url), denied);
    assert.deepEqual(contents.open(), denied);
    await assert.rejects(f.popup({ action: 'arm', token: old }), unavailable);
  }
  await f.arm();
  assert.deepEqual(contents.open(targetUrl, 'save-to-disk'), denied);
  const now = t.mock.method(performance, 'now', () => 100);
  await f.arm();
  now.mock.mockImplementation(() => 30_100);
  assert.deepEqual(contents.open(), denied);
  await f.arm();
  f.windowState.focused = false;
  f.browser.suspendPopups(f.owner, false);
  assert.deepEqual(contents.open(), denied);
  f.windowState.focused = true;
  await f.arm();
  contents.commit(`${sourceUrl}#next`, true); // Same-document commit without a start event.
  assert.deepEqual(contents.open(), denied);
  await f.arm();
  await f.popup(f.layout(f.scope, { bounds: null }));
  assert.deepEqual(contents.open(), denied);
  await f.arm();
  const pending = contents.open();
  await f.navigate(`${sourceUrl}?other=1`); // Source command is blocked while a guest is pending.
  contents.start('https://different.test'); // Native main-document change invalidates the reservation.
  const lateGuest = f.attach(contents, pending);
  assert.equal(lateGuest.destroyed, true);
  assert.equal(f.views.size, 1);
});

test('native child is adopted as supplied, nested popup denied, actual address gates visibility, redirects stay native', async t => {
  const f = fixture(t);
  await f.mount();
  const opener = await f.prepare();
  await f.navigate();
  await f.arm();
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

test('unacknowledged committed child has a bounded lifetime even with URL churn', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t);
  await f.mount();
  const source = await f.prepare();
  await f.navigate();
  await f.arm();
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

  await f.arm();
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
  await f.mount();
  const source = await f.prepare();
  await f.navigate();
  await f.arm();
  const clock = t.mock.method(performance, 'now', () => 1_000);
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
  await f.mount();
  const source = await f.prepare();
  await f.navigate();
  await f.arm();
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
  await f.mount();
  const { contents } = await f.prepare();
  await f.navigate();
  await f.arm();
  const child = f.attach(contents);
  const state = f.status();
  assert.ok(state?.kind === 'open');
  await f.popup({ action: 'close', token: state.token });
  assert.equal(child.destroyed, true);
  await f.arm();
  const hidden = f.attach(contents);
  f.browser.suspendPopups(f.owner, true);
  assert.equal(hidden.destroyed, true);
  await f.arm();
  const overlay = f.attach(contents);
  await f.popup(f.layout(f.scope, { bounds: null }));
  assert.equal(overlay.destroyed, true);
  assert.deepEqual(contents.open(), denied);
  assert.equal(f.status()?.token, undefined);
  await f.arm();
  const foreign = f.attach(contents, contents.open(), f.regular);
  assert.equal(foreign.destroyed, true);
  await f.arm();
  const delayed = f.attach(contents);
  delayed.delayClose = true;
  await f.browser.command(f.owner, f.scope, { action: 'unmount' });
  assert.equal(delayed.closeRequested, true);
  const clear = f.browser.clearData(f.scope.root);
  try { assert.equal(f.clearPrivate.mock.callCount(), 0); }
  finally { delayed.destroy(); }
  await clear;
  assert.equal(f.clearPrivate.mock.calls[0].arguments[0], contents.session);
  assert.notEqual((await f.mount()).contents.session, contents.session);
  await f.navigate();
  await f.arm();
  const fresh = f.latestView().contents;
  const withOpener = f.attach(fresh);
  fresh.destroy();
  assert.equal(withOpener.destroyed, true);
});
