import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { BrowserWindow, BrowserWindowConstructorOptions, HandlerDetails, Rectangle, Session, WebContents, WebContentsView, WebContentsViewConstructorOptions } from 'electron';
import { browserPopupBarHeight, manualBrowserId, readBrowserToolAction, type BrowserOpenRequest, type BrowserPopupCommand, type BrowserScope, type BrowserState } from '../shared/browser';
import { createBrowserViews, readBrowserRequest } from './browser-views';
import { browserPopupInputMs, browserPopupPresentationMs } from './browser-popups';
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
  isFocused = () => this.focused;
  isDestroyed = () => this.destroyed;
  isLoadingMainFrame = () => false;
  isLoading = () => false;
  getURL = () => this.mainFrame.url;
  getTitle = () => 'Page title';
  close() { this.closeRequested = true; if (!this.delayClose) this.destroy(); }
  destroy() { this.destroyed = true; this.emit('destroyed'); }
  setWindowOpenHandler(handler: NonNullable<typeof this.handler>) { this.handler = handler; }
  click() { this.emit('before-mouse-event', {}, { type: 'mouseUp', button: 'left' }); }
  key(key: string, type = 'keyDown', extra = {}) { this.emit('before-input-event', {}, { type, key, ...extra }); }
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
  const scope = { root: '/workspace', taskId: 'task', id: manualBrowserId(randomUUID()) };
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
  const resolvePi = t.mock.fn((): BrowserPiEndpoint | undefined => undefined);
  const linkMenu: (() => void)[] = [];
  const linkRequests: BrowserOpenRequest[] = [];
  const browser = createBrowserViews({
    View: FakeView as unknown as typeof WebContentsView, profile: () => regular,
    nativePopups: true,
    manualProfiles: {
      acquire(root) { if (!profiles.has(root)) profiles.set(root, {} as Session); return profiles.get(root)!; },
      retire(root) { const profile = profiles.get(root); profiles.delete(root); return () => clearPrivate(profile); },
    },
    openExternal: async () => assert.fail('Must not open an external window'), resolvePi,
    history: history as unknown as Parameters<typeof createBrowserViews>[0]['history'], historyChanged() {},
    watchPiEnd: () => () => {}, publish: (_owner, state) => states.set(state.id, state), publishFind() {},
    offerLink: (_owner, click) => linkMenu.push(click), requestOpen: (_owner, request) => linkRequests.push(request), approveOrigin: async () => false,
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
  const mount = async (card = scope, compatible = true) => {
    await browser.command(owner, card, compatible ? { action: 'mount', popupPresentation: true } : { action: 'mount' });
    await browser.command(owner, card, place);
    return latestView();
  };
  const navigate = (url = sourceUrl, card = scope) => browser.command(owner, card, { action: 'navigate', url });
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
  return { scope, owner, browser, windowState, views, states, status, history, regular, clearPrivate, resolvePi, place, popup, layout, present, mount, navigate, click, attach, latestView, linkMenu, linkRequests };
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
  assert.notEqual(detached.contents.session, child.session);
  await f.browser.command(f.owner, request, { action: 'follow-link', url: request.link.url, attachments: [] });
  assert.equal(detached.contents.getURL(), targetUrl);
  assert.equal(f.states.get(request.id)?.sharedAttachment, undefined);
});

test('manual cards share only a workspace-local transient session, never restore URLs or record history', async t => {
  const f = fixture(t);
  const open = await f.mount();
  assert.notEqual(open.contents.session, f.regular);
  const secondManual = { ...f.scope, id: manualBrowserId(randomUUID()) };
  assert.equal((await f.mount(secondManual)).contents.session, open.contents.session);
  await f.browser.command(f.owner, f.scope, { action: 'restore', url: targetUrl });
  assert.equal(open.contents.getURL(), 'about:blank');
  await f.navigate();
  assert.equal(open.contents.getURL(), sourceUrl);
  assert.equal(f.history.record.mock.callCount(), 0);
  await assert.rejects(f.browser.command(f.owner, f.scope, { action: 'share', attachment: randomUUID() }), /Open Browser for Pi/);
  assert.equal(f.resolvePi.mock.callCount(), 0);
  const presentation = f.layout();
  await assert.rejects(f.popup(presentation, { ...f.scope, taskId: 'another-task' }), unavailable);
  await assert.rejects(f.browser.popupCommand({} as BrowserWindow, f.scope.root, f.scope, presentation), unavailable);
  await f.browser.command(f.owner, f.scope, { action: 'unmount' });
  const legacy = await f.mount(f.scope, false);
  assert.equal(legacy.contents.session, open.contents.session, 'Remount must not downgrade isolation');
  await f.navigate();
  assert.equal(legacy.visible, true);
  legacy.contents.click();
  assert.deepEqual(legacy.contents.open(), denied);
  assert.equal(f.states.get(f.scope.id)?.privateLayout, undefined);
  await assert.rejects(f.browser.command(f.owner, f.scope, { action: 'share', attachment: randomUUID() }), /Open Browser for Pi/);
  const alternate = { ...f.scope, root: '/another-workspace' };
  await f.browser.command(f.owner, f.scope, { action: 'unmount' });
  assert.notEqual((await f.mount(alternate)).contents.session, open.contents.session);
  const token = randomUUID();
  for (const action of ['prepare', 'arm', 'disarm', 'present', 'close']) {
    assert.throws(() => readBrowserToolAction({ action, token }), /Invalid Workspace Browser action/);
    assert.throws(() => readBrowserRequest(f.scope.root, f.scope, { action, token }), /Invalid browser command/);
  }
  for (const action of ['prepare', 'arm', 'disarm']) {
    await assert.rejects(f.browser.popupCommand(f.owner, alternate.root, alternate, { action, token }), unavailable);
  }
});

test('Pi-assisted cards deny even previously submitted automation after grant revocation and remount', async t => {
  const directory = await mkdtemp('/tmp/ws-popup-pi-mock-');
  const f = fixture(t);
  t.after(() => rm(directory, { recursive: true, force: true }));
  const card = { ...f.scope, id: randomUUID() };
  const { contents } = await f.mount(card);
  await f.browser.command(f.owner, card, { action: 'restore', url: sourceUrl });
  assert.equal(contents.getURL(), sourceUrl);
  assert.equal(contents.session, f.regular);
  assert.equal(f.history.record.mock.callCount(), 0);
  await f.navigate(sourceUrl, card);
  assert.deepEqual(f.history.record.mock.calls[0].arguments, [card.root, new URL(sourceUrl).origin]);
  const attachment = randomUUID();
  f.resolvePi.mock.mockImplementation(() => ({ path: join(directory, 'pi.sock'), coreId: 'test', address: 't1' }));
  f.browser.attachPi(f.owner, card, attachment);
  await f.browser.command(f.owner, card, { action: 'share', attachment });
  assert.equal(f.states.get(card.id)?.sharedAttachment, attachment);
  const queued = new Promise<ReturnType<FakeContents['open']>>(resolve => setImmediate(() => {
    contents.click(); // Even if Chromium delivers synthetic input after revocation.
    resolve(contents.open());
  }));
  const deniedTarget = 'https://other.example/denied?token=not-for-ui';
  contents.focused = false;
  assert.deepEqual(contents.open(deniedTarget), denied);
  assert.equal(f.states.get(card.id)?.popupBlocked, undefined);
  contents.focused = true;
  const before = f.states.get(card.id);
  assert.deepEqual(contents.open(deniedTarget), denied);
  const hinted = f.states.get(card.id);
  assert.deepEqual(hinted, { ...before, popupBlocked: true }, 'Only a fixed trusted hint; do not copy popup details or alter sharing');
  assert.deepEqual(contents.open(), denied);
  assert.equal(f.states.get(card.id), hinted, 'Repeated attempts do not republish the hint');
  await f.browser.command(f.owner, card, { action: 'stop' });
  assert.equal(f.states.get(card.id)?.sharedAttachment, undefined);
  assert.deepEqual(await queued, denied);
  await f.navigate(`${sourceUrl}?other=1`, card);
  assert.equal(f.states.get(card.id)?.popupBlocked, undefined);
  await f.browser.command(f.owner, card, { action: 'unmount' });
  const remounted = await f.mount(card);
  await f.navigate(sourceUrl, card);
  remounted.contents.click();
  assert.deepEqual(remounted.contents.open(), denied);
});

test('only recent foreground input can route one request; rejects timers, invalid targets and stale input', async t => {
  const f = fixture(t);
  const { contents } = await f.mount();
  await f.navigate();
  await f.present();
  assert.deepEqual(contents.open(), denied, 'No native input (including DOM-generated clicks and timers)');
  contents.key('a');
  assert.deepEqual(contents.open(), denied);
  contents.key('Enter', 'keyDown', { isAutoRepeat: true });
  assert.deepEqual(contents.open(), denied);
  contents.emit('before-mouse-event', {}, { type: 'mouseDown', button: 'left' });
  assert.deepEqual(contents.open(), denied);
  for (const url of ['about:blank', 'javascript:void 0', 'file:///path', 'data:text/html,test', 'https://user:pass@example.test/', `https://example.test/${'x'.repeat(2048)}`]) {
    await f.click(contents);
    assert.deepEqual(contents.open(url), denied);
    assert.deepEqual(contents.open(), denied);
  }
  await f.click(contents);
  assert.deepEqual(contents.open(targetUrl, 'save-to-disk'), denied);
  const now = t.mock.method(performance, 'now', () => 100);
  await f.click(contents);
  now.mock.mockImplementation(() => 100 + browserPopupInputMs);
  assert.deepEqual(contents.open(), denied);
  await f.click(contents);
  f.windowState.focused = false;
  f.browser.suspendPopups(f.owner, false);
  f.windowState.focused = true;
  assert.deepEqual(contents.open(), denied);
  await f.click(contents);
  contents.emit('blur');
  assert.deepEqual(contents.open(), denied);
  await f.click(contents);
  contents.commit(`${sourceUrl}#next`, true);
  assert.deepEqual(contents.open(), denied);
  await f.click(contents);
  await f.popup(f.layout(f.scope, { bounds: null }));
  assert.deepEqual(contents.open(), denied);
  assert.equal(await f.present(), true);
  contents.key('Enter');
  const pending = contents.open();
  assert.deepEqual(contents.open(), denied);
  await f.navigate(`${sourceUrl}?other=1`); // Source command is blocked while a guest is pending.
  contents.start('https://different.test'); // Native main-document change invalidates the reservation.
  const lateGuest = f.attach(contents, pending);
  assert.equal(lateGuest.destroyed, true);
  assert.equal(f.views.size, 1);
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
  const foreign = f.attach(contents, contents.open(), f.regular);
  assert.equal(foreign.destroyed, true);
  await f.click(contents);
  const delayed = f.attach(contents);
  delayed.delayClose = true;
  await f.browser.command(f.owner, f.scope, { action: 'unmount' });
  assert.equal(delayed.closeRequested, true);
  const clear = f.browser.clearData(f.scope.root);
  try { assert.equal(f.clearPrivate.mock.callCount(), 0); }
  finally { delayed.destroy(); }
  await clear;
  assert.equal(f.clearPrivate.mock.calls[0].arguments[0], contents.session);
  const { contents: fresh } = await f.mount();
  assert.notEqual(fresh, contents);
  assert.notEqual(fresh.session, contents.session);
  await f.navigate();
  await f.click(fresh);
  const withOpener = f.attach(fresh);
  fresh.destroy();
  assert.equal(withOpener.destroyed, true);
});

test('clear data replaces a live manual view with a blank new session and cannot restore its URL', async t => {
  const f = fixture(t);
  const legacy = { ...f.scope, id: randomUUID() };
  await f.mount(legacy);
  const { contents } = await f.mount();
  await f.navigate();
  await f.click(contents);
  const child = f.attach(contents);
  child.commit(targetUrl);
  const oldLayout = f.layout();
  await f.browser.clearData(f.scope.root);
  assert.equal(contents.destroyed, true);
  assert.equal(child.destroyed, true);
  assert.equal(f.clearPrivate.mock.calls[0].arguments[0], contents.session);
  const fresh = f.latestView().contents;
  assert.notEqual(fresh.session, contents.session);
  assert.equal(f.states.get(f.scope.id)?.addressReset, true);
  assert.equal(f.states.get(legacy.id)?.addressReset, undefined);
  await f.browser.command(f.owner, f.scope, { action: 'restore', url: sourceUrl });
  assert.equal(fresh.getURL(), 'about:blank');
  assert.equal(await f.popup(oldLayout), false);
  assert.equal(f.history.record.mock.callCount(), 0);
  assert.equal(f.history.clear.mock.callCount(), 1);
});
