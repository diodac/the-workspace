import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { lstat, mkdtemp, rm } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as nextTurn, setTimeout as delay } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import type { BrowserWindow, Session, WebContents, WebContentsView } from 'electron';
import { installBrowserGuestLinks } from './browser-guest-links';
import { readBrowserToolAction, sameBrowserContext, type BrowserOpenRequest, type BrowserPiEndpoint, type BrowserScope, type BrowserState, type BrowserToolAction } from '../shared/browser';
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
  isFocused = () => true;
  isLoadingMainFrame = () => this.loading;
  isLoading = () => this.loading || this.inPageLoading;
  getURL = () => this.mainFrame.url;
  getTitle = () => 'Example';
  setWindowOpenHandler() {}
  reload() {} // The command reaches Chromium before it sends a navigation event.
  stop() {} // Electron can report its final loading state asynchronously.
  async loadURL(url: string) { this.load(url); }
  async executeJavaScriptInIsolatedWorld() { return { value: false }; }
  close() { this.destroyed = true; this.emit('destroyed'); }
  guard(url: string, event: 'will-frame-navigate' | 'will-redirect' = 'will-frame-navigate', main = true, initiator?: object) {
    let prevented = false;
    this.emit(event, { url, isMainFrame: main, initiator, preventDefault: () => { prevented = true; } });
    return prevented;
  }
  start(url: string, { inPage = false, main = true, initiator }: { inPage?: boolean; main?: boolean; initiator?: object } = {}) {
    this.emit('did-start-navigation', { url, isMainFrame: main, isSameDocument: inPage, initiator });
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

function fixture(t: TestContext, general = false) {
  const scope: BrowserScope = general ? { root: '/workspace', workspaceTabId: randomUUID(), id: randomUUID() }
    : { root: '/workspace', taskId: 'task', id: randomUUID() };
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
  const endpoints = new Map<string, BrowserPiEndpoint>();
  const attachment = randomUUID();
  const menuChoices: (() => void)[] = [];
  let onOpen: ((request: BrowserOpenRequest) => void) | undefined;
  const ended = new Map<string, () => void>();
  const approveOrigin = t.mock.fn(async (_owner: BrowserWindow, _origin: string, _signal: AbortSignal) => false);
  const validatePi = t.mock.fn(async (identity: Parameters<Parameters<typeof createBrowserViews>[0]['validatePi']>[0]) => sameBrowserContext(identity, scope) && ended.has(identity.path));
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
    resolvePi: (request, key) => sameBrowserContext(request, scope) ? endpoints.get(key) : undefined,
    validatePi,
    offerLink: (_owner, click) => menuChoices.push(click),
    watchPiEnd: (identity, callback) => { ended.set(identity.path, callback); return () => ended.delete(identity.path); },
    publish: (_owner, state) => states.set(state.id, state), publishFind() {}, requestOpen: (_owner, request) => onOpen?.(request), approveOrigin,
  });
  t.after(() => { browser.resetViews(); browser.dispose(); });
  async function attachPi(key = attachment, attached = true) {
    const directory = await mkdtemp(join(tmpdir(), 'wb-'));
    const path = join(directory, 'browser.sock');
    const endpoint = { path, coreId: randomUUID(), address: randomUUID(), ...(scope.taskId && { taskDirectory: { path: `/workspace/tasks/${scope.taskId}`, dev: '1', ino: '2' } }) };
    endpoints.set(key, endpoint);
    if (attached) assert.equal(browser.attachPi(owner, scope, key), true);
    else browser.registerPi(owner, scope, endpoint);
    t.after(() => rm(directory, { recursive: true, force: true }));
    await waitForSocket(key);
  }
  async function waitForSocket(key: string) {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await lstat(endpoints.get(key)!.path).then(file => file.isSocket(), () => false)) return;
      await delay(5);
    }
    throw new Error('Browser test socket did not start');
  }
  return {
    browser, scope, owner, windowState, shell, history, placement, attachment, attachPi, contents, menuChoices, approveOrigin, validatePi, waitForSocket,
    endPi: () => ended.get(endpoints.get(attachment)!.path)!(),
    reattachPi(key: string) {
      endpoints.set(key, endpoints.get(attachment)!);
      assert.equal(browser.attachPi(owner, scope, key), true);
    },
    handleOpen: (handler: typeof onOpen) => { onOpen = handler; },
    async action(action: BrowserToolAction | { action: 'session-done' | 'context-list' }, key = attachment, sessionToken?: string): Promise<{ text?: string; error?: string }> {
      const message = sessionToken ? { sessionToken, request: action } : action;
      const socket = createConnection(endpoints.get(key)!.path, () => socket.write(`${JSON.stringify(message)}\n`));
      socket.setTimeout(3000, () => socket.destroy(new Error('Browser test request timed out')));
      socket.setEncoding('utf8');
      let reply = '';
      for await (const chunk of socket) reply += chunk;
      return JSON.parse(reply);
    },
    async share() {
      await attachPi();
      const token = states.get(scope.id)?.sharePage;
      assert.ok(token);
      await browser.command(owner, scope, { action: 'share', attachment, token });
    },
    async mount(card: BrowserScope = scope) {
      await browser.command(owner, card, { action: 'mount' });
      await browser.command(owner, card, placement);
      return contents.at(-1)!;
    },
    state: (card: BrowserScope = scope) => states.get(card.id),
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
  await assert.rejects(f.open(page, { id: f.scope.id, root: f.scope.root, taskId: 'different-task' }), unavailable);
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
  contents.start('file:///not-allowed');
  await assert.rejects(f.open(before), unavailable);
  // The guard can deny the navigation before there is any loading-stop event.
  assert.equal(contents.guard('file:///not-allowed'), true);
  assert.equal(f.state()?.externalPage, undefined);
  await nextTurn();
  const recovered = f.page();
  assert.notEqual(recovered, before);
  await assert.rejects(f.open(before), unavailable);
  await f.open(recovered);
  assert.deepEqual(f.opened(), [first]);
  assert.equal(f.state()?.sharedAttachment, f.attachment);
  assert.equal(f.state()?.addressRevision, revision);
  assert.match(f.state()?.error ?? '', /only opens HTTP/);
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
  assert.equal(contents.guard('file:///not-allowed', 'will-redirect'), true);
  await nextTurn();
  assert.equal(f.state()?.externalPage, undefined); // The refused redirect is still draining.
  contents.stopLoading();
  const recovered = f.page();

  contents.start('file:///not-allowed');
  assert.equal(contents.guard('file:///not-allowed'), true);
  await f.browser.command(f.owner, f.scope, { action: 'reload' });
  assert.equal(contents.guard(second, 'will-redirect'), false); // A late redirect must not settle or revoke the replacement.
  assert.equal(f.state()?.sharedAttachment, f.attachment);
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
  contents.emit('did-navigate-in-page', {}, second, true, 9, 9); // Stale frame.
  assert.equal(f.state()?.sharedAttachment, f.attachment);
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

test('a normal main-frame link revokes synchronously, cancels a wait and proceeds; Pi open still cannot cross origins', async t => {
  const f = fixture(t);
  const contents = await f.mount();
  contents.load(first);
  await f.share();
  const { cardId } = JSON.parse((await f.action({ action: 'list' })).text!).cards[0];
  assert.match((await f.action({ action: 'open', cardId, url: second })).error!, /Pi may only open URLs/);
  let onProbe!: () => void;
  let finishProbe!: (result: { value: boolean }) => void;
  const probing = new Promise<void>(resolve => { onProbe = resolve; });
  const probe = new Promise<{ value: boolean }>(resolve => { finishProbe = resolve; });
  t.mock.method(contents, 'executeJavaScriptInIsolatedWorld', (_world: number, scripts: { code: string }[]) => {
    if (!scripts[0].code.includes('workspaceBrowserPointer?.clear')) { onProbe(); return probe; }
    return Promise.resolve({ value: false });
  });
  const wait = f.action({ action: 'wait', cardId, until: { kind: 'text-present', text: 'Not here' }, timeoutMs: 2000 });
  await probing;
  assert.equal(contents.guard(second, 'will-frame-navigate', false), false);
  assert.equal(f.state()?.sharedAttachment, f.attachment);
  contents.start(second);
  assert.equal(contents.guard(second), false);
  assert.equal(f.state()?.sharedAttachment, undefined);
  assert.equal(contents.getURL(), first);
  assert.match((await wait).error!, /navigated|no longer has browser access/);
  assert.match((await f.action({ action: 'snapshot', cardId })).error!, /not shared/);
  contents.load(second);
  finishProbe({ value: false });
  assert.equal(f.state()?.url, second);
});

test('a discovered General Pi opens its first Browser without an attachment or visible geometry', async t => {
  const f = fixture(t, true);
  f.windowState.focused = f.windowState.visible = false;
  await f.attachPi(f.attachment, false);
  const requested = new Promise<BrowserOpenRequest>(resolve => f.handleOpen(resolve));
  const open = f.action({ action: 'open', url: second });
  const card = await requested;
  assert.ok('deadline' in card && card.deadline > Date.now());
  assert.equal(card.workspaceTabId, f.scope.workspaceTabId);
  await f.browser.command(f.owner, card, { action: 'mount', openRequest: true });
  const [view] = f.contents;
  assert.match((await open).text!, /Browser cardId:/);
  assert.equal(view.getURL(), second);
  assert.equal(f.state(card)?.shared, true);
  assert.equal(f.state(card)?.sharedAttachment, undefined);
  assert.equal(f.approveOrigin.mock.callCount(), 0);
  const [{ cardId, url }] = JSON.parse((await f.action({ action: 'list' })).text!).cards;
  assert.equal(url, second);
  assert.match((await f.action({ action: 'open', url: 'https://other.example/second' })).error!, /only open URLs on the shared origin/);
  await f.browser.command(f.owner, card, { action: 'unmount' });
  assert.match((await f.action({ action: 'snapshot', cardId })).error!, /not shared/);
  assert.deepEqual(JSON.parse((await f.action({ action: 'list' })).text!), { cards: [] });
});

test('hide and detach keep a live grant, not the attachment ability to share; launch exit revokes it', async t => {
  const f = fixture(t);
  const view = await f.mount();
  view.load(first);
  await f.share();
  const list = async () => JSON.parse((await f.action({ action: 'list' })).text!).cards;
  const [before] = await list();
  await f.browser.command(f.owner, f.scope, { action: 'place', bounds: null });
  f.browser.detachPi(f.attachment);
  assert.equal(f.state()?.shared, true);
  assert.equal(f.state()?.sharedAttachment, undefined);
  assert.deepEqual(await list(), [before]);
  const execute = t.mock.method(view, 'executeJavaScriptInIsolatedWorld', async () => ({ value: true }));
  assert.match((await f.action({ action: 'wait', cardId: before.cardId, until: { kind: 'text-present', text: 'fixture' }, timeoutMs: 200 })).text!, /matched/);
  assert.equal(execute.mock.callCount(), 1);
  const next = { ...f.scope, id: randomUUID() };
  (await f.mount(next)).load(first);
  await assert.rejects(f.browser.command(f.owner, next, { action: 'share', attachment: f.attachment, token: f.state(next)!.sharePage! }), /channel is unavailable/);
  const fresh = randomUUID();
  f.reattachPi(fresh);
  assert.equal(f.state()?.sharedAttachment, fresh);
  assert.deepEqual(await list(), [before]);
  f.browser.detachPi(fresh);
  f.endPi();
  assert.equal(f.state()?.shared, undefined);
  await assert.rejects(f.action({ action: 'list' }), { code: 'ENOENT' });
});

test('a background external open cannot load before approval; closing the mounted card cancels approval', async t => {
  const f = fixture(t);
  await f.attachPi(f.attachment, false);
  const requested = new Promise<BrowserOpenRequest>(resolve => f.handleOpen(resolve));
  let requestedApproval!: (signal: AbortSignal) => void;
  const approval = new Promise<AbortSignal>(resolve => { requestedApproval = resolve; });
  f.approveOrigin.mock.mockImplementation(async (_owner, _origin, signal) => {
    requestedApproval(signal);
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    return true; // A late approval must no longer grant or load anything.
  });
  const open = f.action({ action: 'open', url: first });
  const card = await requested;
  await f.browser.command(f.owner, card, { action: 'mount', openRequest: true });
  const signal = await approval;
  assert.equal(f.contents[0].getURL(), 'about:blank');
  await f.browser.command(f.owner, card, { action: 'unmount' });
  assert.equal(signal.aborted, true);
  assert.match((await open).error!, /no longer available/);
  assert.equal(f.contents[0].getURL(), 'about:blank');
  assert.deepEqual(JSON.parse((await f.action({ action: 'list' })).text!), { cards: [] });
});

test('task invalidation revokes existing grants and fences a late approval recheck before the network', async t => {
  const f = fixture(t);
  const source = await f.mount();
  source.load(second);
  await f.share();
  const secondPi = randomUUID();
  await f.attachPi(secondPi, false);
  f.approveOrigin.mock.mockImplementation(async () => true);
  let validating!: () => void;
  let finish!: (value: boolean) => void;
  const entered = new Promise<void>(resolve => { validating = resolve; });
  // Hold the validation performed after approval. Even a previously positive
  // provider result cannot reopen the task or authorize a load on return.
  const requested = new Promise<BrowserOpenRequest>(resolve => f.handleOpen(resolve));
  const open = f.action({ action: 'open', url: first }, secondPi);
  const outcome = assert.rejects(open, SyntaxError); // Task invalidation closes the old listener.
  const card = await requested;
  f.validatePi.mock.mockImplementationOnce(async () => {
    validating();
    return new Promise<boolean>(resolve => { finish = resolve; });
  });
  await f.browser.command(f.owner, card, { action: 'mount', openRequest: true });
  await entered;
  assert.equal(f.approveOrigin.mock.callCount(), 1);
  const signal = f.approveOrigin.mock.calls[0].arguments[2];
  assert.equal(f.state()?.shared, true);
  try {
    f.browser.invalidateTaskScope(f.scope.root, f.scope.taskId!, undefined);
    assert.equal(signal.aborted, true);
    assert.equal(f.state()?.shared, undefined);
    assert.equal(f.state(card)?.shared, undefined);
    await outcome;
  } finally { finish(true); }
  await nextTurn();
  assert.equal(f.contents.at(-1)?.getURL(), 'about:blank');
  assert.equal(f.state(card)?.shared, undefined);
});

test('unarchiving a task does not restore a grant, and replacement at its old path revokes a new grant', async t => {
  const f = fixture(t);
  (await f.mount()).load(first);
  await f.share();
  const [original] = JSON.parse((await f.action({ action: 'list' })).text!).cards;
  f.browser.invalidateTaskScope(f.scope.root, f.scope.taskId!, undefined);
  assert.equal(f.state()?.shared, undefined);
  await assert.rejects(f.action({ action: 'list' }), { code: 'ENOENT' });

  const fresh = randomUUID();
  f.reattachPi(fresh); // The same scope has become eligible again.
  await f.waitForSocket(fresh);
  assert.deepEqual(JSON.parse((await f.action({ action: 'list' }, fresh)).text!), { cards: [] });
  assert.match((await f.action({ action: 'snapshot', cardId: original.cardId }, fresh)).error!, /not shared/);
  await f.browser.command(f.owner, f.scope, { action: 'share', attachment: fresh, token: f.state()!.sharePage! });
  f.browser.invalidateTaskScope(f.scope.root, f.scope.taskId!, { path: `/workspace/tasks/${f.scope.taskId}`, dev: '1', ino: '3' });
  assert.equal(f.state()?.shared, undefined);
  await assert.rejects(f.action({ action: 'list' }, fresh), { code: 'ENOENT' });
});

test('context grants contain only current IDs and origins for this exact Pi and never claim tool ownership', async t => {
  const f = fixture(t);
  const guest = await f.mount();
  const title = 'SYNTHETIC TITLE SECRET';
  guest.getTitle = () => title;
  guest.load(first);
  await f.share();
  const otherPi = randomUUID();
  const otherCard = { ...f.scope, id: randomUUID() };
  (await f.mount(otherCard)).load(second);
  await f.attachPi(otherPi);
  await f.browser.command(f.owner, otherCard, { action: 'share', attachment: otherPi, token: f.state(otherCard)!.sharePage! });
  const token = randomUUID();
  const context = (key = f.attachment, sessionToken = token) => f.action({ action: 'context-list' }, key, sessionToken);
  const result = await context();
  const [card] = JSON.parse(result.text!).cards;
  assert.deepEqual(JSON.parse(result.text!), { cards: [{ cardId: card.cardId, origin: 'https://example.test' }] });
  assert.ok(!result.text!.includes(title));
  assert.equal(JSON.parse((await context(otherPi)).text!).cards[0].origin, 'http://127.0.0.1:3000');
  assert.deepEqual(JSON.parse((await f.action({ action: 'list' })).text!), { cards: [{ cardId: card.cardId, url: first, title }] },
    'A context-only token must not lock out a legacy tool call or change its result');
  assert.deepEqual(JSON.parse((await context()).text!), { cards: [] }, 'A different conversation is not superseded by a context read');
  await f.action({ action: 'list' }, f.attachment, token); // Normal tools can take ownership.
  let begin!: () => void;
  let release!: () => void;
  const started = new Promise<void>(resolve => { begin = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  f.validatePi.mock.mockImplementationOnce(async () => { begin(); await held; return true; });
  const pending = context();
  await started;
  try { await f.browser.command(f.owner, f.scope, { action: 'stop' }); }
  finally { release(); }
  assert.deepEqual(JSON.parse((await pending).text!), { cards: [] }, 'An in-flight read sees revocation before projecting metadata');
});

test('reset preserves tombstones, in-flight drain and explicit card IDs for the same live launch', async t => {
  const f = fixture(t);
  const view = await f.mount();
  view.load(first);
  await f.share();
  const another = { ...f.scope, id: randomUUID() };
  (await f.mount(another)).load(first);
  await f.browser.command(f.owner, another, { action: 'share', attachment: f.attachment, token: f.state(another)!.sharePage! });
  const retired = randomUUID(), current = randomUUID();
  const cards = JSON.parse((await f.action({ action: 'list' }, f.attachment, retired)).text!).cards;
  assert.equal(cards.length, 2);
  await f.action({ action: 'session-done' }, f.attachment, retired);
  let entered!: () => void;
  let finish!: (value: { value: boolean }) => void;
  const probing = new Promise<void>(resolve => { entered = resolve; });
  t.mock.method(view, 'executeJavaScriptInIsolatedWorld', async (_world?: number, _scripts?: unknown) => ({ value: false })).mock.mockImplementationOnce(async () => {
    entered();
    return new Promise<{ value: boolean }>(resolve => { finish = resolve; });
  });
  const old = f.action({ action: 'wait', cardId: cards[0].cardId, until: { kind: 'text-present', text: 'fixture' }, timeoutMs: 2000 }, f.attachment, current);
  const oldSocket = assert.rejects(old, SyntaxError);
  await probing;
  try {
    f.browser.resetViews();
    await oldSocket;
    await assert.rejects(f.action({ action: 'list' }), { code: 'ENOENT' });
    const fresh = randomUUID();
    f.reattachPi(fresh);
    await f.waitForSocket(fresh);
    assert.match((await f.action({ action: 'list' }, fresh, retired)).error!, /session ended/);
    const validations = f.validatePi.mock.callCount();
    for (const token of [retired, current, randomUUID()]) {
      assert.deepEqual(JSON.parse((await f.action({ action: 'context-list' }, fresh, token)).text!), { cards: [] });
    }
    assert.equal(f.validatePi.mock.callCount(), validations, 'Context probes do not wait, authorize, or admit a token while draining');
    let replied = false;
    const waiting = f.action({ action: 'list' }, fresh, current).then(reply => { replied = true; return reply; });
    await delay(25);
    assert.equal(replied, false, 'Even the same token waits for its pre-reset submitted work');
    finish({ value: false });
    assert.deepEqual(JSON.parse((await waiting).text!), { cards: [] }, 'Grants themselves are never resumed');
    (await f.mount()).load(first);
    await f.browser.command(f.owner, f.scope, { action: 'share', attachment: fresh, token: f.state()!.sharePage! });
    assert.match((await f.action({ action: 'snapshot' }, fresh, current)).error!, /Specify cardId/);
  } finally { finish({ value: false }); }
});

test('queued Pi placement confirmation is scoped and expires immediately when its session ends', async t => {
  const f = fixture(t);
  await f.attachPi();
  const token = randomUUID();
  const requested = new Promise<BrowserOpenRequest>(resolve => f.handleOpen(resolve));
  const open = f.action({ action: 'open', url: second }, f.attachment, token);
  const card = await requested;
  const confirm = (scope = card) => f.browser.confirmPlacement(f.owner, f.scope.root, scope);
  assert.equal(confirm(), true);
  assert.equal(confirm({ ...card, id: randomUUID() }), false);
  assert.equal(confirm({ ...card, taskId: 'other-task', workspaceTabId: undefined }), false);
  assert.throws(() => f.browser.confirmPlacement(f.owner, '/other-workspace', card), /Invalid browser scope/);
  const otherOwner: BrowserWindow = Object.create(f.owner);
  assert.equal(f.browser.confirmPlacement(otherOwner, f.scope.root, card), false);
  await f.action({ action: 'session-done' }, f.attachment, token);
  assert.match((await open).error!, /no longer available/);
  assert.ok('deadline' in card && Date.now() < card.deadline);
  assert.equal(confirm(), false, 'A cancelled request cannot be adopted even if the Pi is live');
  await assert.rejects(f.browser.command(f.owner, card, { action: 'mount', openRequest: true }), /no longer available/);
  assert.equal(f.contents.length, 0);
});

test('Pi initial open prevents a cross-origin redirect and never reports a usable card ID', async t => {
  const f = fixture(t);
  const final = 'http://127.0.0.1:3001/final';
  let card: BrowserOpenRequest | undefined;
  f.handleOpen(request => {
    card = request;
    void f.browser.command(f.owner, request, { action: 'mount', openRequest: true });
    const contents = f.contents.at(-1)!;
    t.mock.method(contents, 'loadURL', async (url: string) => {
      contents.beginLoad(url);
      assert.equal(contents.guard(`${second}?same-origin`, 'will-redirect'), false);
      assert.equal(contents.guard(final, 'will-redirect'), true);
      contents.stopLoading();
    });
    void f.browser.command(f.owner, request, f.placement);
  });
  await f.attachPi();
  const reply = await f.action({ action: 'open', url: second });
  assert.match(reply.error!, /redirects to another origin/);
  assert.equal(reply.text, undefined);
  assert.equal(f.state(card)?.url, '');
  assert.equal(f.state(card)?.sharedAttachment, undefined);
  assert.deepEqual(JSON.parse((await f.action({ action: 'list' })).text!), { cards: [] });
});

test('an existing Pi open blocks only its own redirect; a later human redirect proceeds unshared', async t => {
  const f = fixture(t);
  const contents = await f.mount();
  contents.load(first);
  await f.share();
  const { cardId } = JSON.parse((await f.action({ action: 'list' })).text!).cards[0];
  const requested = 'https://example.test/redirect';
  t.mock.method(contents, 'loadURL', async (url: string) => {
    assert.equal(contents.guard(second, 'will-redirect'), false, 'a stale redirect before this command starts has no fence');
    assert.equal(f.state()?.sharedAttachment, f.attachment);
    contents.beginLoad(url);
    assert.equal(contents.guard(second, 'will-redirect', false), false, 'subframes do not inherit the fence');
    assert.equal(contents.guard(second, 'will-redirect'), true);
    contents.stopLoading();
    throw new Error('ERR_ABORTED');
  });
  assert.match((await f.action({ action: 'open', cardId, url: requested })).error!, /redirects to another origin/);
  assert.equal(f.state()?.sharedAttachment, f.attachment);
  assert.equal(contents.getURL(), first);

  const initiator = contents.mainFrame;
  contents.start(requested, { initiator });
  assert.equal(contents.guard(second, 'will-redirect', true, initiator), false);
  assert.equal(f.state()?.sharedAttachment, undefined);
  assert.equal(contents.getURL(), first, 'revoked before the new origin commits');
  contents.load(second);
  assert.equal(f.state()?.url, second);
});

test('a human replacement with the same URL does not acquire a pending Pi redirect fence', async t => {
  const f = fixture(t);
  const contents = await f.mount();
  contents.load(first);
  await f.share();
  const requested = 'https://example.test/redirect';
  t.mock.method(contents, 'loadURL', async (url: string) => {
    const initiator = contents.mainFrame;
    contents.start(url, { initiator });
    assert.equal(contents.guard(second, 'will-redirect', true, initiator), false);
    assert.equal(f.state()?.sharedAttachment, undefined);
    contents.load(second);
  });
  assert.match((await f.action({ action: 'open', url: requested })).error!, /replaced or cancelled/);
  assert.equal(f.state()?.url, second);
});

test('modified links share only a settled document in their General Pi scope and preserve explicit IDs', async t => {
  const f = fixture(t, true);
  (await f.mount()).load(first);
  await f.share();
  const card = { ...f.scope, id: randomUUID() };
  const contents = await f.mount(card);
  const target = `${first}/redirected`;
  t.mock.method(contents, 'loadURL', async (url: string) => {
    contents.beginLoad(url);
    assert.equal(contents.guard(second, 'will-redirect', false), false);
    assert.equal(contents.guard(target, 'will-redirect'), false);
    contents.commit(target);
    contents.finishLoad();
  });
  await f.browser.command(f.owner, card, { action: 'follow-link', url: first, attachments: [f.attachment] });
  assert.equal(f.state(card)?.sharedAttachment, undefined);
  contents.stopLoading();
  await nextTurn(); // The settled shortcut still has to validate the live launch.
  assert.equal(f.state(card)?.sharedAttachment, f.attachment);
  const { cards } = JSON.parse((await f.action({ action: 'list' })).text!);
  assert.deepEqual(cards.map(({ url }: { url: string }) => url), [first, target]);
  await f.browser.command(f.owner, card, { action: 'stop' });
  assert.match((await f.action({ action: 'snapshot' })).error!, /Specify cardId/);

  const spoof = { root: card.root, taskId: f.scope.workspaceTabId!, id: randomUUID() };
  await f.mount(spoof);
  await f.browser.command(f.owner, spoof, { action: 'follow-link', url: first, attachments: [f.attachment] });
  assert.equal(f.state(spoof)?.url, first);
  assert.equal(f.state(spoof)?.sharedAttachment, undefined);
  assert.throws(() => readBrowserRequest(card.root, { ...card, taskId: spoof.taskId }, { action: 'mount' }), /Invalid browser scope/);
  assert.throws(() => readBrowserRequest(card.root, { ...card, workspaceTabId: 'not-a-tab' }, { action: 'mount' }), /Invalid browser scope/);
});

test('modified links stay unshared on cross-origin-and-back redirects, replacements and detached Pi', async t => {
  const f = fixture(t);
  await f.attachPi();
  const open = async (duringLoad: (contents: FakeContents) => void) => {
    const card = { ...f.scope, id: randomUUID() };
    const contents = await f.mount(card);
    t.mock.method(contents, 'loadURL', async (url: string) => {
      contents.beginLoad(url);
      duringLoad(contents);
      contents.commit(first);
      contents.finishLoad();
      contents.stopLoading();
    });
    await f.browser.command(f.owner, card, { action: 'follow-link', url: first, attachments: [f.attachment] });
    assert.equal(f.state(card)?.url, first);
    assert.equal(f.state(card)?.sharedAttachment, undefined);
  };
  await open(contents => {
    assert.equal(contents.guard(second, 'will-redirect'), false);
    assert.equal(contents.guard(first, 'will-redirect'), false);
  });
  await open(contents => contents.start(`${first}?replaced`));
  await open(() => f.browser.detachPi(f.attachment));
});

test('modified-link chooser binds its candidates and document and never auto-picks after a detach', async t => {
  const f = fixture(t);
  const other = randomUUID();
  await f.attachPi();
  await f.attachPi(other);
  const contents = await f.mount();
  await f.browser.command(f.owner, f.scope, { action: 'follow-link', url: first, attachments: [f.attachment, other] });
  const choice = f.state()?.linkChoice;
  assert.ok(choice);
  assert.deepEqual(choice.attachments, [f.attachment, other]);
  assert.equal(f.state()?.sharedAttachment, undefined);
  f.browser.detachPi(other);
  const choose = (attachment: string) => f.browser.command(f.owner, f.scope, { action: 'choose-link-pi', token: choice.token, attachment });
  await assert.rejects(choose(other), /no longer available/);
  await assert.rejects(choose(randomUUID()), /no longer available/);
  assert.equal(f.state()?.sharedAttachment, undefined);
  // The chooser's own overlay temporarily hides the same verified document.
  await f.browser.command(f.owner, f.scope, { action: 'place', bounds: null, sharePicker: true });
  await choose(f.attachment);
  assert.equal(f.state()?.sharedAttachment, f.attachment);
  await assert.rejects(choose(f.attachment), /no longer available/);

  const next = { ...f.scope, id: randomUUID() };
  await f.attachPi(other);
  const newContents = await f.mount(next);
  await f.browser.command(f.owner, next, { action: 'follow-link', url: first, attachments: [f.attachment, other] });
  const token = f.state(next)?.linkChoice?.token;
  assert.ok(token);
  newContents.start(`${first}-changed`, { inPage: true });
  newContents.commit(`${first}-changed`, true);
  await assert.rejects(f.browser.command(f.owner, next, { action: 'choose-link-pi', attachment: f.attachment, token }), /no longer available/);
  assert.equal(contents.getURL(), first);
});

test('toolbar share revalidates the live launch, view, attachment and ticket after an asynchronous lookup', async t => {
  for (const change of ['not-live', 'detach', 'replace-page', 'replace-view'] as const) {
    await t.test(change, async t => {
      const f = fixture(t);
      const view = await f.mount();
      view.load(first);
      await f.attachPi();
      const ticket = f.state()!.sharePage!;
      let entered!: () => void;
      let release!: (value: boolean) => void;
      const started = new Promise<void>(resolve => { entered = resolve; });
      f.validatePi.mock.mockImplementationOnce(async () => {
        entered();
        return new Promise<boolean>(resolve => { release = resolve; });
      });
      const result = assert.rejects(f.browser.command(f.owner, f.scope, { action: 'share', attachment: f.attachment, token: ticket }), /no longer available/);
      await started;
      try {
        if (change === 'detach') f.browser.detachPi(f.attachment);
        if (change === 'replace-page') view.load(first); // Same URL, different document and ticket.
        if (change === 'replace-view') await f.browser.clearData(f.scope.root); // Same module ID, different native view.
      } finally { release(change !== 'not-live'); }
      await result;
      assert.deepEqual(JSON.parse((await f.action({ action: 'list' })).text!), { cards: [] });
    });
  }
});

test('a single-recipient shortcut never grants on a changed source after live validation returns', async t => {
  const f = fixture(t);
  const view = await f.mount();
  await f.attachPi();
  let entered!: () => void;
  let release!: (value: boolean) => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  f.validatePi.mock.mockImplementationOnce(async () => {
    entered();
    return new Promise<boolean>(resolve => { release = resolve; });
  });
  await f.browser.command(f.owner, f.scope, { action: 'follow-link', url: first, attachments: [f.attachment] });
  await started;
  try { view.load(`${first}-replacement`); }
  finally { release(true); }
  await nextTurn();
  assert.equal(f.state()?.shared, undefined);
  assert.deepEqual(JSON.parse((await f.action({ action: 'list' })).text!), { cards: [] });
});

test('chooser rechecks expiration inline after validation, including a covering Pi picker', async t => {
  const f = fixture(t);
  const other = randomUUID();
  await f.attachPi();
  await f.attachPi(other);
  await f.mount();
  const clock = t.mock.method(Date, 'now', () => 20_000);
  await f.browser.command(f.owner, f.scope, { action: 'follow-link', url: first, attachments: [f.attachment, other] });
  const choice = f.state()?.linkChoice;
  assert.ok(choice);
  await f.browser.command(f.owner, f.scope, { action: 'place', bounds: null, sharePicker: true });
  let entered!: () => void;
  let release!: (value: boolean) => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  f.validatePi.mock.mockImplementationOnce(async () => {
    entered();
    return new Promise<boolean>(resolve => { release = resolve; });
  });
  const chosen = assert.rejects(f.browser.command(f.owner, f.scope, { action: 'choose-link-pi', attachment: f.attachment, token: choice.token }), /no longer available/);
  await started;
  clock.mock.mockImplementation(() => 50_001);
  release(true);
  await chosen;
  assert.equal(f.state()?.linkChoice, undefined, 'Expiry during validation must also dismiss the published chooser');
  assert.equal(f.state()?.shared, undefined);
  assert.deepEqual(JSON.parse((await f.action({ action: 'list' })).text!), { cards: [] });
});

test('chooser expiry restores normal sharing without clearing a newer chooser or granting automatically', async t => {
  const f = fixture(t);
  const other = randomUUID();
  await f.attachPi();
  await f.attachPi(other);
  await f.mount();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const open = () => f.browser.command(f.owner, f.scope, { action: 'follow-link', url: first, attachments: [f.attachment, other] });
  await open();
  const old = f.state()?.linkChoice?.token;
  assert.ok(old);
  t.mock.timers.tick(15_000);
  await f.browser.clearData(f.scope.root);
  await open();
  const current = f.state()?.linkChoice?.token;
  assert.ok(current && current !== old);
  t.mock.timers.tick(15_000);
  await assert.rejects(f.browser.command(f.owner, f.scope, { action: 'choose-link-pi', token: old, attachment: f.attachment }), /no longer available/);
  assert.equal(f.state()?.linkChoice?.token, current);
  t.mock.timers.tick(15_000);
  assert.equal(f.state()?.linkChoice, undefined, 'Host republishes when the chooser expires, even without browser input');
  assert.deepEqual(JSON.parse((await f.action({ action: 'list' })).text!), { cards: [] });
  await f.browser.command(f.owner, f.scope, { action: 'share', attachment: other, token: f.state()!.sharePage! });
  assert.equal(f.state()?.sharedAttachment, other);
});

test('guest click reports require one spatially matched input pair from the live main document', () => {
  const contents = Object.assign(new EventEmitter(), { ipc: new EventEmitter(), mainFrame: {}, isDestroyed: () => false, getZoomFactor: () => 1.5 });
  const click = 'workspace:browser-guest-link';
  const opened: string[] = [];
  let token: string | undefined = 'document-1';
  installBrowserGuestLinks(contents as unknown as WebContents, () => token ? { token, url: first } : undefined, url => opened.push(url));
  const actual = { sender: contents, senderFrame: contents.mainFrame };
  const report = { page: first, url: second, key: 'control', downX: 20, downY: 40, x: 24, y: 40 };
  function pair() {
    contents.emit('before-mouse-event', {}, { type: 'mouseDown', button: 'left', x: 30, y: 60 });
    contents.emit('before-mouse-event', {}, { type: 'mouseUp', button: 'left', x: 36, y: 60 });
  }
  contents.ipc.emit(click, actual, report); // No native gesture.
  pair();
  contents.ipc.emit(click, { ...actual, senderFrame: {} }, report);
  contents.ipc.emit(click, { ...actual, sender: {} }, report);
  assert.deepEqual(opened, []);
  contents.ipc.emit(click, actual, report);
  contents.ipc.emit(click, actual, report); // One shot.
  pair();
  token = 'document-2'; // Same URL, different settled document.
  contents.ipc.emit(click, actual, report);
  pair();
  contents.ipc.emit(click, actual, { ...report, x: 84 });
  contents.ipc.emit(click, actual, report); // A rejected report consumes the pair, too.
  pair();
  token = undefined; // Focus or placement lost before delivery.
  contents.ipc.emit(click, actual, report);
  assert.deepEqual(opened, [second]);
});

test('native guest link menu only opens unshared and rejects stale source tokens', async t => {
  const f = fixture(t);
  const contents = await f.mount();
  const requests: BrowserOpenRequest[] = [];
  f.handleOpen(request => requests.push(request));
  contents.load(first);
  contents.emit('context-menu', {}, { linkURL: 'javascript:alert(1)' });
  assert.equal(f.menuChoices.length, 0);
  contents.emit('context-menu', {}, { linkURL: second });
  assert.equal(f.menuChoices.length, 1);
  assert.equal(requests.length, 0);
  contents.load(first);
  f.menuChoices[0]();
  assert.equal(requests.length, 0);
  contents.emit('context-menu', {}, { linkURL: second });
  f.menuChoices[1]();
  const [request] = requests;
  assert.ok(request && 'link' in request);
  assert.equal(sameBrowserContext(request, f.scope), true);
  assert.notEqual(request.id, f.scope.id);
  assert.deepEqual(request.link, { url: second, sourceId: f.scope.id });
  assert.equal('attachments' in request, false);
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
