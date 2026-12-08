import { randomUUID } from 'node:crypto';
import type { EventEmitter } from 'node:events';
import type { BrowserWindow, Rectangle, Session, WebContentsView } from 'electron';
import { browserAddress, browserFindTextLimit, browserPopupBarHeight, browserUrl, isLocalBrowserUrl, isLegacyManualBrowserId, sameBrowserContext, sameBrowserTaskDirectory, type BrowserTaskDirectory, type BrowserLaunchEnd, type BrowserContext, type BrowserBounds, type BrowserCardAction, type BrowserCommand, type BrowserFindEvent, type BrowserOpenRequest, type BrowserPlacementRequest, type BrowserPopupCommand, type BrowserScope, type BrowserState } from '../shared/browser';
import { isTerminalKey } from '../shared/desktop-api';
import { automateBrowser, clearBrowserPointer, type BrowserAutomationState } from './browser-automation';
import { createBrowserChannels, type BrowserChannelIdentity, type BrowserPiEndpoint } from './browser-bridge';
import { browserDiagnosticsWindowMs, readBrowserDiagnostics } from './browser-diagnostics';
import { createBrowserFind } from './browser-find';
import { installBrowserGuestLinks } from './browser-guest-links';
import type { createBrowserHistoryStore } from './browser-history';
import { browserSurfacePreferences, createBrowserPopups, lockBrowserSurface } from './browser-popups';
import { createBrowserSessions, type BrowserSessionWork } from './browser-sessions';

type BrowserView = ReturnType<typeof createBrowserView>;
type BrowserEntry = { scope: BrowserScope; owner: BrowserWindow; view: BrowserView; placement?: Extract<BrowserCommand, { action: 'place' }> };
type ResolvePi = (scope: BrowserContext, attachment: string) => BrowserPiEndpoint | undefined;
type AgentChannel = { explicitCardId: boolean; sessions: ReturnType<typeof createBrowserSessions> };
const unavailableExternalPage = 'This Browser page is no longer available. Check the address and try again.';
const popupSharingUnavailable = 'Close the popup and wait for the source page before sharing.';
const popupUnavailable = 'The popup is no longer available. Check the source page and try again.';
const openUnavailable = 'The Browser request is no longer available in this task or General tab.';
const shareUnavailable = 'The Browser card or Pi terminal is no longer available for sharing.';
const shareChoiceMs = 30_000;
const hiddenViewport = { x: 0, y: 0, width: 1024, height: 700 };
const foreground = (owner: BrowserWindow) => !owner.isDestroyed() && owner.isVisible() && !owner.isMinimized() && owner.isFocused();
const blankState = (id: string): BrowserState => ({ id, url: '', addressRevision: 0, title: '', loading: false, canGoBack: false, canGoForward: false });

function readBrowserScope(root: string | undefined, scope: unknown): BrowserScope {
  const { root: requestedRoot, id, taskId, workspaceTabId } = (scope ?? {}) as Record<string, unknown>;
  if (root && requestedRoot === root && isTerminalKey(id)) {
    if (workspaceTabId === undefined && typeof taskId === 'string' && taskId && taskId.length <= 512) return { root, id, taskId };
    if (taskId === undefined && isTerminalKey(workspaceTabId)) return { root, id, workspaceTabId };
  }
  throw new Error('Invalid browser scope.');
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
  const { action, bounds, attachment, attachments, url, session, token, text, forward, fromGuest, restorePageFocus, popupPresentation, sharePicker, openRequest } = (input ?? {}) as Record<string, unknown>;
  if (action === 'mount') return [key, { action, ...(popupPresentation === true && { popupPresentation }), ...(openRequest === true && { openRequest }) }];
  if (action === 'unmount' || action === 'back' || action === 'forward' || action === 'reload' || action === 'cancel' || action === 'stop') return [key, { action }];
  if (action === 'share' && isTerminalKey(attachment) && isTerminalKey(token)) return [key, { action, attachment, token }];
  if (action === 'choose-link-pi' && isTerminalKey(attachment) && isTerminalKey(token)) return [key, { action, attachment, token }];
  if (action === 'follow-link' && typeof url === 'string' && browserUrl(url) && Array.isArray(attachments) && attachments.length <= 128
    && attachments.every(isTerminalKey) && new Set(attachments).size === attachments.length) return [key, { action, url, attachments }];
  if (isTerminalKey(session)) {
    if (action === 'find-open' && typeof fromGuest === 'boolean') return [key, { action, session, fromGuest }];
    if (action === 'find-close' && typeof restorePageFocus === 'boolean') return [key, { action, session, restorePageFocus }];
    if (action === 'find-query' && isTerminalKey(token) && typeof text === 'string' && text.length <= browserFindTextLimit) return [key, { action, session, token, text }];
    if (action === 'find-step' && isTerminalKey(token) && typeof forward === 'boolean') return [key, { action, session, token, forward }];
  }
  if ((action === 'navigate' || action === 'restore') && typeof url === 'string' && url.length <= 2048) return [key, { action, url }];
  if (action === 'place') {
    const parsed = readBounds(bounds);
    if (parsed !== undefined) return [key, { action, bounds: parsed, ...(parsed === null && sharePicker === true && { sharePicker: true }) }];
  }
  throw new Error('Invalid browser command.');
}

export function createBrowserViews({ View, profile, nativePopups = false, openExternal, offerLink, guestLinkPreload, resolvePi, validatePi, watchPiEnd, publish, publishFind, requestOpen, approveOrigin, history, historyChanged }: {
  View: typeof WebContentsView;
  profile(root: string): Session;
  nativePopups?: boolean;
  openExternal(url: string): Promise<void>;
  offerLink?(owner: BrowserWindow, openUnshared: () => void): void;
  guestLinkPreload?: string;
  history: ReturnType<typeof createBrowserHistoryStore>;
  historyChanged(root: string): void;
  resolvePi: ResolvePi;
  validatePi(identity: BrowserChannelIdentity, coreMismatch: () => void): Promise<boolean>;
  watchPiEnd(endpoint: BrowserPiEndpoint, ended: (reason?: BrowserLaunchEnd) => void): () => void;
  publish(owner: BrowserWindow, state: BrowserState): void;
  publishFind(owner: BrowserWindow, event: BrowserFindEvent): void;
  requestOpen(owner: BrowserWindow, request: BrowserOpenRequest): void;
  approveOrigin(owner: BrowserWindow, origin: string, signal: AbortSignal): Promise<boolean>;
}) {
  const views = new Map<string, BrowserEntry>();
  const pending = new Map<string, { owner: BrowserWindow; request: BrowserPlacementRequest; finish(view?: BrowserView): void }>();
  function pendingPlacement(owner: BrowserWindow, scope: BrowserScope) {
    const entry = pending.get(scope.id);
    if (entry?.owner === owner && sameBrowserContext(entry.request, scope)) return entry;
  }
  const opening = new Map<BrowserChannelIdentity, AbortController>();
  const clearing = new Set<string>();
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
  function displayedAttachment(identity: BrowserChannelIdentity) {
    return channels.attachment(identity, attachment => liveChannel(identity.owner as BrowserWindow, identity, attachment)?.identity === identity);
  }

  function makeView(owner: BrowserWindow, scope: BrowserScope, popupPresentation: boolean) {
    const session = profile(scope.root);
    const webPreferences = { ...browserSurfacePreferences, session };
    const surface = new View({ webPreferences: guestLinkPreload ? { ...webPreferences, preload: guestLinkPreload } : webPreferences });
    return createBrowserView(surface, owner, scope, displayedAttachment, (state) => publish(owner, state), (event) => publishFind(owner, event), (url) => {
      if (clearing.has(scope.root)) return;
      void history.record(scope.root, url).then((stored) => {
        if (stored) historyChanged(scope.root);
      }).catch(() => console.error('Could not save Browser history.'));
    }, nativePopups && popupPresentation ? { View, session } : undefined, offerLink && ((url, verify) => {
      let used = false;
      offerLink(owner, () => {
        if (used) return;
        used = true;
        if (clearing.has(scope.root) || !verify()) return;
        try { requestOpen(owner, { ...scope, id: randomUUID(), link: { url, sourceId: scope.id } }); }
        catch { /* The owning screen closed. */ }
      });
    }), guestLinkPreload ? url => {
      if (clearing.has(scope.root)) return;
      try { requestOpen(owner, { ...scope, id: randomUUID(), link: { url, sourceId: scope.id, share: true } }); }
      catch { /* The owning screen closed. */ }
    } : undefined);
  }

  async function clearHistory(root: string) {
    // Also fence loads which started before clear but have not enqueued a write yet.
    for (const entry of views.values()) if (entry.scope.root === root) entry.view.discardVisit();
    await history.clear(root);
    historyChanged(root);
  }

  function revokeLaunch(identity: BrowserChannelIdentity) {
    opening.get(identity)?.abort();
    for (const { view } of views.values()) view.revokePi(identity);
  }

  function* grantsFor(identity: BrowserChannelIdentity) {
    for (const { view, owner, scope } of views.values()) {
      if (owner !== identity.owner || !sameBrowserContext(scope, identity)) continue;
      const card = view.sharedCard(identity);
      if (card) yield { view, card };
    }
  }
  const sharedCards = (identity: BrowserChannelIdentity) => [...grantsFor(identity)];

  function contextCards(identity: BrowserChannelIdentity) {
    const cards: { cardId: string; origin: string }[] = [];
    for (const { card } of grantsFor(identity)) {
      const url = browserUrl(card.url);
      if (!url || url.origin.length > 320) continue;
      cards.push({ cardId: card.cardId, origin: url.origin });
      if (cards.length === 8) break;
    }
    return cards;
  }

  async function requireLive(identity: BrowserChannelIdentity, signal: AbortSignal) {
    signal.throwIfAborted();
    const live = await validatePi(identity, () => channels.forgetCore(identity.coreId)).catch(() => false);
    signal.throwIfAborted();
    if (!live || !channels.isActive(identity) || (identity.owner as BrowserWindow).isDestroyed()) {
      throw new Error('This Pi launch is no longer available in The Workspace.');
    }
  }

  const channels = createBrowserChannels<AgentChannel>(() => ({ explicitCardId: false, sessions: createBrowserSessions() }),
    async (identity, state, action, socket, sessionToken) => {
      // Preserve conversation ordering before doing any asynchronous provider check.
      if (action.action === 'session-done') {
        state.sessions.end(sessionToken);
        return { text: 'OK' };
      }
      if (action.action === 'context-list') {
        const cards = await state.sessions.readContext(action.token, socket, async valid => {
          if (clearing.has(identity.root) || grantsFor(identity).next().done) return;
          await requireLive(identity, socket);
          if (valid() && !clearing.has(identity.root)) return contextCards(identity);
        });
        return { text: JSON.stringify({ cards: cards ?? [] }) };
      }
      if (action.action === 'pointer-done') {
        await state.sessions.finishTurn(sessionToken, socket, async ({ session }) => {
          await Promise.all(sharedCards(identity).map(({ view }) => view.finishTurn(session)));
        });
        return { text: 'OK' };
      }
      return state.sessions.run(sessionToken, socket, async (work) => {
        await requireLive(identity, work.signal);
        const { root, taskId, workspaceTabId, moduleId } = identity;
        const owner = identity.owner as BrowserWindow;
        const context: BrowserContext = taskId !== undefined ? { root, taskId } : { root, workspaceTabId };
        const cards = sharedCards(identity);
        if (action.action === 'list') return { text: JSON.stringify({ cards: cards.map(({ card }) => card) }) };
        if (clearing.has(root)) throw new Error('The Workspace is clearing browser data.');

        const { cardId, ...command } = action;
        if (cardId !== undefined) {
          const target = cards.find(({ card }) => card.cardId === cardId);
          if (!target) throw new Error('This Browser card is not shared with this Pi. Use list to see shared cards.');
          return target.view.run(identity, target.card.cardId, command, work);
        }
        if (cards.length) {
          if (state.explicitCardId || cards.length > 1) throw new Error('Specify cardId. Use list to see shared Browser cards.');
          const [{ view, card }] = cards;
          return view.run(identity, card.cardId, command, work);
        }
        if (command.action !== 'open') throw new Error('Share a Browser with this Pi terminal first.');
        if (opening.has(identity)) throw new Error('This Pi is already opening a Browser.');
        const url = browserUrl(command.url)!;
        const controller = new AbortController();
        opening.set(identity, controller);
        const signal = AbortSignal.any([work.signal, controller.signal]);
        try {
          const view = await waitForMount(owner, context, moduleId, signal);
          const approval = AbortSignal.any([signal, view.initialApproval]);
          approval.throwIfAborted();
          const approved = isLocalBrowserUrl(url) || await approveOrigin(owner, url.origin, approval);
          approval.throwIfAborted();
          if (!approved) throw new Error('Browser access was not approved for this origin.');
          await requireLive(identity, approval);
          if (sharedCards(identity).length) throw new Error('This Pi already has a shared Browser. Use list to see shared cards.');
          return await view.openForPi(identity, url, signal);
        } finally { opening.delete(identity); }
      });
    }, watchPiEnd, (identity, state) => {
      state.sessions.suspend();
      revokeLaunch(identity);
    });

  function liveChannel(owner: BrowserWindow, scope: BrowserContext, attachment: string) {
    const endpoint = resolvePi(scope, attachment);
    if (!endpoint) return;
    return channels.access({ ...endpoint, ...scope, owner }, attachment);
  }

  type Recipient = NonNullable<ReturnType<typeof liveChannel>>;
  function sameRecipient(a: Recipient | undefined, b: Recipient | undefined) {
    return Boolean(a && b && a.identity === b.identity && a.signal === b.signal);
  }

  function grantTo(entry: BrowserEntry, live: Recipient, token: string) {
    entry.view.shareWithPi(live.identity, token);
    // Once grants overlap, don't let an omitted ID silently select the survivor.
    if (sharedCards(live.identity).length > 1) live.state.explicitCardId = true;
  }

  function refreshRecipient(identity: BrowserChannelIdentity) {
    for (const { view } of sharedCards(identity)) view.publishState();
  }

  function waitForMount(owner: BrowserWindow, context: BrowserContext, moduleId: string | undefined, signal: AbortSignal) {
    const timeout = 4500;
    const request: BrowserPlacementRequest = { ...context, id: randomUUID(), moduleId, deadline: Date.now() + timeout };
    const wait = AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
    wait.throwIfAborted();
    return new Promise<BrowserView>((resolve, reject) => {
      function finish(view?: BrowserView) {
        pending.delete(request.id);
        wait.removeEventListener('abort', abort);
        if (view) resolve(view);
        else reject(new Error(openUnavailable));
      }
      const abort = () => finish();
      pending.set(request.id, { owner, request, finish });
      wait.addEventListener('abort', abort, { once: true });
      try { requestOpen(owner, request); } catch { finish(); }
    });
  }

  return {
    registerPi(owner: BrowserWindow, context: BrowserContext, endpoint: BrowserPiEndpoint) {
      channels.register({ ...endpoint, ...context, owner });
    },
    attachPi(owner: BrowserWindow, context: BrowserContext, attachment: string) {
      const endpoint = resolvePi(context, attachment);
      if (!endpoint) return false;
      const identity = channels.register({ ...endpoint, ...context, owner }, attachment);
      if (identity) refreshRecipient(identity);
      return Boolean(identity);
    },
    confirmPlacement(owner: BrowserWindow, root: string | undefined, request: unknown) {
      const scope = readBrowserScope(root, request);
      const entry = pendingPlacement(owner, scope);
      return Boolean(entry && entry.request.deadline > Date.now() && !clearing.has(scope.root));
    },
    async command(owner: BrowserWindow, scope: BrowserScope, command: BrowserCommand) {
      const entry = views.get(scope.id);
      if (entry && (entry.owner !== owner || !sameBrowserContext(entry.scope, scope))) throw new Error('Invalid Browser card.');
      if (command.action === 'mount') {
        const requested = pendingPlacement(owner, scope);
        if (command.openRequest && (!requested || entry || requested.request.deadline <= Date.now() || clearing.has(scope.root))) {
          throw new Error(openUnavailable);
        }
        if (!entry) {
          const view = makeView(owner, scope, command.popupPresentation === true);
          views.set(scope.id, { scope, owner, view });
          if (view.popupLayout) view.publishState();
          if (command.openRequest) requested!.finish(view);
        }
        return;
      }
      if (!entry) return;
      if (command.action === 'unmount') {
        pendingPlacement(owner, scope)?.finish();
        views.delete(scope.id);
        closeView(scope.root, entry.view);
        return;
      }
      if (clearing.has(scope.root) && command.action !== 'place' && command.action !== 'stop') {
        throw new Error('The Workspace is clearing browser data. Try again when it finishes.');
      }
      if (command.action === 'share') {
        const view = entry.view;
        const live = liveChannel(owner, scope, command.attachment);
        if (!live) throw new Error('The Pi Browser channel is unavailable. Reattach this Pi or open a new Pi terminal.');
        const deadline = Date.now() + shareChoiceMs;
        await requireLive(live.identity, live.signal);
        if (Date.now() >= deadline || views.get(scope.id) !== entry || entry.view !== view || clearing.has(scope.root)
          || !sameRecipient(live, liveChannel(owner, scope, command.attachment))) throw new Error(shareUnavailable);
        // Synchronous ticket check and grant, after all asynchronous validation.
        grantTo(entry, live, command.token);
        return;
      }
      if (command.action === 'follow-link') {
        const view = entry.view;
        const url = browserUrl(command.url)!;
        const candidates = new Map(command.attachments.map(attachment => [attachment, liveChannel(owner, scope, attachment)]));
        const isCurrent = (attachment: string) => {
          const live = liveChannel(owner, scope, attachment);
          if (sameRecipient(candidates.get(attachment), live)) return live;
        };
        return view.followLink(url, (token, sourceCurrent) => {
          const choose = async (attachment: string, choiceCurrent = sourceCurrent) => {
            const live = isCurrent(attachment);
            if (!live || !choiceCurrent()) return false;
            try { await requireLive(live.identity, live.signal); }
            catch { return false; }
            if (!sameRecipient(live, isCurrent(attachment)) || views.get(scope.id)?.view !== view
              || clearing.has(scope.root) || !foreground(owner) || !choiceCurrent()) return false;
            grantTo(entry, live, token);
            return true;
          };
          // Never switch to a different Pi because one disappeared during load.
          if (candidates.size === 1) { void choose(command.attachments[0]).catch(() => {}); return; }
          const attachments = command.attachments.filter(attachment => isCurrent(attachment));
          if (attachments.length) return { attachments, choose };
        });
      }
      if (command.action === 'choose-link-pi') return entry.view.chooseLinkPi(command.token, command.attachment);
      if (command.action === 'place' && !entry.view.popupLayout) entry.placement = command;
      await entry.view.command(command);
    },
    async popupCommand(owner: BrowserWindow, root: string | undefined, request: unknown, input: unknown) {
      const scope = readBrowserScope(root, request);
      const entry = views.get(scope.id);
      if (!entry || entry.owner !== owner || !sameBrowserContext(entry.scope, scope) || clearing.has(scope.root)) throw new Error(popupUnavailable);
      const { action, token } = (input ?? {}) as Record<string, unknown>;
      if (!isTerminalKey(token)) throw new Error(popupUnavailable);
      if (action === 'present') {
        const { sequence, bounds, chrome, viewport, sharePicker } = input as Record<string, unknown>;
        const boundsRect = readBounds(bounds), chromeRect = readBounds(chrome);
        const viewportRect = readBounds({ ...(viewport as object), x: 0, y: 0 });
        if (typeof sequence !== 'number' || !Number.isSafeInteger(sequence) || sequence <= 0 || !viewportRect
          || boundsRect === undefined || chromeRect === undefined) throw new Error(popupUnavailable);
        return entry.view.popupCommand({ action, token, sequence, bounds: boundsRect, chrome: chromeRect, viewport: viewportRect,
          ...(boundsRect === null && sharePicker === true && { sharePicker: true }) });
      } else if (action === 'close') {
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
      if (!entry || entry.owner !== owner || !sameBrowserContext(entry.scope, scope) || clearing.has(scope.root) || !isTerminalKey(page)) {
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
        for (const [identity, controller] of opening) if (identity.root === root) controller.abort();
        // Destroy live documents (including per-tab sessionStorage) before clearing shared data.
        for (const entry of views.values()) {
          const { owner, scope, view, placement } = entry;
          if (scope.root !== root) continue;
          closeView(root, view);
          entry.view = makeView(owner, scope, view.popupLayout);
          if (placement) void entry.view.command(placement);
          replaced.push(entry);
        }
        const closedViews = Promise.all(closingViews.get(root) ?? []);
        const results = await Promise.allSettled([
          clearHistory(root),
          (async () => {
            await closedViews;
            const session = profile(root);
            await session.clearData();
            await session.cookies.flushStore();
          })(),
        ]);
        if (results.some(result => result.status === 'rejected')) throw new Error('Could not clear browsing data.');
      } finally {
        clearing.delete(root);
        for (const entry of replaced) if (views.get(entry.scope.id) === entry) entry.view.publishState();
      }
    },
    detachPi(attachment: string) {
      const identity = channels.detach(attachment);
      if (identity) refreshRecipient(identity);
    },
    endPi(attachment: string) {
      const identity = channels.detach(attachment);
      if (identity) channels.forget(identity);
    },
    invalidateTaskScope(root: string, taskId: string, directory: BrowserTaskDirectory | undefined) {
      channels.suspendWhere(identity => identity.root === root && identity.taskId === taskId
        && (!directory || !sameBrowserTaskDirectory(identity.taskDirectory, directory)));
    },
    forgetOwner: channels.forgetOwner,
    dispose: channels.closeAll,
    resetViews() {
      channels.suspendWhere(() => true);
      for (const { finish } of pending.values()) finish();
      for (const { scope, view } of views.values()) closeView(scope.root, view);
      views.clear();
    },
  };
}

function createBrowserView(view: WebContentsView, owner: BrowserWindow, scope: BrowserScope, displayedAttachment: (identity: BrowserChannelIdentity) => string | undefined,
  publish: (state: BrowserState) => void, publishFind: (event: BrowserFindEvent) => void, recordVisit: (url: string) => void,
  popupSurface: { View: typeof WebContentsView; session: Session } | undefined,
  offerLink?: (url: string, verify: () => boolean) => void, followGuestLink?: (url: string) => void) {
  const contents = view.webContents;
  // A card that was closed or navigated by the user while an origin prompt
  // was pending cannot subsequently become an automatically granted card.
  const initialApproval = new AbortController();
  const cancelInitialApproval = () => initialApproval.abort(new Error('The Browser is no longer available for this request.'));
  const state = blankState(scope.id);
  type Grant = {
    cardId: string; origin: string; identity: BrowserChannelIdentity; controller: AbortController;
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
  if (popupSurface) layout = { kind: 'source', token: randomUUID() };
  let returningFromPopup = false;
  const popupBlocksSharing = () => returningFromPopup || Boolean(popup?.blocksSharing());
  let shareDocument: string | undefined;
  let sharePickerCover = false;
  const find = createBrowserFind(owner, contents, scope.id, () => !closed && placed && !popup?.active() && Boolean(state.url) && !state.loading
    && !owner.isDestroyed() && !owner.isMinimized() && !contents.isDestroyed() && !contents.isLoadingMainFrame(), publishFind);
  let loadingTimer: ReturnType<typeof setTimeout> | undefined;
  // An issued command is fenced before Electron reports its start. A late
  // did-stop-loading from the previous navigation must not clear that fence.
  type PiOpenNavigation = { origin: string; blocked?: true };
  type ExternalNavigation = { observed: boolean; requested?: string; stopping?: boolean; piOpen?: PiOpenNavigation };
  const piRedirectError = 'Pi open was blocked because the page redirects to another origin.';
  type ExternalInPage = { url: string; stopping?: boolean };
  type ExternalFrame = { url: URL; processId: number; routingId: number };
  let externalNavigation: ExternalNavigation | undefined;
  let externalInPage: ExternalInPage | undefined;
  let externalDocument: (ExternalFrame & { finished: boolean }) | undefined;
  type LinkChoice = { attachments: string[]; choose(attachment: string, current: () => boolean): Promise<boolean> };
  type LinkOpening = { origin: string; navigation: ExternalNavigation; complete: boolean;
    ready(sharePage: string, current: () => boolean): LinkChoice | void };
  let linkOpening: LinkOpening | undefined;
  type ActiveLinkChoice = LinkChoice & { sharePage: string; token: string; deadline: number; current(): boolean; timer?: ReturnType<typeof setTimeout> };
  let linkChoice: ActiveLinkChoice | undefined;
  let linkIntentEpoch = 0;
  function clearLinkChoice(choice = linkChoice) {
    if (!choice || choice !== linkChoice) return false;
    clearTimeout(choice.timer);
    linkChoice = undefined;
    delete state.linkChoice;
    return true;
  }
  function discardLink() { linkIntentEpoch++; linkOpening = undefined; clearLinkChoice(); }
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
  function approvedExternalUrl(requirePlacement = true) {
    if (closed || (requirePlacement && !placed) || !externalDocument?.finished || externalNavigation || externalInPage || contents.isDestroyed() || contents.isLoadingMainFrame()) return;
    // Match both the finished document's frame and the exact committed address.
    const frame = externalFrame();
    if (frame && sameFrame(frame, externalDocument) && frame.url.href === externalDocument.url.href
      && frame.url.href === state.url && (!grant || frame.url.origin === grant.origin)) return frame.url.href;
  }
  function viewportKey() {
    const [width, height] = owner.getContentSize();
    const zoom = owner.webContents.getZoomFactor();
    return { width, height, zoom, key: `${width}:${height}:${zoom}` };
  }
  function sourceIsPresented() {
    return placed && !owner.isDestroyed() && !owner.isMinimized() && (!layout || (layout.kind === 'source'
      && placedLayout?.token === layout.token && placedLayout.viewport === viewportKey().key && layout.page === layoutPage()));
  }
  function shareableSource() {
    if (grant || popupBlocksSharing() || !loaded || state.loading || owner.isDestroyed() || owner.isMinimized()
      || (!popup && !owner.isVisible()) || (!sourceIsPresented() && !sharePickerCover)) return;
    const url = approvedExternalUrl(false);
    if (url) return { url, document: layoutPage() };
  }
  function coverWithPicker(sharePicker?: true) {
    // This cover can preserve a previously displayed document's ticket, never
    // mint one or satisfy the post-popup requirement to show the source again.
    sharePickerCover = Boolean(sharePicker && state.sharePage && shareDocument && shareableSource()?.document === shareDocument);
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
      coverWithPicker(command.sharePicker);
      const invalidate = !sharePickerCover && !layoutCovered && (placed || popup.active());
      layoutCovered = true;
      placed = false;
      placedLayout = undefined;
      view.setVisible(false);
      popup.hide();
      linkOpening = undefined;
      find.reset();
      if (grant) void clearPointer();
      send(invalidate);
      return true;
    }
    if (!Number.isFinite(zoom) || zoom <= 0 || owner.isMinimized()
      || Math.abs(viewport.width * zoom - width) > 2 || Math.abs(viewport.height * zoom - height) > 2) return false;
    function concealCurrent() {
      sharePickerCover = false;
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
      if (!owner.isVisible() || !layout.page || !chrome || chrome.height < browserPopupBarHeight - 1 || chrome.width < 200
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
    sharePickerCover = false;
    layoutCovered = false;
    placedLayout = { token: layout.token, viewport: key, bounds: next };
    find.resume();
    if (!unchanged) send();
    return true;
  }
  function layoutPage() {
    const frame = externalFrame();
    // During a load the current committed source can remain visible (e.g. a
    // beforeunload or auth dialog still needs to be handled). Popup input is
    // separately tied to the settled, non-navigating main document.
    return frame && frame.url.href === state.url
      ? JSON.stringify([frame.url.href, frame.processId, frame.routingId, state.addressRevision]) : undefined;
  }
  function syncLayout(force = false) {
    if (!popup || !layout) return;
    const opened = state.popup?.kind === 'open' ? state.popup : undefined;
    const kind = opened ? 'popup' : 'source';
    // Even after the popup closes, nobody can share the concealed source
    // using a control from the previous presentation.
    if (kind === 'popup') returningFromPopup = true;
    const page = opened ? opened.page?.token : layoutPage();
    const viewport = owner.isDestroyed() ? undefined : viewportKey().key;
    if (!force && kind === layout.kind && page === layout.page && viewport === layoutViewport) return;
    layoutViewport = viewport;
    sharePickerCover = false;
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
      state.popup = popup.state();
      syncLayout(forceLayout);
      state.popupLayout = { token: layout!.token };
      if (returningFromPopup && !popup.blocksSharing() && owner.isVisible() && sourceIsPresented() && approvedExternalUrl()) {
        returningFromPopup = false;
      }
      if (popupBlocksSharing()) state.popupBlocksSharing = true;
      else delete state.popupBlocksSharing;
    }
    const settled = popupBlocksSharing() ? undefined : approvedExternalUrl();
    if (settled) state.externalPage ??= randomUUID();
    else delete state.externalPage;
    const shareable = shareableSource();
    if (!shareable?.document || (sharePickerCover && shareable.document !== shareDocument)) {
      sharePickerCover = false;
      shareDocument = undefined;
      delete state.sharePage;
    } else if (shareable.document !== shareDocument) {
      shareDocument = shareable.document;
      state.sharePage = randomUUID();
    }
    if (linkChoice && (linkChoice.sharePage !== state.sharePage || Date.now() >= linkChoice.deadline)) clearLinkChoice();
    if (linkOpening?.complete && !externalNavigation && !externalInPage && !contents.isLoadingMainFrame()) {
      const intent = linkOpening;
      const verified = popupBlocksSharing() ? undefined : approvedExternalUrl(false);
      if (!loaded || state.loading || !foreground(owner) || !verified || browserUrl(verified)?.origin !== intent.origin) {
        linkOpening = undefined;
      } else if ((settled && state.sharePage) || !layout) {
        // The commit retires the old geometry. Keep this explicit link intent
        // only until its source revision is acknowledged (or is hidden).
        linkOpening = undefined;
        const sharePage = state.sharePage;
        const epoch = linkIntentEpoch;
        const deadline = Date.now() + shareChoiceMs;
        const current = () => Date.now() < deadline && linkIntentEpoch === epoch && state.sharePage === sharePage;
        const choice = settled && sharePage && intent.ready(sharePage, current);
        if (choice && sharePage) {
          const token = randomUUID();
          const published: ActiveLinkChoice = { ...choice, sharePage, token, deadline, current };
          linkChoice = published;
          state.linkChoice = { attachments: choice.attachments, token };
          published.timer = setTimeout(() => { if (clearLinkChoice(published)) send(); }, shareChoiceMs);
          published.timer.unref();
        }
      }
    }
    if (grant) {
      state.shared = true;
      state.sharedAttachment = displayedAttachment(grant.identity);
    } else {
      delete state.shared;
      delete state.sharedAttachment;
    }
    state.canGoBack = contents.navigationHistory.canGoBack();
    state.canGoForward = contents.navigationHistory.canGoForward();
    publish({ ...state });
  };
  const showSource = () => {
    if (!popup) view.setVisible(!closed && placed && Boolean(state.url));
  };

  function startExternalNavigation(observed = false, requested?: string): ExternalNavigation {
    const hadLinkChoice = state.linkChoice;
    discardLink();
    externalInPage = undefined;
    const pending = externalNavigation = { observed, requested };
    popup?.reset(true);
    if (popup || state.externalPage || hadLinkChoice) send();
    return pending;
  }

  function settleExternalAfterTurn(pending: ExternalNavigation | undefined, inPage?: ExternalInPage) {
    // A prevented navigation or stop may not emit did-stop-loading. Wait for
    // Chromium to unwind the callback, without releasing a replacement start.
    if (!pending && !inPage) return;
    const observed = pending?.observed;
    setImmediate(() => {
      if (closed || contents.isDestroyed() || contents.isLoadingMainFrame()) return;
      const settleNavigation = pending && externalNavigation === pending && (pending.stopping || pending.observed === observed);
      const settleInPage = inPage && externalInPage === inPage && !contents.isLoading();
      if (settleNavigation) externalNavigation = undefined;
      if (settleInPage) externalInPage = undefined;
      if (settleNavigation || settleInPage) send();
    });
  }

  function stopLoading() {
    discardLink();
    const pending = externalNavigation;
    const inPage = externalInPage;
    if (pending) pending.stopping = true;
    if (inPage) inPage.stopping = true;
    contents.stop();
    settleExternalAfterTurn(pending, inPage);
  }

  function share(origin: string, identity: BrowserChannelIdentity) {
    if (popupBlocksSharing()) throw new Error(popupSharingUnavailable);
    popup?.reset(false); // A pre-grant input ticket must not survive Stop sharing.
    discardLink();
    discardVisit();
    const shared: Grant = {
      cardId: randomUUID(), origin, identity, controller: new AbortController(),
      document: new AbortController(),
    };
    grant = shared;
    contents.setBackgroundThrottling?.(false);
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
      if (!contents.isDestroyed()) contents.setBackgroundThrottling?.(true);
      void clearPointer();
      send();
    }
  }

  function invalidateDocument() {
    if (!grant) return;
    grant.document.abort(new Error('The shared page navigated. Take a fresh snapshot once it has loaded.'));
    grant.document = new AbortController();
    grant.automation = undefined;
    void clearPointer();
  }

  function revokeForOrigin(url: URL | undefined) {
    if (grant && url?.origin !== grant.origin) revoke();
  }

  function guardNavigation(details: { url: string; isMainFrame: boolean; initiator?: unknown; preventDefault(): void }, redirect = false) {
    const url = browserUrl(details.url);
    const pending = externalNavigation;
    const observed = pending?.observed && !pending.stopping;
    // Chromium's will-redirect throttle runs before requesting the target.
    // Only the observed main-frame loadURL ticket carries a Pi fence; a
    // renderer-initiated or replacement navigation must not inherit it.
    const piOpen = redirect && details.isMainFrame && !details.initiator && pending?.observed ? pending.piOpen : undefined;
    if (url && piOpen && url.origin !== piOpen.origin) {
      piOpen.blocked = true;
      details.preventDefault();
      settleExternalAfterTurn(pending);
      state.error = piRedirectError;
      send();
      return;
    }
    if (details.isMainFrame && linkOpening && observed && linkOpening.origin !== url?.origin) discardLink();
    if (url) {
      // These are synchronous, cancelable Chromium throttle callbacks. An
      // unrelated redirect must not act on a replacement before its start.
      if (details.isMainFrame && (!redirect || observed)) revokeForOrigin(url);
      return;
    }
    details.preventDefault();
    if (!details.isMainFrame || (redirect && !observed)) return;
    if (observed) settleExternalAfterTurn(externalNavigation);
    discardVisit();
    state.error = 'Browser only opens HTTP(S) pages.';
    send();
  }

  lockBrowserSurface(contents);
  if (popupSurface) {
    popup = createBrowserPopups({ ...popupSurface, owner, source: contents, offerLink,
      eligible: () => !grant && !busy && !returningFromPopup && Boolean(approvedExternalUrl()) && foreground(owner) && contents.isFocused()
        && placedLayout?.token === layout?.token && placedLayout?.viewport === viewportKey().key,
      sourceDocument: () => foreground(owner) && !externalNavigation && !externalInPage ? layoutPage() : undefined,
      changed: () => {
        if (closed || contents.isDestroyed()) return;
        if (popup?.active()) {
          find.reset();
          discardLink();
        }
        send();
      },
    });
  } else contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  if (followGuestLink) installBrowserGuestLinks(contents, () => {
    if (busy || !state.externalPage || popup?.active() || !foreground(owner) || !contents.isFocused()) return;
    const url = approvedExternalUrl();
    if (url) return { token: state.externalPage, url };
  }, followGuestLink);
  if (offerLink) contents.on('context-menu', (_event, params) => {
    // Native menu choice opens a detached GET, but never creates a Pi grant.
    // A window-open disposition doesn't prove which guest link was clicked.
    const url = browserUrl(params.linkURL);
    const page = state.externalPage;
    if (!url || !page || !contents.isFocused() || !foreground(owner) || popup?.active()) return;
    offerLink(url.href, () => page === state.externalPage && Boolean(approvedExternalUrl()) && foreground(owner) && !popup?.active());
  });
  contents.on('login', (event) => event.preventDefault());
  contents.on('did-start-navigation', ({ isMainFrame, isSameDocument, url, initiator }) => {
    if (!isMainFrame) return;
    if (isSameDocument) {
      clearLinkChoice();
      // A fragment navigation can be the result of a command, but it does not
      // complete a cross-document navigation already observed by Chromium.
      if (externalNavigation && !externalNavigation.observed) externalNavigation = undefined;
      externalInPage = { url: browserUrl(url)?.href ?? url };
      popup?.reset(true);
      if (popup || state.externalPage) send();
    } else if (externalNavigation && !externalNavigation.observed && externalNavigation.requested === browserUrl(url)?.href
      && (!externalNavigation.piOpen || !initiator)) {
      externalNavigation.observed = true;
    } else {
      navigation++; // A native start not owned by loadURL replaced its result.
      startExternalNavigation(true);
    }
    if (!isSameDocument) {
      const target = browserUrl(url);
      if (target) revokeForOrigin(target);
    }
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
  contents.on('will-redirect', (details) => guardNavigation(details, true));
  // Electron 45 emits this synchronously before sending CommitNavigation.
  // Backstop browser-initiated/native commits that don't go through the
  // renderer's will-frame-navigate throttle (and ignore subframes).
  (contents as EventEmitter).on('-ready-to-commit-navigation', ({ url, isMainFrame }: { url: string; isMainFrame: boolean }) => {
    if (!isMainFrame) return;
    const destination = browserUrl(url);
    if (linkOpening && destination?.origin !== linkOpening.origin) discardLink();
    revokeForOrigin(destination);
  });
  function clearLoadingTimer() {
    clearTimeout(loadingTimer);
    loadingTimer = undefined;
  }
  contents.on('did-start-loading', () => {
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
    if (contents.isLoadingMainFrame()) return; // A late stop cannot settle the replacement.
    clearLoadingTimer();
    if (visit?.started) discardVisit();
    if (externalNavigation?.observed || externalNavigation?.stopping) externalNavigation = undefined;
    if (externalInPage?.stopping) settleExternalAfterTurn(undefined, externalInPage);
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
    clearLinkChoice();
    if (linkOpening && current?.origin !== linkOpening.origin) discardLink();
    if (!inPage || current?.href !== state.url) state.addressRevision++;
    state.url = current?.href ?? '';
    state.error = undefined;
    popup?.reset(true);
    showSource();
    revokeForOrigin(current);
    send();
  };
  contents.on('did-frame-navigate', (_event, url, status, _text, main, processId, routingId) => {
    if (!main || !visit) return;
    const origin = browserUrl(url)?.origin;
    if (!visit.started || visit.commit || !origin || status < 200 || status >= 300 || (grant && origin !== grant.origin)) discardVisit();
    else visit.commit = { origin, processId, routingId };
  });
  contents.on('did-navigate', (_event, url) => {
    if (externalNavigation) delete externalNavigation.piOpen; // The server redirect chain is over at commit.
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
    if (!frame || frame.processId !== processId || frame.routingId !== routingId || frame.url.href !== browserUrl(url)?.href) return;
    if (externalInPage?.url === frame.url.href) externalInPage = undefined;
    if (externalDocument && sameFrame(frame, externalDocument)) externalDocument.url = frame.url;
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
      if (frame && processId != null && processId >= 0 && routingId != null && routingId >= 0
        && (frame.processId !== processId || frame.routingId !== routingId)) return;
      externalDocument = undefined;
      discardLink();
      loaded = false;
      state.error = `Could not load this page (${description}).`;
      send();
    }
  });
  contents.on('render-process-gone', () => {
    find.reset();
    discardLink();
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
  contents.once('destroyed', () => {
    if (closed) return;
    closed = true;
    clearLoadingTimer();
    cancelInitialApproval();
    discardLink();
    discardVisit();
    revoke();
    popup?.reset(true);
    if (!owner.isDestroyed()) owner.contentView.removeChildView(view);
    publish({ ...blankState(scope.id), error: 'The source closed. Open a new Browser card to try again.' });
  });
  view.setVisible(false);
  view.setBounds(hiddenViewport);
  owner.contentView.addChildView(view);

  async function load(url: URL, signal?: AbortSignal, record = false, onIssued?: (pending: ExternalNavigation) => void) {
    signal?.throwIfAborted();
    cancelInitialApproval();
    const pending = startExternalNavigation(false, url.href);
    onIssued?.(pending);
    invalidateDocument();
    const current = ++navigation;
    visit = record ? { requested: url.href, started: false } : undefined;
    const abort = () => {
      if (current === navigation && externalNavigation === pending && !contents.isDestroyed() && contents.isLoadingMainFrame()) stopLoading();
    };
    signal?.addEventListener('abort', abort, { once: true });
    // Keep view/Pi command completion unchanged. History follows the native
    // main-frame commit and finish, not a loadURL promise shared with overlapping loads.
    try { await contents.loadURL(url.href); }
    catch {
      signal?.throwIfAborted();
      // A replacement navigation or an explicit cancellation owns the UI now.
      if (current !== navigation) return;
      throw new Error(pending.piOpen?.blocked ? piRedirectError : state.error ?? 'Could not load this page.');
    }
    finally {
      delete pending.piOpen;
      signal?.removeEventListener('abort', abort);
      // Only a command that did not receive a native navigation start may
      // settle here; native loading owns the later transitions.
      if (externalNavigation === pending && !pending.observed) settleExternalAfterTurn(pending);
    }
    return current === navigation;
  }

  function checkAccess(shared: Grant, signal: AbortSignal, requireReady: boolean) {
    signal.throwIfAborted();
    if (closed || contents.isDestroyed() || popupBlocksSharing() || grant !== shared) throw new Error('This Pi no longer has browser access.');
    if (browserUrl(contents.getURL())?.origin !== shared.origin
      || (requireReady && (externalNavigation || externalInPage || !loaded || contents.isLoadingMainFrame()))) {
      throw new Error('Wait for the shared page to finish loading.');
    }
  }

  async function open(shared: Grant, url: URL, signal: AbortSignal) {
    if (url.origin !== shared.origin) throw new Error('Pi may only open URLs on the shared origin.');
    const piOpen: PiOpenNavigation = { origin: shared.origin };
    const finished = await load(url, signal, false, pending => { pending.piOpen = piOpen; });
    signal.throwIfAborted();
    if (piOpen.blocked) throw new Error(piRedirectError);
    if (!finished) throw new Error('The Browser navigation was replaced or cancelled.');
    // Revoking a grant does not stop a navigation already submitted to
    // Chromium. It does make its result inaccessible, including initial open.
    checkAccess(shared, AbortSignal.any([signal, shared.controller.signal]), false);
    return { text: `Opened ${contents.getURL()}\nBrowser cardId: ${shared.cardId}` };
  }

  return {
    initialApproval: initialApproval.signal,
    popupLayout: Boolean(layout),
    publishState() { send(); },
    suspendPopup(close: boolean) {
      if (close) {
        sharePickerCover = false;
        linkOpening = undefined;
        if (popup) {
          placed = false;
          popup.hide();
          find.reset();
          if (grant) void clearPointer();
        }
        send(true);
      } else popup?.reset(false);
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
    sharedCard(identity: BrowserChannelIdentity) {
      if (closed || popupBlocksSharing() || grant?.identity !== identity) return;
      const approvedPage = browserUrl(state.url)?.origin === grant.origin;
      return { cardId: grant.cardId, url: approvedPage ? state.url : '', title: approvedPage ? state.title : '' };
    },
    async finishTurn(session: AbortSignal) {
      const automation = grant?.automation;
      if (automation?.session !== session || !automation.pointer) return;
      automation.pointer = false;
      await clearPointer(true);
    },
    shareWithPi(identity: BrowserChannelIdentity, token: string) {
      if (popupBlocksSharing()) throw new Error(popupSharingUnavailable);
      if (grant) throw new Error('Stop sharing before granting access to another Pi terminal.');
      if (busy) throw new Error('A previous Browser action is still finishing. Try sharing again after it finishes.');
      const document = shareableSource();
      if (!document || !shareDocument || document.document !== shareDocument || state.sharePage !== token) {
        throw new Error('This Browser page is no longer available for sharing. Review the displayed page and try again.');
      }
      share(new URL(document.url).origin, identity);
    },
    async followLink(url: URL, ready: LinkOpening['ready']) {
      // A loaded card, pending Pi open or user navigation cannot inherit this intent.
      if (closed || popupBlocksSharing() || navigation || externalNavigation || state.url || busy || grant) return;
      let intent: LinkOpening | undefined;
      try {
        await load(url, undefined, false, pending => { linkOpening = intent = { origin: url.origin, navigation: pending, complete: false, ready }; });
        if (intent && linkOpening === intent && intent.navigation.observed) { intent.complete = true; send(); }
      } finally {
        if (linkOpening === intent && !intent?.complete) discardLink();
      }
    },
    async chooseLinkPi(token: string, attachment: string) {
      const choice = linkChoice;
      if (!choice || choice.token !== token || !choice.attachments.includes(attachment)
        || !await choice.choose(attachment, () => linkChoice === choice && choice.current())) {
        if (choice?.token === token && Date.now() >= choice.deadline && clearLinkChoice(choice)) send();
        throw new Error('This link or Pi terminal is no longer available. Review the current page before sharing.');
      }
    },
    async openForPi(identity: BrowserChannelIdentity, url: URL, signal: AbortSignal) {
      signal.throwIfAborted();
      if (closed || popupBlocksSharing() || contents.isDestroyed()) throw new Error('The Browser or Pi terminal is no longer available.');
      if (grant || state.url || state.loading) throw new Error('Share the existing Browser with this Pi terminal first.');
      busy = true;
      const shared = share(url.origin, identity);
      try { return await open(shared, url, signal); }
      catch (error) { if (grant === shared) revoke(); throw error; }
      finally { busy = false; }
    },
    async run(identity: BrowserChannelIdentity, cardId: string, action: BrowserCardAction, work: BrowserSessionWork) {
      const shared = grant;
      if (!shared || shared.identity !== identity || shared.cardId !== cardId) throw new Error('This Pi no longer has browser access.');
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
        if (action.action === 'open') return await open(shared, browserUrl(action.url)!, work.signal);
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
        if (popup) return; // Popup-capable placements require a matching layout revision.
        const bounds = command.bounds;
        const wasPlaced = placed;
        if (!bounds) {
          const wasCovered = sharePickerCover;
          coverWithPicker(command.sharePicker);
          placed = false;
          linkOpening = undefined;
          find.reset();
          view.setVisible(false);
          void clearPointer();
          if (wasPlaced || wasCovered) send();
          return;
        }
        const wasCovered = sharePickerCover;
        sharePickerCover = false;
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
        if (wasPlaced !== placed || wasCovered) send();
      } else if (command.action === 'navigate' || command.action === 'restore') {
        if (command.action === 'restore' && isLegacyManualBrowserId(scope.id)) return;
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
        discardLink();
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
    revokePi(identity: BrowserChannelIdentity) { if (grant?.identity === identity) revoke(); },
    close() {
      if (closed) return;
      clearLoadingTimer();
      closed = true;
      popup?.reset(true);
      find.reset();
      cancelInitialApproval();
      discardLink();
      revoke();
      if (!owner.isDestroyed()) owner.contentView.removeChildView(view);
      if (!contents.isDestroyed()) contents.close();
    },
  };
}
