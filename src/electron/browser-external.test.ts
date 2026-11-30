import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import type { BrowserWindow, Session, WebContentsView } from 'electron';
import { readBrowserToolAction, type BrowserScope, type BrowserState } from '../shared/browser';
import { createBrowserViews, readBrowserRequest } from './browser-views';

const first = 'https://example.test/path?from=workspace#section';
const second = 'http://127.0.0.1:3000/another';
const unavailable = /Browser page is no longer available/;

class FakeContents extends EventEmitter {
  mainFrame = { url: 'about:blank', processId: 1, routingId: 1, detached: false, isDestroyed: () => false };
  loading = false;
  inPageLoading = false;
  destroyed = false;
  navigationHistory = { canGoBack: () => false, canGoForward: () => false };
  isDestroyed = () => this.destroyed;
  isLoadingMainFrame = () => this.loading;
  isLoading = () => this.loading || this.inPageLoading;
  getURL = () => this.mainFrame.url;
  getTitle = () => 'Example';
  setWindowOpenHandler() {}
  reload() {} // The command reaches Chromium before it sends a navigation event.
  stop() {} // Electron can report its final loading state asynchronously.
  async loadURL(url: string) { this.load(url); }
  close() { this.destroyed = true; this.emit('destroyed'); }
  block(url: string, event: 'will-frame-navigate' | 'will-redirect' = 'will-frame-navigate') {
    let prevented = false;
    this.emit(event, { url, isMainFrame: true, preventDefault: () => { prevented = true; } });
    assert.equal(prevented, true);
  }
  start(url: string, { inPage = false, main = true } = {}) {
    this.emit('did-start-navigation', { url, isMainFrame: main, isSameDocument: inPage });
  }
  commit(url: string, inPage = false) {
    if (inPage) {
      this.mainFrame.url = url;
      this.emit('did-navigate-in-page', {}, url, true, this.mainFrame.processId, this.mainFrame.routingId);
    } else {
      this.mainFrame = { ...this.mainFrame, url, routingId: this.mainFrame.routingId + 1 };
      this.emit('did-navigate', {}, url);
    }
  }
  beginLoad(url: string) {
    this.loading = true;
    this.emit('did-start-loading');
    this.start(url);
  }
  finishLoad() {
    this.emit('did-frame-finish-load', {}, true, this.mainFrame.processId, this.mainFrame.routingId);
    this.emit('did-finish-load');
  }
  stopLoading() {
    this.loading = this.inPageLoading = false;
    this.emit('did-stop-loading');
  }
  load(url: string) {
    this.beginLoad(url);
    this.commit(url);
    this.finishLoad();
    this.stopLoading();
  }
}

function fixture(t: TestContext) {
  const scope = { root: '/workspace', taskId: 'task', id: randomUUID() };
  const placement = { action: 'place', bounds: { x: 0, y: 90, width: 600, height: 400 } } as const;
  const windowState = { destroyed: false, visible: true, minimized: false, focused: true };
  const owner = {
    isDestroyed: () => windowState.destroyed, isVisible: () => windowState.visible,
    isMinimized: () => windowState.minimized, isFocused: () => windowState.focused,
    webContents: { getZoomFactor: () => 1 }, getContentSize: () => [600, 600],
    contentView: { addChildView() {}, removeChildView() {} },
  } as unknown as BrowserWindow;
  const contents: FakeContents[] = [];
  const states = new Map<string, BrowserState>();
  const session = { clearData: async () => {}, cookies: { flushStore: async () => {} } };
  const shell = { openExternal: t.mock.fn(async (_url: string) => {}) };
  const history = { clear: t.mock.fn(async (_root: string) => {}), record: t.mock.fn(async (_root: string, _url: string) => false) };
  let endpoint: { path: string; coreId: string; address: string } | undefined;
  const attachment = randomUUID();
  const browser = createBrowserViews({
    View: class {
      webContents = new FakeContents();
      constructor() { contents.push(this.webContents); }
      setVisible() {}
      setBounds() {}
    } as unknown as typeof WebContentsView,
    profile: () => session as unknown as Session,
    openExternal: url => shell.openExternal(url),
    history: history as unknown as Parameters<typeof createBrowserViews>[0]['history'], historyChanged() {},
    resolvePi: (_scope, key) => key === attachment ? endpoint : undefined,
    watchPiEnd: () => () => {}, publish: (_owner, state) => states.set(state.id, state),
    publishFind() {}, requestOpen() {}, approveOrigin: async () => false,
  });
  t.after(() => { browser.resetViews(); browser.dispose(); });
  return {
    browser, scope, owner, windowState, shell, history, placement, attachment,
    async share() {
      const directory = await mkdtemp(join(tmpdir(), 'wb-'));
      endpoint = { path: join(directory, 'browser.sock'), coreId: randomUUID(), address: randomUUID() };
      browser.attachPi(owner, scope.root, scope.taskId, attachment);
      t.after(() => rm(directory, { recursive: true, force: true }));
      await browser.command(owner, scope, { action: 'share', attachment });
    },
    async mount(card: BrowserScope = scope) {
      await browser.command(owner, card, { action: 'mount' });
      await browser.command(owner, card, placement);
      return contents.at(-1)!;
    },
    state: (card = scope) => states.get(card.id),
    page(card = scope) {
      const page = states.get(card.id)?.externalPage;
      assert.ok(page, 'the host made a settled page available');
      return page;
    },
    open: (page: unknown, card = scope) => browser.openExternally(owner, scope.root, card, page),
    opened: () => shell.openExternal.mock.calls.map(({ arguments: [url] }) => url),
  };
}

test('external Browser opening sends only the actual main-frame address to shell', async t => {
  const f = fixture(t);
  const contents = await f.mount();
  contents.load(first);
  // A subframe cannot replace the main-frame destination or invalidate its token.
  const page = f.page();
  contents.start(second, { main: false });
  contents.emit('did-start-loading');
  contents.emit('did-navigate-in-page', {}, second, false, 2, 2);
  const before = f.state();
  await f.open(page);
  assert.deepEqual(f.opened(), [first]);
  assert.deepEqual(f.state(), before);
  assert.equal(f.history.record.mock.callCount(), 0);
  assert.equal(f.history.clear.mock.callCount(), 0);

  const sensitiveError = 'OS could not open https://example.test/private?secret=123';
  f.shell.openExternal.mock.mockImplementationOnce(async () => { throw new Error(sensitiveError); });
  await assert.rejects(f.open(page), { message: 'Could not open this page in the default browser.' });
  assert.deepEqual(f.opened(), [first, first]);
});

test('only the live, placed card in the active workspace and focused owner can be opened', async t => {
  const f = fixture(t);
  const contents = await f.mount();
  const otherCard = { ...f.scope, id: randomUUID() };
  const other = await f.mount(otherCard);
  await assert.rejects(f.open(randomUUID()), unavailable); // A mounted blank card.
  contents.load(first);
  other.load(second);
  const page = f.page();
  await assert.rejects(f.open(page, otherCard), unavailable);
  await assert.rejects(f.open(page, { ...f.scope, id: randomUUID() }), unavailable);
  await assert.rejects(f.open(page, { ...f.scope, taskId: 'different-task' }), unavailable);
  await assert.rejects(f.open(page, { ...f.scope, root: '/other' }), /Invalid browser scope/);
  await assert.rejects(f.browser.openExternally(f.owner, '/other', f.scope, page), /Invalid browser scope/);
  await assert.rejects(f.browser.openExternally(f.owner, undefined, f.scope, page), /Invalid browser scope/);
  await assert.rejects(f.browser.openExternally({} as BrowserWindow, f.scope.root, f.scope, page), unavailable);
  for (const input of [null, '', first, { page, url: second }, randomUUID()]) {
    await assert.rejects(f.open(input), unavailable);
  }
  for (const [field, value] of [['visible', false], ['minimized', true], ['focused', false], ['destroyed', true]] as const) {
    const previous = f.windowState[field];
    f.windowState[field] = value;
    await assert.rejects(f.open(page), unavailable);
    f.windowState[field] = previous;
  }
  await f.browser.command(f.owner, f.scope, { action: 'place', bounds: null });
  await assert.rejects(f.open(page), unavailable);
  await f.browser.command(f.owner, f.scope, f.placement);
  const shown = f.page();
  await assert.rejects(f.open(page), unavailable);
  await f.browser.command(f.owner, f.scope, { action: 'unmount' });
  await assert.rejects(f.open(shown), unavailable);
  (await f.mount()).load(first);
  await assert.rejects(f.open(shown), unavailable);
  const current = f.page();
  await f.browser.clearData(f.scope.root);
  await assert.rejects(f.open(current), unavailable);
  assert.deepEqual(f.opened(), []);
});

test('external opening never retargets a stale button across reload, commit or same-document changes', async t => {
  const f = fixture(t);
  const contents = await f.mount();
  contents.load(first);
  const initial = f.page();
  contents.loading = true;
  await assert.rejects(f.open(initial), unavailable); // Chromium knows before the host state is updated.
  contents.loading = false;
  contents.mainFrame.url = second;
  await assert.rejects(f.open(initial), unavailable); // Reject if the live frame no longer matches.
  contents.mainFrame.url = first;

  await f.browser.command(f.owner, f.scope, { action: 'reload' });
  await assert.rejects(f.open(initial), unavailable); // Even before a native navigation event.
  contents.load(first);
  const reloaded = f.page();
  await assert.rejects(f.open(initial), unavailable); // Equal URL, different committed page.
  contents.start(second);
  await assert.rejects(f.open(reloaded), unavailable);
  contents.load(second);
  const newDocument = f.page();
  await assert.rejects(f.open(reloaded), unavailable);
  const changed = `${second}#changed`;
  contents.start(changed, { inPage: true });
  await assert.rejects(f.open(newDocument), unavailable);
  contents.commit(changed, true);
  const inPage = f.page();
  await assert.rejects(f.open(newDocument), unavailable);
  contents.commit(second, true); // An in-page rewrite can also arrive as just a commit.
  await assert.rejects(f.open(newDocument), unavailable);
  await assert.rejects(f.open(inPage), unavailable);
  assert.deepEqual(f.opened(), []);
  await f.open(f.page());
  assert.deepEqual(f.opened(), [second]);
});

test('a refused navigation on a shared card rotates the token for the unchanged main frame', async t => {
  const f = fixture(t);
  const contents = await f.mount();
  contents.load(first);
  await f.share();
  const before = f.page();
  const revision = f.state()?.addressRevision;
  contents.start(second);
  await assert.rejects(f.open(before), unavailable);
  // The guard can deny the navigation before there is any loading-stop event.
  contents.block(second);
  assert.equal(f.state()?.externalPage, undefined);
  await nextTurn();
  const recovered = f.page();
  assert.notEqual(recovered, before);
  await assert.rejects(f.open(before), unavailable);
  await f.open(recovered);
  assert.deepEqual(f.opened(), [first]);
  assert.equal(f.state()?.sharedAttachment, f.attachment);
  assert.equal(f.state()?.addressRevision, revision);
  assert.match(f.state()?.error ?? '', /Stop sharing/);
  assert.equal(f.history.record.mock.callCount(), 0);
});

test('a blocked redirect does not settle a newer navigation or open an unfinished document', async t => {
  const f = fixture(t);
  const contents = await f.mount();
  contents.load(first);
  await f.share();
  const before = f.page();
  const third = 'https://example.test/new';
  contents.beginLoad('https://example.test/redirect');
  contents.block(second, 'will-redirect');
  await nextTurn();
  assert.equal(f.state()?.externalPage, undefined); // The refused redirect is still draining.
  contents.stopLoading();
  const recovered = f.page();

  contents.start(second);
  contents.block(second);
  await f.browser.command(f.owner, f.scope, { action: 'reload' });
  contents.block(second, 'will-redirect'); // A late guard event must not settle the reload either.
  contents.emit('did-stop-loading'); // A tab-wide signal from before the reload starts.
  await nextTurn();
  assert.equal(f.state()?.externalPage, undefined);
  contents.beginLoad(third);
  contents.emit('did-fail-provisional-load', {}, -3, 'ERR_ABORTED', second, true, 1, -1);
  contents.emit('did-stop-loading'); // Even if delivered late, Chromium still has a main-frame load.
  await nextTurn();
  assert.equal(f.state()?.externalPage, undefined);
  // An in-page commit on the previous document cannot settle the new load either.
  const changed = `${first}-changed`;
  contents.start(changed, { inPage: true });
  contents.commit(changed, true);
  contents.commit(third);
  contents.stopLoading();
  assert.equal(f.state()?.externalPage, undefined);
  contents.finishLoad();
  const current = f.page();
  await assert.rejects(f.open(before), unavailable);
  await assert.rejects(f.open(recovered), unavailable);
  await f.open(current);
  assert.deepEqual(f.opened(), [third]);
  assert.equal(f.state()?.sharedAttachment, f.attachment);
});

test('cancel waits for settlement and only recovers a previously verified main frame', async t => {
  const f = fixture(t);
  const contents = await f.mount();
  contents.load(first);
  const before = f.page();
  contents.beginLoad(second);
  await f.browser.command(f.owner, f.scope, { action: 'cancel' });
  await nextTurn();
  assert.equal(f.state()?.externalPage, undefined);
  contents.stopLoading();
  const recovered = f.page();
  assert.notEqual(recovered, before);
  await assert.rejects(f.open(before), unavailable);
  await f.open(recovered);

  contents.beginLoad(second);
  // An unverified replacement at the same address is not the previous document.
  contents.mainFrame = { ...contents.mainFrame, routingId: contents.mainFrame.routingId + 1 };
  contents.stopLoading();
  assert.equal(f.state()?.externalPage, undefined);
  await assert.rejects(f.open(recovered), unavailable);
  contents.load(second);
  await f.open(f.page());
  assert.deepEqual(f.opened(), [first, second]);
});

test('cancel before the native start rotates the token without a loading-stop event', async t => {
  const f = fixture(t);
  const contents = await f.mount();
  contents.load(first);
  const before = f.page();
  await f.browser.command(f.owner, f.scope, { action: 'reload' });
  await f.browser.command(f.owner, f.scope, { action: 'cancel' });
  assert.equal(f.state()?.externalPage, undefined);
  await nextTurn();
  const recovered = f.page();
  await assert.rejects(f.open(before), unavailable);
  await f.open(recovered);
  assert.deepEqual(f.opened(), [first]);
});

test('cancelled in-page navigation waits for loading to stop and cannot revive an old token', async t => {
  const f = fixture(t);
  const contents = await f.mount();
  contents.load(first);
  const before = f.page();
  contents.inPageLoading = true;
  contents.start(`${first}-changed`, { inPage: true });
  await f.browser.command(f.owner, f.scope, { action: 'cancel' });
  await nextTurn();
  assert.equal(f.state()?.externalPage, undefined);
  contents.stopLoading();
  await nextTurn();
  await assert.rejects(f.open(before), unavailable);
  await f.open(f.page());
  assert.deepEqual(f.opened(), [first]);
});

test('a loadURL rejection before the native start recovers the verified document with a new token', async t => {
  const f = fixture(t);
  const contents = await f.mount();
  contents.load(first);
  const before = f.page();
  t.mock.method(contents, 'loadURL', async () => { throw new Error('No native start'); });
  await assert.rejects(f.browser.command(f.owner, f.scope, { action: 'navigate', url: second }), /Could not load this page/);
  assert.equal(f.state()?.externalPage, undefined);
  await nextTurn();
  await assert.rejects(f.open(before), unavailable);
  await f.open(f.page());
  assert.deepEqual(f.opened(), [first]);
});

test('external opening refuses invalid live URLs, failed and crashed pages, and has no Pi command', async t => {
  const f = fixture(t);
  const contents = await f.mount();
  for (const url of ['about:blank', 'file:///path', 'javascript:void(0)', 'data:text/html,hi', 'mailto:me@example.test',
    'https://user@example.test/', 'https://:password@example.test/', 'not a url']) {
    contents.load(first);
    const page = f.page();
    contents.mainFrame.url = url;
    await assert.rejects(f.open(page), unavailable);
    contents.load(url);
    assert.equal(f.state()?.externalPage, undefined);
  }
  contents.load(first);
  const page = f.page();
  contents.emit('did-fail-load', {}, -1, 'load failed', first, true, contents.mainFrame.processId, contents.mainFrame.routingId);
  await assert.rejects(f.open(page), unavailable);
  contents.load(first);
  const beforeCrash = f.page();
  contents.emit('render-process-gone');
  await assert.rejects(f.open(beforeCrash), unavailable);
  const input = { action: 'open-externally', page };
  assert.throws(() => readBrowserToolAction(input), /Invalid Workspace Browser action/);
  assert.throws(() => readBrowserRequest(f.scope.root, f.scope, input), /Invalid browser command/);
  assert.deepEqual(f.opened(), []);
});
