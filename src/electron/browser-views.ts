import { randomUUID } from 'node:crypto';
import type { BrowserWindow, Rectangle, Session, WebContentsView } from 'electron';
import { browserAddress, browserFindTextLimit, browserPopupBarHeight, browserUrl, isLocalBrowserUrl, type BrowserBounds, type BrowserCardAction, type BrowserCommand, type BrowserFindEvent, type BrowserOpenRequest, type BrowserPopupCommand, type BrowserScope, type BrowserState } from '../shared/browser';
import { isTerminalKey } from '../shared/desktop-api';
import { automateBrowser, clearBrowserPointer, type BrowserAutomationState } from './browser-automation';
import { createBrowserChannels, type BrowserPiEndpoint } from './browser-bridge';
import { browserDiagnosticsWindowMs, readBrowserDiagnostics } from './browser-diagnostics';
import { createBrowserFind } from './browser-find';
import type { createBrowserHistoryStore } from './browser-history';
import { createBrowserPopups, lockPrivateBrowserSurface, privateBrowserPreferences } from './browser-popups';
import { createBrowserSessions, type BrowserSessionWork } from './browser-sessions';

type BrowserView = ReturnType<typeof createBrowserView>;
type BrowserEntry = { scope: BrowserScope; owner: BrowserWindow; view: BrowserView; placement?: Extract<BrowserCommand, { action: 'place' }> };
type BrowserTask = Omit<BrowserScope, 'id'>;
type AgentView = BrowserTask & { owner: BrowserWindow; attachment: string };
type ResolvePi = (scope: BrowserTask, attachment: string) => BrowserPiEndpoint | undefined;
type ResolvePiPath = (scope: BrowserTask, attachment: string) => string | undefined;
type AgentChannel = { explicitCardId: boolean; sessions: ReturnType<typeof createBrowserSessions> };
const sameTask = (a: BrowserTask, b: BrowserTask) => a.root === b.root && a.taskId === b.taskId;
const unavailableExternalPage = 'This Browser page is no longer available. Check the address and try again.';
const popupCardKey = ({ root, taskId, id }: BrowserScope) => JSON.stringify([root, taskId, id]);
const privateCard = 'This private Browser card cannot be shared with Pi.';
const popupUnavailable = 'The private popup is no longer available. Check the source page and try again.';
const foreground = (owner: BrowserWindow) => !owner.isDestroyed() && owner.isVisible() && !owner.isMinimized() && owner.isFocused();
const blankState = (id: string): BrowserState => ({ id, url: '', addressRevision: 0, title: '', loading: false, canGoBack: false, canGoForward: false });

function readBrowserScope(root: string | undefined, scope: unknown): BrowserScope {
  const { root: requestedRoot, id, taskId } = (scope ?? {}) as Record<string, unknown>;
  if (!root || requestedRoot !== root || !isTerminalKey(id) || typeof taskId !== 'string' || !taskId || taskId.length > 512) {
    throw new Error('Invalid browser scope.');
  }
  return { root, id, taskId };
}

function readBounds(value: unknown): BrowserBounds | null | undefined {
  if (value === null) return null;
  const { x, y, width, height } = (value ?? {}) as Partial<BrowserBounds>;
  if ([x, y, width, height].every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 32_768)) {
    return { x: x!, y: y!, width: width!, height: height! };
  }
}

export function readBrowserRequest(root: string | undefined, scope: unknown, input: unknown): [BrowserScope, BrowserCommand] {
  const key = readBrowserScope(root, scope);
  const { action, bounds, attachment, url, session, token, text, forward, fromGuest, restorePageFocus } = (input ?? {}) as Record<string, unknown>;
  if (action === 'mount' || action === 'unmount' || action === 'back' || action === 'forward' || action === 'reload' || action === 'cancel' || action === 'stop') return [key, { action }];
  if (action === 'share' && isTerminalKey(attachment)) return [key, { action, attachment }];
  if (isTerminalKey(session)) {
    if (action === 'find-open' && typeof fromGuest === 'boolean') return [key, { action, session, fromGuest }];
    if (action === 'find-close' && typeof restorePageFocus === 'boolean') return [key, { action, session, restorePageFocus }];
    if (action === 'find-query' && isTerminalKey(token) && typeof text === 'string' && text.length <= browserFindTextLimit) return [key, { action, session, token, text }];
    if (action === 'find-step' && isTerminalKey(token) && typeof forward === 'boolean') return [key, { action, session, token, forward }];
  }
  if ((action === 'navigate' || action === 'restore') && typeof url === 'string' && url.length <= 2048) return [key, { action, url }];
  if (action === 'place') {
    const parsed = readBounds(bounds);
    if (parsed !== undefined) return [key, { action, bounds: parsed }];
  }
  throw new Error('Invalid browser command.');
}

export function createBrowserViews({ View, profile, popupProfiles, openExternal, resolvePi, watchPiEnd, publish, publishFind, requestOpen, approveOrigin, history, historyChanged }: {
  View: typeof WebContentsView;
  profile(root: string): Session;
  popupProfiles?: { acquire(root: string): Session; retire(root: string): () => Promise<void> };
  openExternal(url: string): Promise<void>;
  history: ReturnType<typeof createBrowserHistoryStore>;
  historyChanged(root: string): void;
  resolvePi: ResolvePi;
  watchPiEnd(endpoint: BrowserPiEndpoint, ended: () => void): () => void;
  publish(owner: BrowserWindow, state: BrowserState): void;
  publishFind(owner: BrowserWindow, event: BrowserFindEvent): void;
  requestOpen(owner: BrowserWindow, request: BrowserOpenRequest): void;
  approveOrigin(owner: BrowserWindow, origin: string, signal: AbortSignal): Promise<boolean>;
}) {
  const views = new Map<string, BrowserEntry>();
  const pending = new Map<string, (view?: BrowserView) => void>();
  const opening = new Map<string, { root: string; attachment: string; controller: AbortController }>();
  const clearing = new Set<string>();
  // Retain isolation even if a layout move or workspace switch remounts this ID.
  const privateCards = new Set<string>();
  const closingViews = new Map<string, Set<Promise<void>>>();
  function closeView(root: string, view: BrowserView) {
    const closing = closingViews.get(root) ?? new Set<Promise<void>>();
    const done = view.whenDestroyed();
    closingViews.set(root, closing);
    closing.add(done);
    void done.then(() => {
      closing.delete(done);
      if (!closing.size) closingViews.delete(root);
    });
    view.close();
  }
  const resolvePath: ResolvePiPath = (scope, attachment) => resolvePi(scope, attachment)?.path;

  function makeView(owner: BrowserWindow, scope: BrowserScope, isolated = privateCards.has(popupCardKey(scope))) {
    const regular = profile(scope.root);
    const session = isolated ? popupProfiles?.acquire(scope.root) : regular;
    if (!session || (isolated && session === regular)) throw new Error(popupUnavailable);
    const surface = new View({ webPreferences: isolated ? { ...privateBrowserPreferences, session } : {
      session, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, devTools: false, disableDialogs: true,
    } });
    return createBrowserView(surface, owner, scope, resolvePath, (state) => publish(owner, state), (event) => publishFind(owner, event), (url) => {
      if (isolated || clearing.has(scope.root)) return;
      void history.record(scope.root, url).then((stored) => {
        if (stored) historyChanged(scope.root);
      }).catch(() => console.error('Could not save Browser history.'));
    }, isolated ? { View, session } : undefined, Boolean(popupProfiles));
  }

  async function clearHistory(root: string) {
    // Also fence loads which started before clear but have not enqueued a write yet.
    for (const entry of views.values()) if (entry.scope.root === root) entry.view.discardVisit();
    await history.clear(root);
    historyChanged(root);
  }

  function revokeAttachment(attachment: string) {
    for (const entry of opening.values()) if (entry.attachment === attachment) entry.controller.abort();
    for (const { view } of views.values()) view.detachPi(attachment);
  }

  function sharedCards(channel: string, owner: BrowserWindow, task: BrowserTask, attachments?: ReadonlySet<string>) {
    return [...views.values()].flatMap((entry) => {
      if (entry.owner !== owner || !sameTask(entry.scope, task)) return [];
      const card = entry.view.sharedCard(channel, attachments);
      return card ? [{ view: entry.view, card }] : [];
    });
  }

  const channels = createBrowserChannels<AgentView, AgentChannel>(() => ({ explicitCardId: false, sessions: createBrowserSessions() }),
    async (identity, clients, state, action, socket, sessionToken) => {
      const { path: channel, coreId, address } = identity;
      function getSource() {
        const lives = clients.filter((client) => {
          if (client.owner.isDestroyed()) return false;
          const endpoint = resolvePi(client, client.attachment);
          return endpoint?.path === channel && endpoint.coreId === coreId && endpoint.address === address;
        });
        const source = lives[0];
        if (!source || lives.some((client) => client.owner !== source.owner || !sameTask(client, source))) {
          throw new Error('Attach this Pi terminal in The Workspace first.');
        }
        return { source, attachments: new Set(lives.map((client) => client.attachment)) };
      }
      getSource();
      if (action.action === 'session-done') {
        state.sessions.end(sessionToken);
        return { text: 'OK' };
      }
      if (action.action === 'pointer-done') {
        await state.sessions.finishTurn(sessionToken, socket, async ({ session }) => {
          const { source, attachments } = getSource();
          await Promise.all(sharedCards(channel, source.owner, source, attachments).map(({ view }) => view.finishTurn(session)));
        });
        return { text: 'OK' };
      }
      return state.sessions.run(sessionToken, socket, async (work) => {
        const { source, attachments } = getSource();
        const { owner, root, taskId, attachment } = source;
        const cards = sharedCards(channel, owner, source, attachments);
        if (action.action === 'list') return { text: JSON.stringify({ cards: cards.map(({ card }) => card) }) };
        if (clearing.has(root)) throw new Error('The Workspace is clearing browser data.');

        const { cardId, ...command } = action;
        if (cardId !== undefined) {
          const target = cards.find(({ card }) => card.cardId === cardId);
          if (!target) throw new Error('This Browser card is not shared with this Pi. Use list to see shared cards.');
          return target.view.run(channel, target.card.cardId, command, work);
        }
        if (cards.length) {
          if (state.explicitCardId || cards.length > 1) throw new Error('Specify cardId. Use list to see shared Browser cards.');
          const [{ view, card }] = cards;
          return view.run(channel, card.cardId, command, work);
        }
        if (command.action !== 'open') throw new Error('Share a Browser with this Pi terminal first.');
        if (opening.has(channel)) throw new Error('This Pi is already opening a Browser.');
        const url = browserUrl(command.url)!;
        const controller = new AbortController();
        opening.set(channel, { root, attachment, controller });
        const signal = AbortSignal.any([work.signal, controller.signal]);
        try {
          const view = await waitForPlacement(owner, { root, taskId, id: randomUUID(), attachments: [...attachments] }, signal);
          const approval = AbortSignal.any([signal, view.initialApproval]);
          approval.throwIfAborted();
          const approved = isLocalBrowserUrl(url) || await approveOrigin(owner, url.origin, approval);
          approval.throwIfAborted();
          if (!approved) throw new Error('Browser access was not approved for this origin.');
          if (sharedCards(channel, owner, source).length) throw new Error('This Pi already has a shared Browser. Use list to see shared cards.');
          return await view.openForPi(channel, attachment, url, signal);
        } finally { opening.delete(channel); }
      });
    }, watchPiEnd, revokeAttachment);

  function waitForPlacement(owner: BrowserWindow, request: BrowserOpenRequest, signal: AbortSignal) {
    const wait = AbortSignal.any([signal, AbortSignal.timeout(4500)]);
    wait.throwIfAborted();
    return new Promise<BrowserView>((resolve, reject) => {
      function finish(view?: BrowserView) {
        pending.delete(request.id);
        wait.removeEventListener('abort', abort);
        if (view) resolve(view);
        else reject(new Error('Show this task and keep the Pi terminal attached to open a Browser beside it.'));
      }
      const abort = () => finish();
      pending.set(request.id, finish);
      wait.addEventListener('abort', abort, { once: true });
      try { requestOpen(owner, request); } catch { finish(); }
    });
  }

  return {
    attachPi(owner: BrowserWindow, root: string, taskId: string, attachment: string) {
      const client = { owner, root, taskId, attachment };
      const endpoint = resolvePi(client, attachment);
      if (endpoint) channels.attach({ ...endpoint, owner, root, taskId }, attachment, client);
    },
    async command(owner: BrowserWindow, scope: BrowserScope, command: BrowserCommand) {
      const entry = views.get(scope.id);
      if (entry && (entry.owner !== owner || !sameTask(entry.scope, scope))) throw new Error('Invalid Browser card.');
      if (command.action === 'mount') {
        if (!entry) {
          const view = makeView(owner, scope);
          views.set(scope.id, { scope, owner, view });
          if (view.private) view.publishState();
        }
        return;
      }
      if (!entry) return;
      if (command.action === 'unmount') {
        pending.get(scope.id)?.();
        views.delete(scope.id);
        closeView(scope.root, entry.view);
        return;
      }
      if (clearing.has(scope.root) && command.action !== 'place' && command.action !== 'stop') {
        throw new Error('The Workspace is clearing browser data. Try again when it finishes.');
      }
      if (command.action === 'share') {
        if (entry.view.private) throw new Error(privateCard);
        const endpoint = resolvePi(scope, command.attachment);
        if (!endpoint) throw new Error('Open a Pi terminal that supports Browser first.');
        const state = channels.state({ ...endpoint, owner, root: scope.root, taskId: scope.taskId }, command.attachment);
        if (!state) throw new Error('The Pi Browser channel is unavailable. Reattach this Pi or open a new Pi terminal.');
        entry.view.shareWithPi(command.attachment, endpoint.path);
        // Once grants overlap, don't let an omitted ID silently select the
        // survivor when any card loses access, even if Pi hasn't listed yet.
        if (sharedCards(endpoint.path, owner, scope).length > 1) state.explicitCardId = true;
        return;
      }
      if (command.action === 'place' && !entry.view.private) entry.placement = command;
      await entry.view.command(command);
      if (command.action === 'place' && entry.view.isPlaced()) pending.get(scope.id)?.(entry.view);
    },
    async popupCommand(owner: BrowserWindow, root: string | undefined, request: unknown, input: unknown) {
      const scope = readBrowserScope(root, request);
      const entry = views.get(scope.id);
      if (!entry || entry.owner !== owner || !sameTask(entry.scope, scope) || clearing.has(scope.root)) throw new Error(popupUnavailable);
      const { action, token } = (input ?? {}) as Record<string, unknown>;
      if (!isTerminalKey(token)) throw new Error(popupUnavailable);
      if (action === 'prepare') {
        if (!popupProfiles || pending.has(scope.id) || !entry.view.canPreparePopup(token)) throw new Error(popupUnavailable);
        // Never reuse a possibly Pi-touched document, input queue, or partition.
        const isolated = makeView(owner, scope, true);
        privateCards.add(popupCardKey(scope));
        closeView(scope.root, entry.view);
        entry.view = isolated;
        isolated.publishState();
      } else if (action === 'present') {
        const { sequence, bounds, chrome, viewport } = input as Record<string, unknown>;
        const boundsRect = readBounds(bounds), chromeRect = readBounds(chrome);
        const viewportRect = readBounds({ ...(viewport as object), x: 0, y: 0 });
        if (typeof sequence !== 'number' || !Number.isSafeInteger(sequence) || sequence <= 0 || !viewportRect
          || boundsRect === undefined || chromeRect === undefined) throw new Error(popupUnavailable);
        return entry.view.popupCommand({ action, token, sequence, bounds: boundsRect, chrome: chromeRect, viewport: viewportRect });
      } else if (action === 'arm' || action === 'disarm' || action === 'close') {
        entry.view.popupCommand({ action, token });
      } else throw new Error(popupUnavailable);
    },
    suspendPopups(owner: BrowserWindow, close: boolean) {
      for (const entry of views.values()) if (entry.owner === owner) entry.view.suspendPopup(close);
    },
    resizePopupSurfaces(owner: BrowserWindow) {
      for (const entry of views.values()) if (entry.owner === owner) entry.view.resizePopupSurface();
    },
    async openExternally(owner: BrowserWindow, root: string | undefined, request: unknown, page: unknown) {
      const scope = readBrowserScope(root, request);
      const entry = views.get(scope.id);
      if (!entry || entry.owner !== owner || !sameTask(entry.scope, scope) || clearing.has(scope.root) || !isTerminalKey(page)) {
        throw new Error(unavailableExternalPage);
      }
      const url = entry.view.externalUrl(page);
      if (!url) throw new Error(unavailableExternalPage);
      // Do not yield between validating the live view and submitting this exact URL.
      try { await openExternal(url); }
      catch { throw new Error('Could not open this page in the default browser.'); }
    },
    clearHistory,
    async clearData(root: string) {
      if (clearing.has(root)) throw new Error('The Workspace is already clearing browser data.');
      clearing.add(root);
      const replaced: BrowserEntry[] = [];
      try {
        for (const entry of opening.values()) if (entry.root === root) entry.controller.abort();
        const clearPopupProfile = popupProfiles?.retire(root);
        // Destroy live documents (including per-tab sessionStorage) before clearing shared data.
        for (const entry of views.values()) {
          const { owner, scope, view, placement } = entry;
          if (scope.root !== root) continue;
          closeView(root, view);
          entry.view = makeView(owner, scope);
          if (placement) void entry.view.command(placement);
          replaced.push(entry);
        }
        const closedViews = Promise.all(closingViews.get(root) ?? []);
        const [historyResult, profileResult, popupResult] = await Promise.allSettled([
          clearHistory(root),
          (async () => {
            await closedViews;
            const session = profile(root);
            await session.clearData();
            await session.cookies.flushStore();
          })(),
          closedViews.then(() => clearPopupProfile?.()),
        ]);
        if ([historyResult, profileResult, popupResult].some(result => result.status === 'rejected')) throw new Error('Could not clear browsing data.');
      } finally {
        clearing.delete(root);
        for (const entry of replaced) if (views.get(entry.scope.id) === entry) entry.view.publishState();
      }
    },
    detachPi(attachment: string) {
      channels.detach(attachment);
      revokeAttachment(attachment);
    },
    forgetOwner: channels.forgetOwner,
    dispose: channels.closeAll,
    resetViews() {
      channels.detachAll();
      for (const finish of pending.values()) finish();
      for (const { scope, view } of views.values()) closeView(scope.root, view);
      views.clear();
    },
  };
}

function createBrowserView(view: WebContentsView, owner: BrowserWindow, scope: BrowserScope, resolvePi: ResolvePiPath,
  publish: (state: BrowserState) => void, publishFind: (event: BrowserFindEvent) => void, recordVisit: (url: string) => void,
  isolation: { View: typeof WebContentsView; session: Session } | undefined, supportsPopups: boolean) {
  const contents = view.webContents;
  // A card that was closed or navigated by the user while an origin prompt
  // was pending cannot subsequently become an automatically granted card.
  const initialApproval = new AbortController();
  const cancelInitialApproval = () => initialApproval.abort(new Error('The Browser is no longer available for this request.'));
  const state = blankState(scope.id);
  type Grant = {
    cardId: string; origin: string; attachment: string; channel: string; controller: AbortController;
    document: AbortController; automation?: BrowserAutomationState & { session: AbortSignal; pointer: boolean };
  };
  let grant: Grant | undefined;
  let busy = false;
  let nextDiagnostics = 0;
  let closed = false;
  let loaded = false;
  let navigation = 0;
  type Visit = { requested: string; started: boolean; commit?: { origin: string; processId: number; routingId: number } };
  let visit: Visit | undefined;
  const discardVisit = () => { visit = undefined; };
  function visitInFrame(processId: number, routingId: number) {
    const commit = visit?.commit;
    return commit?.processId === processId && commit.routingId === routingId ? commit : undefined;
  }
  let placed = false;
  let popup: ReturnType<typeof createBrowserPopups> | undefined;
  let layout: { kind: 'source' | 'popup'; token: string; page?: string } | undefined;
  let sequence = 0;
  let placedLayout: { token: string; viewport: string; bounds: Rectangle } | undefined;
  let layoutCovered = false;
  let layoutViewport: string | undefined;
  if (isolation) layout = { kind: 'source', token: randomUUID() };
  const find = createBrowserFind(owner, contents, scope.id, () => !closed && placed && !popup?.active() && Boolean(state.url) && !state.loading
    && !owner.isDestroyed() && !owner.isMinimized() && !contents.isDestroyed() && !contents.isLoadingMainFrame(), publishFind);
  let loadingTimer: ReturnType<typeof setTimeout> | undefined;
  // An issued command is fenced before Electron reports its start. A late
  // did-stop-loading from the previous navigation must not clear that fence.
  type ExternalNavigation = { observed: boolean; stopping?: boolean };
  type ExternalInPage = { url: string; stopping?: boolean };
  type ExternalFrame = { url: URL; processId: number; routingId: number };
  let externalNavigation: ExternalNavigation | undefined;
  let externalInPage: ExternalInPage | undefined;
  let externalDocument: (ExternalFrame & { finished: boolean }) | undefined;
  function externalFrame(): ExternalFrame | undefined {
    if (closed || contents.isDestroyed()) return;
    try {
      const frame = contents.mainFrame;
      if (frame.detached || frame.isDestroyed()) return;
      const url = browserUrl(frame.url);
      if (url) return { url, processId: frame.processId, routingId: frame.routingId };
    } catch { /* No verifiable main frame. */ }
  }
  const sameFrame = (a: ExternalFrame, b: ExternalFrame) => a.processId === b.processId && a.routingId === b.routingId;
  function approvedExternalUrl() {
    if (closed || !placed || !externalDocument?.finished || externalNavigation || externalInPage || contents.isDestroyed() || contents.isLoadingMainFrame()) return;
    // Match both the finished document's frame and the exact committed address.
    const frame = externalFrame();
    if (frame && sameFrame(frame, externalDocument) && frame.url.href === externalDocument.url.href
      && frame.url.href === state.url && (!grant || frame.url.origin === grant.origin)) return frame.url.href;
  }
  const isPopupSetupAvailable = () => supportsPopups && !isolation && !closed && placed && !grant && !busy
    && !state.url && !state.loading && !externalNavigation && !externalInPage && !contents.isDestroyed()
    && !contents.isLoadingMainFrame() && ['', 'about:blank'].includes(contents.getURL());
  function viewportKey() {
    const [width, height] = owner.getContentSize();
    const zoom = owner.webContents.getZoomFactor();
    return { width, height, zoom, key: `${width}:${height}:${zoom}` };
  }
  function acknowledgeLayout(command: Extract<BrowserPopupCommand, { action: 'present' }>) {
    if (!popup || !layout || owner.isDestroyed() || command.token !== layout.token || command.sequence <= sequence) return false;
    const { width, height, zoom, key } = viewportKey();
    // Host zoom can change without BrowserWindow.resize. Retire this revision
    // before applying *any* of its geometry, even if its viewport looks right.
    if (key !== layoutViewport) { send(true); return false; }
    sequence = command.sequence;
    const { bounds, chrome, viewport } = command;
    if (!bounds) {
      const invalidate = !layoutCovered && (placed || popup.active());
      layoutCovered = true;
      placed = false;
      placedLayout = undefined;
      view.setVisible(false);
      popup.hide();
      find.reset();
      send(invalidate);
      return true;
    }
    if (!Number.isFinite(zoom) || zoom <= 0 || !owner.isVisible() || owner.isMinimized()
      || Math.abs(viewport.width * zoom - width) > 2 || Math.abs(viewport.height * zoom - height) > 2) return false;
    function concealCurrent() {
      placed = false;
      placedLayout = undefined;
      view.setVisible(false);
      popup?.conceal();
      if (layout?.kind === 'source') popup?.sourcePosition(undefined);
      send();
    }
    const y = Math.ceil(bounds.y * zoom);
    const x = Math.ceil(bounds.x * zoom);
    const right = Math.min(width, Math.floor((bounds.x + bounds.width) * zoom));
    const bottom = Math.min(height, Math.floor((bounds.y + bounds.height) * zoom));
    if (right <= x || bottom <= y) { concealCurrent(); return false; }
    const next: Rectangle = { x, y, width: right - x, height: bottom - y };
    const previous = placedLayout?.bounds;
    const unchanged = placedLayout?.token === layout.token && previous?.x === next.x && previous.y === next.y
      && previous.width === next.width && previous.height === next.height;
    if (layout.kind === 'popup') {
      if (!layout.page || !chrome || chrome.height < browserPopupBarHeight - 1 || chrome.width < 200
        || chrome.x > bounds.x + 1 || chrome.x + chrome.width + 1 < bounds.x + bounds.width
        || y < Math.ceil((chrome.y + chrome.height) * zoom) || next.width < 200 * zoom) { concealCurrent(); return false; }
      if (!popup.present(layout.page, next, unchanged)) return false;
    } else {
      if (chrome || popup.active() || layout.page !== layoutPage()) return false;
      if (!unchanged) {
        view.setVisible(false);
        view.setBounds(next);
        view.setVisible(Boolean(layout.page));
      }
      popup.sourcePosition(next.width >= 200 * zoom && next.height > browserPopupBarHeight * zoom ? next : undefined);
    }
    placed = true;
    layoutCovered = false;
    placedLayout = { token: layout.token, viewport: key, bounds: next };
    find.resume();
    if (!unchanged) send();
    return true;
  }
  function layoutPage() {
    const frame = externalFrame();
    // During a load the current committed source can remain visible (e.g. a
    // beforeunload or auth dialog still needs to be handled). Popup consent is
    // separately tied to the settled, non-navigating main document.
    return frame && frame.url.href === state.url
      ? JSON.stringify([frame.url.href, frame.processId, frame.routingId, state.addressRevision]) : undefined;
  }
  function syncLayout(force = false) {
    if (!popup || !layout) return;
    const opened = state.privatePopup?.kind === 'open' ? state.privatePopup : undefined;
    const kind = opened ? 'popup' : 'source';
    const page = opened ? opened.page?.token : layoutPage();
    const viewport = owner.isDestroyed() ? undefined : viewportKey().key;
    if (!force && kind === layout.kind && page === layout.page && viewport === layoutViewport) return;
    layoutViewport = viewport;
    view.setVisible(false);
    popup.conceal();
    if (kind === 'source') popup.sourcePosition(undefined);
    placed = false;
    placedLayout = undefined;
    layout = { kind, page, token: randomUUID() };
  }
  const send = (forceLayout = false) => {
    if (closed || contents.isDestroyed()) return;
    if (popup) {
      state.privatePopup = popup.state(state.externalPage);
      syncLayout(forceLayout);
      state.privateLayout = { token: layout!.token };
    }
    if (approvedExternalUrl()) state.externalPage ??= randomUUID();
    else delete state.externalPage;
    if (isPopupSetupAvailable()) state.popupSetup ??= randomUUID();
    else delete state.popupSetup;
    if (popup) state.privatePopup = popup.state(state.externalPage);
    state.canGoBack = contents.navigationHistory.canGoBack();
    state.canGoForward = contents.navigationHistory.canGoForward();
    publish({ ...state });
  };
  const showSource = () => {
    if (!popup) view.setVisible(!closed && placed && Boolean(state.url));
  };

  function startExternalNavigation(observed = false) {
    externalInPage = undefined;
    const pending = externalNavigation = { observed };
    popup?.reset(true);
    if (popup || state.externalPage || state.popupSetup) send();
    return pending;
  }

  function settleExternalAfterTurn(pending: ExternalNavigation | undefined, inPage?: ExternalInPage) {
    // A prevented navigation or stop may not emit did-stop-loading. Wait for
    // Chromium to unwind the callback, without releasing a replacement start.
    if (!pending && !inPage) return;
    setImmediate(() => {
      if (closed || contents.isDestroyed() || contents.isLoadingMainFrame()) return;
      const settleNavigation = pending && externalNavigation === pending;
      const settleInPage = inPage && externalInPage === inPage && !contents.isLoading();
      if (settleNavigation) externalNavigation = undefined;
      if (settleInPage) externalInPage = undefined;
      if (settleNavigation || settleInPage) send();
    });
  }

  function stopLoading() {
    const pending = externalNavigation;
    const inPage = externalInPage;
    if (pending) pending.stopping = true;
    if (inPage) inPage.stopping = true;
    contents.stop();
    settleExternalAfterTurn(pending, inPage);
  }

  function share(origin: string, attachment: string, channel: string) {
    discardVisit();
    const shared: Grant = {
      cardId: randomUUID(), origin, attachment, channel, controller: new AbortController(),
      document: new AbortController(),
    };
    grant = shared;
    state.sharedAttachment = attachment;
    send();
    return shared;
  }

  function clearPointer(settled = false) { return clearBrowserPointer(contents, settled); }

  function revoke() {
    const previous = grant;
    grant = undefined;
    if (previous) {
      discardVisit();
      previous.controller.abort(new Error('This Pi no longer has browser access.'));
      void clearPointer();
    }
    if (state.sharedAttachment) { delete state.sharedAttachment; send(); }
  }

  function invalidateDocument() {
    if (!grant) return;
    grant.document.abort(new Error('The shared page navigated. Take a fresh snapshot once it has loaded.'));
    grant.document = new AbortController();
    grant.automation = undefined;
    void clearPointer();
  }

  function guardNavigation(details: { url: string; isMainFrame: boolean; preventDefault(): void }) {
    const url = browserUrl(details.url);
    const error = !url ? 'Browser only opens HTTP(S) pages.'
      : details.isMainFrame && grant && url.origin !== grant.origin ? 'Stop sharing to navigate to another origin.' : undefined;
    if (!error) return;
    details.preventDefault();
    if (!details.isMainFrame) return;
    if (externalNavigation?.observed) settleExternalAfterTurn(externalNavigation);
    discardVisit();
    state.error = error;
    send();
  }

  if (isolation) {
    lockPrivateBrowserSurface(contents);
    popup = createBrowserPopups({ ...isolation, owner, source: contents,
      eligible: (page) => page === state.externalPage && Boolean(approvedExternalUrl()) && foreground(owner)
        && placedLayout?.token === layout?.token && placedLayout?.viewport === viewportKey().key,
      sourceDocument: () => foreground(owner) && !externalNavigation && !externalInPage ? layoutPage() : undefined,
      changed: () => {
        if (closed || contents.isDestroyed()) return;
        if (popup?.active()) find.reset();
        showSource();
        send();
      },
    });
  } else contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('login', (event) => event.preventDefault());
  contents.on('did-start-navigation', ({ isMainFrame, isSameDocument, url }) => {
    if (!isMainFrame) return;
    if (isSameDocument) {
      // A fragment navigation can be the result of a command, but it does not
      // complete a cross-document navigation already observed by Chromium.
      if (externalNavigation && !externalNavigation.observed) externalNavigation = undefined;
      externalInPage = { url: browserUrl(url)?.href ?? url };
      popup?.reset(true);
      if (popup || state.externalPage || state.popupSetup) send();
    } else startExternalNavigation(true);
    find.reset();
    invalidateDocument();
    if (!visit) return;
    if (isSameDocument) {
      // A fragment-only submission cannot leave a ticket for a later reload.
      // An address rewrite after a new document commits can still finish it.
      if (!visit.commit) discardVisit();
    } else if (!visit.started && browserUrl(url)?.href === visit.requested) {
      // Server redirects are part of this start; a second document start is not.
      visit.started = true;
    } else discardVisit();
  });
  contents.on('will-frame-navigate', guardNavigation);
  contents.on('will-redirect', guardNavigation);
  function clearLoadingTimer() {
    clearTimeout(loadingTimer);
    loadingTimer = undefined;
  }
  contents.on('did-start-loading', () => {
    if (externalNavigation && contents.isLoadingMainFrame()) externalNavigation.observed = true;
    clearLoadingTimer();
    state.loading = true;
    state.error = undefined;
    loadingTimer = setTimeout(() => {
      loadingTimer = undefined;
      discardVisit();
      stopLoading();
      state.loading = false;
      find.resume();
      state.error = 'The page took too long to load. Check your connection and try again.';
      send();
    }, 30_000);
    send();
  });
  contents.on('did-stop-loading', () => {
    clearLoadingTimer();
    if (!contents.isLoadingMainFrame()) {
      if (visit?.started) discardVisit();
      if (externalNavigation?.observed || externalNavigation?.stopping) externalNavigation = undefined;
      if (externalInPage?.stopping) settleExternalAfterTurn(undefined, externalInPage);
    }
    state.loading = false;
    // This can end a subframe load without a main-frame navigation or layout change.
    find.resume();
    send();
  });
  const pageTitle = (title: string) => state.url ? title.replace(/\s+/g, ' ').trim().slice(0, 512) : '';
  contents.on('page-title-updated', (_event, title) => {
    const next = pageTitle(title);
    if (state.title !== next) { state.title = next; send(); }
  });
  contents.on('did-finish-load', () => {
    loaded = Boolean(browserUrl(contents.getURL()));
    if (loaded) state.title = pageTitle(contents.getTitle());
    send();
  });
  const navigated = (url: string, inPage = false) => {
    delete state.externalPage;
    find.reset();
    invalidateDocument();
    const current = browserUrl(url);
    if (!inPage || current?.href !== state.url) state.addressRevision++;
    state.url = current?.href ?? '';
    state.error = undefined;
    popup?.reset(true);
    showSource();
    if (grant && current?.origin !== grant.origin) revoke();
    send();
  };
  contents.on('did-frame-navigate', (_event, url, status, _text, main, processId, routingId) => {
    if (!main || !visit) return;
    const origin = browserUrl(url)?.origin;
    if (!visit.started || visit.commit || !origin || status < 200 || status >= 300 || (grant && origin !== grant.origin)) discardVisit();
    else visit.commit = { origin, processId, routingId };
  });
  contents.on('did-navigate', (_event, url) => {
    loaded = false;
    state.title = '';
    externalInPage = undefined;
    const frame = externalFrame();
    externalDocument = frame && frame.url.href === browserUrl(url)?.href ? { ...frame, finished: false } : undefined;
    navigated(url);
  });
  contents.on('did-navigate-in-page', (_event, url, main, processId, routingId) => {
    if (!main) return;
    // Only routing within this ticket's committed document can keep it alive.
    const commit = visitInFrame(processId, routingId);
    if (visit && (!commit || browserUrl(url)?.origin !== commit.origin)) discardVisit();
    const frame = externalFrame();
    if (frame && frame.processId === processId && frame.routingId === routingId && frame.url.href === browserUrl(url)?.href) {
      if (externalInPage?.url === frame.url.href) externalInPage = undefined;
      if (externalDocument && sameFrame(frame, externalDocument)) externalDocument.url = frame.url;
    }
    navigated(url, true);
  });
  contents.on('did-frame-finish-load', (_event, main, processId, routingId) => {
    if (!main || closed || contents.isDestroyed()) return;
    const live = externalFrame();
    if (live && live.processId === processId && live.routingId === routingId
      && externalDocument && sameFrame(live, externalDocument) && live.url.href === externalDocument.url.href) externalDocument.finished = true;
    const commit = visitInFrame(processId, routingId);
    if (!commit) return;
    discardVisit();
    const frame = contents.mainFrame;
    if (frame.processId === processId && frame.routingId === routingId && browserUrl(contents.getURL())?.origin === commit.origin) recordVisit(commit.origin);
  });
  contents.on('did-fail-provisional-load', (_event, _code, _description, _url, main, processId, routingId) => {
    if (main && visitInFrame(processId, routingId)) discardVisit();
  });
  contents.on('did-fail-load', (_event, code, description, _url, main, processId, routingId) => {
    if (!main) return;
    if (visitInFrame(processId, routingId)) discardVisit();
    if (code !== -3) {
      // A late failure known to belong to a different frame cannot invalidate
      // the currently verified document. Fail closed if the frame is unknown.
      const frame = externalFrame();
      if (!frame || processId == null || processId < 0 || routingId == null || routingId < 0
        || (frame.processId === processId && frame.routingId === routingId)) externalDocument = undefined;
      loaded = false;
      state.error = `Could not load this page (${description}).`;
      send();
    }
  });
  contents.on('render-process-gone', () => {
    find.reset();
    discardVisit();
    loaded = false;
    externalDocument = externalNavigation = externalInPage = undefined;
    popup?.reset(true);
    revoke();
    state.loading = false;
    state.title = '';
    state.error = 'The page stopped. Reload to try again.';
    send();
  });
  if (isolation) contents.once('destroyed', () => {
    if (closed) return;
    closed = true;
    clearLoadingTimer();
    popup?.reset(true);
    if (!owner.isDestroyed()) owner.contentView.removeChildView(view);
    publish({ ...blankState(scope.id), privatePopup: { kind: 'idle' }, error: 'The private source closed. Open a new Browser card to try again.' });
  });
  view.setVisible(false);
  owner.contentView.addChildView(view);

  async function load(url: URL, signal?: AbortSignal, record = false) {
    signal?.throwIfAborted();
    cancelInitialApproval();
    const pending = startExternalNavigation();
    invalidateDocument();
    const current = ++navigation;
    visit = record ? { requested: url.href, started: false } : undefined;
    const abort = () => {
      if (current === navigation && !contents.isDestroyed() && contents.isLoadingMainFrame()) stopLoading();
    };
    signal?.addEventListener('abort', abort, { once: true });
    // Keep view/Pi command completion unchanged. History follows the native
    // main-frame commit and finish, not a loadURL promise shared with overlapping loads.
    try { await contents.loadURL(url.href); }
    catch {
      signal?.throwIfAborted();
      // A replacement navigation or an explicit cancellation owns the UI now.
      if (current !== navigation) return;
      throw new Error(state.error ?? 'Could not load this page.');
    }
    finally {
      signal?.removeEventListener('abort', abort);
      // Only a command that did not receive a native navigation start may
      // settle here; native loading owns the later transitions.
      if (externalNavigation === pending && !pending.observed) settleExternalAfterTurn(pending);
    }
    return current === navigation;
  }

  function checkAccess(shared: Grant, signal: AbortSignal, requireReady: boolean) {
    signal.throwIfAborted();
    if (closed || contents.isDestroyed() || grant !== shared || resolvePi(scope, shared.attachment) !== shared.channel) throw new Error('This Pi no longer has browser access.');
    if (browserUrl(contents.getURL())?.origin !== shared.origin || (requireReady && (!loaded || contents.isLoadingMainFrame()))) {
      throw new Error('Wait for the shared page to finish loading.');
    }
  }

  async function open(shared: Grant, url: URL, signal: AbortSignal) {
    if (url.origin !== shared.origin) throw new Error('Pi may only open URLs on the shared origin.');
    const finished = await load(url, signal);
    signal.throwIfAborted();
    if (!finished) throw new Error('The Browser navigation was replaced or cancelled.');
    // loadURL resolves before Chromium clears its loading flag.
    checkAccess(shared, signal, false);
    return { text: `Opened ${contents.getURL()}\nBrowser cardId: ${shared.cardId}` };
  }

  return {
    initialApproval: initialApproval.signal,
    private: Boolean(isolation),
    isPlaced: () => placed && !closed && !owner.isMinimized(),
    canPreparePopup: (token: string) => state.popupSetup === token && isPopupSetupAvailable() && foreground(owner),
    publishState: send,
    suspendPopup(close: boolean) {
      if (!popup) return;
      if (close) {
        placed = false;
        popup.hide();
        send(true);
      } else popup.reset(false);
    },
    resizePopupSurface() { if (!closed && popup && !owner.isDestroyed() && layoutViewport !== viewportKey().key) send(true); },
    popupCommand(command: BrowserPopupCommand) {
      if (closed || !popup) return;
      if (command.action === 'present') return acknowledgeLayout(command);
      popup.command(command);
    },
    externalUrl(page: string) {
      if (page !== state.externalPage || popup?.active() || !foreground(owner)) return;
      return approvedExternalUrl();
    },
    sharedCard(channel: string, attachments?: ReadonlySet<string>) {
      if (closed || !grant || grant.channel !== channel || (attachments && !attachments.has(grant.attachment)) || resolvePi(scope, grant.attachment) !== channel) return;
      const approvedPage = browserUrl(state.url)?.origin === grant.origin;
      return { cardId: grant.cardId, url: approvedPage ? state.url : '', title: approvedPage ? state.title : '' };
    },
    async finishTurn(session: AbortSignal) {
      const automation = grant?.automation;
      if (automation?.session !== session || !automation.pointer) return;
      automation.pointer = false;
      await clearPointer(true);
    },
    shareWithPi(attachment: string, channel: string) {
      if (isolation) throw new Error(privateCard);
      if (grant) throw new Error('Stop sharing before granting access to another Pi terminal.');
      if (busy) throw new Error('A previous Browser action is still finishing. Try sharing again after it finishes.');
      const url = browserUrl(contents.getURL());
      if (!loaded || !url || state.loading) throw new Error('Open a page before sharing.');
      share(url.origin, attachment, channel);
    },
    async openForPi(channel: string, attachment: string, url: URL, signal: AbortSignal) {
      signal.throwIfAborted();
      if (isolation) throw new Error(privateCard);
      if (closed || !placed || owner.isMinimized() || resolvePi(scope, attachment) !== channel) throw new Error('The Browser or Pi terminal is no longer available.');
      if (grant || state.url || state.loading) throw new Error('Share the existing Browser with this Pi terminal first.');
      busy = true;
      const shared = share(url.origin, attachment, channel);
      try { return await open(shared, url, AbortSignal.any([signal, shared.controller.signal])); }
      catch (error) { if (grant === shared) revoke(); throw error; }
      finally { busy = false; }
    },
    async run(channel: string, cardId: string, action: BrowserCardAction, work: BrowserSessionWork) {
      const shared = grant;
      if (!shared || shared.channel !== channel || shared.cardId !== cardId) throw new Error('This Pi no longer has browser access.');
      const signal = AbortSignal.any([work.signal, shared.controller.signal, ...(action.action === 'open' ? [] : [shared.document.signal])]);
      if (busy) throw new Error('A browser action is already in progress. Try again after it finishes.');
      const check = () => checkAccess(shared, signal, true);
      check();
      if (action.action === 'diagnostics') {
        const url = browserUrl(contents.getURL());
        if (!url || !isLocalBrowserUrl(url)) throw new Error('Browser diagnostics is only available on shared loopback pages.');
        const now = performance.now();
        if (now < nextDiagnostics) throw new Error('Try Browser diagnostics again in a moment.');
        nextDiagnostics = now + browserDiagnosticsWindowMs;
        busy = true;
        try { return await readBrowserDiagnostics(contents, shared.origin, check, signal); }
        finally { busy = false; }
      }
      const automation = shared.automation?.session === work.session ? shared.automation
        : (shared.automation = { session: work.session, pointer: false });
      const points = action.action === 'click' || action.action === 'click-point' || action.action === 'fill' || action.action === 'hover';
      if (points) automation.pointer = true;
      busy = true;
      try {
        if (action.action === 'open') return await open(shared, browserUrl(action.url)!, signal);
        return await automateBrowser(contents, shared.origin, action, automation, check, signal, work.rejectEarly);
      } finally {
        // An already queued DOM call may still have drawn a marker after cancel.
        // Keep cleanup in this action, before the card or next session is ready.
        if (points && signal.aborted && grant === shared && shared.automation === automation) {
          automation.pointer = false;
          await clearPointer();
        }
        busy = false;
      }
    },
    async command(command: BrowserCommand) {
      if (closed) return;
      if (popup?.active() && command.action !== 'place' && command.action !== 'stop') return;
      if (command.action === 'place') {
        if (popup) return; // Private placements require a matching layout revision.
        const bounds = command.bounds;
        const wasPlaced = placed;
        if (!bounds) {
          placed = false;
          find.reset();
          view.setVisible(false);
          void clearPointer();
          if (wasPlaced) send();
          return;
        }
        const zoom = owner.webContents.getZoomFactor();
        const [width, height] = owner.getContentSize();
        const x = Math.min(width, Math.round(bounds.x * zoom));
        const y = Math.min(height, Math.round(bounds.y * zoom));
        const right = Math.min(width, Math.round((bounds.x + bounds.width) * zoom));
        const bottom = Math.min(height, Math.round((bounds.y + bounds.height) * zoom));
        placed = right > x && bottom > y;
        if (placed) view.setBounds({ x, y, width: right - x, height: bottom - y });
        else find.reset();
        showSource();
        if (placed) find.resume();
        if (wasPlaced !== placed) send();
      } else if (command.action === 'navigate' || command.action === 'restore') {
        if (isolation && command.action === 'restore') return;
        const url = browserAddress(command.url);
        if (!url) throw new Error('Enter a web address, such as example.com or localhost:3000.');
        if (grant && grant.origin !== url.origin) revoke();
        await load(url, undefined, command.action === 'navigate');
      } else if (command.action === 'back' || command.action === 'forward') {
        const history = contents.navigationHistory;
        const back = command.action === 'back';
        if (back ? !history.canGoBack() : !history.canGoForward()) return;
        startExternalNavigation();
        const target = history.getEntryAtIndex(history.getActiveIndex() + (back ? -1 : 1));
        if (grant && browserUrl(target?.url)?.origin !== grant.origin) revoke();
        else invalidateDocument();
        navigation++;
        discardVisit();
        if (back) history.goBack();
        else history.goForward();
      } else if (command.action === 'reload') {
        const url = browserUrl(state.url);
        if (url) { startExternalNavigation(); navigation++; discardVisit(); invalidateDocument(); contents.reload(); }
      } else if (command.action === 'cancel') {
        navigation++;
        discardVisit();
        stopLoading();
        clearLoadingTimer();
        state.loading = false;
        find.resume();
        send();
      } else if (command.action === 'stop') {
        revoke();
      } else if (command.action === 'find-open' || command.action === 'find-close' || command.action === 'find-query' || command.action === 'find-step') {
        find.command(command);
      }
    },
    discardVisit,
    async whenDestroyed() {
      if (!contents.isDestroyed()) await new Promise<void>((resolve) => contents.once('destroyed', resolve));
      await popup?.whenClosed();
    },
    detachPi(attachment: string) { if (grant?.attachment === attachment) revoke(); },
    close() {
      if (closed) return;
      clearLoadingTimer();
      closed = true;
      popup?.reset(true);
      find.reset();
      cancelInitialApproval();
      revoke();
      if (!owner.isDestroyed()) owner.contentView.removeChildView(view);
      if (!contents.isDestroyed()) contents.close();
    },
  };
}
