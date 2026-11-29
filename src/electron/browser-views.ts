import { randomUUID } from 'node:crypto';
import { WebContentsView, type BrowserWindow } from 'electron';
import { browserAddress, browserUrl, isLocalBrowserUrl, type BrowserBounds, type BrowserCommand, type BrowserOpenRequest, type BrowserScope, type BrowserState, type BrowserToolAction } from '../shared/browser';
import { isTerminalKey } from '../shared/desktop-api';
import { automateBrowser, clearBrowserPointer, type BrowserAutomationState } from './browser-automation';
import { createBrowserChannels } from './browser-bridge';
import { browserProfile } from './browser-profile';

type BrowserView = ReturnType<typeof createBrowserView>;
type BrowserEntry = { scope: BrowserScope; owner: BrowserWindow; view: BrowserView; placement?: Extract<BrowserCommand, { action: 'place' }> };
type BrowserTask = Omit<BrowserScope, 'id'>;
type AgentView = BrowserTask & { owner: BrowserWindow; attachment: string };
type ResolvePi = (scope: BrowserTask, attachment: string) => string | undefined;
const taskKey = ({ root, taskId }: BrowserTask) => JSON.stringify([root, taskId]);

export function readBrowserRequest(root: string | undefined, scope: unknown, input: unknown): [BrowserScope, BrowserCommand] {
  const { root: requestedRoot, id, taskId } = (scope ?? {}) as Record<string, unknown>;
  if (!root || requestedRoot !== root || !isTerminalKey(id) || typeof taskId !== 'string' || !taskId || taskId.length > 512) {
    throw new Error('Invalid browser scope.');
  }
  const { action, bounds, attachment, url } = (input ?? {}) as Record<string, unknown>;
  const key = { root, id, taskId };
  if (action === 'mount' || action === 'unmount' || action === 'back' || action === 'forward' || action === 'reload' || action === 'cancel' || action === 'stop') return [key, { action }];
  if (action === 'share' && isTerminalKey(attachment)) return [key, { action, attachment }];
  if (action === 'navigate' && typeof url === 'string' && url.length <= 2048) return [key, { action, url }];
  if (action === 'place') {
    if (bounds === null) return [key, { action, bounds }];
    const { x, y, width, height } = (bounds ?? {}) as Partial<BrowserBounds>;
    if ([x, y, width, height].every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 32_768)) {
      return [key, { action, bounds: { x: x!, y: y!, width: width!, height: height! } }];
    }
  }
  throw new Error('Invalid browser command.');
}

export function createBrowserViews({ resolvePi, publish, requestOpen, approveOrigin }: {
  resolvePi: ResolvePi;
  publish(owner: BrowserWindow, state: BrowserState): void;
  requestOpen(owner: BrowserWindow, request: BrowserOpenRequest): void;
  approveOrigin(owner: BrowserWindow, origin: string, signal: AbortSignal): Promise<boolean>;
}) {
  const views = new Map<string, BrowserEntry>();
  const pending = new Map<string, (view?: BrowserView) => void>();
  const opening = new Map<string, { root: string; controller: AbortController }>();
  const clearing = new Set<string>();

  function sharedWith(channel: string) {
    return [...views.values()].find(({ view }) => view.sharedChannel() === channel)?.view;
  }
  const channels = createBrowserChannels<AgentView>(async (channel, clients, action, signal) => {
    const lives = clients.filter((client) => !client.owner.isDestroyed() && resolvePi(client, client.attachment) === channel);
    const source = lives[0];
    if (!source) throw new Error('Attach this Pi terminal in The Workspace first.');
    if (action.action === 'pointer-done') {
      sharedWith(channel)?.clearPointer(true);
      return { text: 'OK' };
    }
    if (clearing.has(source.root)) throw new Error('The Workspace is clearing browser data.');
    if (opening.has(channel)) throw new Error('This Pi is already opening a Browser.');
    const existing = sharedWith(channel);
    if (existing) return existing.run(channel, action, signal);
    if (action.action !== 'open') throw new Error('Share a Browser with this Pi terminal first.');
    const url = browserUrl(action.url)!;
    const { owner, root, taskId, attachment } = source;
    const controller = new AbortController();
    opening.set(channel, { root, controller });
    signal = AbortSignal.any([signal, controller.signal]);
    try {
      const view = await waitForPlacement(owner, { root, taskId, id: randomUUID(), attachments: lives.map(({ attachment }) => attachment) }, signal);
      signal.throwIfAborted();
      if (!isLocalBrowserUrl(url) && !await approveOrigin(owner, url.origin, signal)) throw new Error('Browser access was not approved for this origin.');
      if (sharedWith(channel)) throw new Error('This Pi already has a shared Browser.');
      return await view.openForPi(channel, attachment, url, signal);
    } finally { opening.delete(channel); }
  });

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
      const channel = resolvePi(client, attachment);
      if (channel) channels.attach(channel, attachment, client);
    },
    async command(owner: BrowserWindow, scope: BrowserScope, command: BrowserCommand) {
      const entry = views.get(scope.id);
      if (entry && taskKey(entry.scope) !== taskKey(scope)) throw new Error('Invalid Browser card.');
      if (command.action === 'mount') {
        if (!entry) {
          const view = createBrowserView(owner, scope, resolvePi, (state) => publish(owner, state));
          views.set(scope.id, { scope, owner, view });
        }
        return;
      }
      if (!entry) return;
      if (command.action === 'unmount') {
        pending.get(scope.id)?.();
        views.delete(scope.id);
        entry.view.close();
        return;
      }
      if (clearing.has(scope.root) && command.action !== 'place' && command.action !== 'stop') {
        throw new Error('The Workspace is clearing browser data. Try again when it finishes.');
      }
      if (command.action === 'share') {
        const channel = resolvePi(scope, command.attachment);
        if (!channel) throw new Error('Open a Pi terminal that supports Browser first.');
        const previous = sharedWith(channel);
        entry.view.shareWithPi(command.attachment, channel);
        if (previous !== entry.view) previous?.revoke();
        return;
      }
      if (command.action === 'place') entry.placement = command;
      await entry.view.command(command);
      if (command.action === 'place' && entry.view.isPlaced()) pending.get(scope.id)?.(entry.view);
    },
    async clearData(root: string) {
      if (clearing.has(root)) throw new Error('The Workspace is already clearing browser data.');
      clearing.add(root);
      const closedViews: Promise<void>[] = [];
      const replaced: BrowserEntry[] = [];
      try {
        for (const entry of opening.values()) if (entry.root === root) entry.controller.abort();
        // Destroy live documents (including per-tab sessionStorage) before clearing shared data.
        for (const entry of views.values()) {
          const { owner, scope, view, placement } = entry;
          if (scope.root !== root) continue;
          const destroyed = view.whenDestroyed();
          view.close();
          closedViews.push(destroyed);
          entry.view = createBrowserView(owner, scope, resolvePi, (state) => publish(owner, state));
          if (placement) void entry.view.command(placement);
          replaced.push(entry);
        }
        await Promise.all(closedViews);
        const profile = browserProfile(root);
        await profile.clearData();
        await profile.cookies.flushStore();
      } finally {
        clearing.delete(root);
        for (const entry of replaced) if (views.get(entry.scope.id) === entry) {
          publish(entry.owner, { id: entry.scope.id, url: '', title: '', loading: false, canGoBack: false, canGoForward: false });
        }
      }
    },
    detachPi(attachment: string) {
      channels.detach(attachment);
      for (const { view } of views.values()) view.detachPi(attachment);
    },
    closeAll() {
      channels.closeAll();
      for (const finish of pending.values()) finish();
      for (const { view } of views.values()) view.close();
      views.clear();
    },
  };
}

function createBrowserView(owner: BrowserWindow, scope: BrowserScope, resolvePi: ResolvePi, publish: (state: BrowserState) => void) {
  const view = new WebContentsView({ webPreferences: {
    session: browserProfile(scope.root), sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, devTools: false, disableDialogs: true,
  } });
  const contents = view.webContents;
  const state: BrowserState = { id: scope.id, url: '', title: '', loading: false, canGoBack: false, canGoForward: false };
  type Grant = { origin: string; attachment: string; channel: string; controller: AbortController; automation: BrowserAutomationState };
  let grant: Grant | undefined;
  let busy = false;
  let closed = false;
  let loaded = false;
  let navigation = 0;
  let placed = false;
  let loadingTimer: ReturnType<typeof setTimeout> | undefined;
  const send = () => {
    if (closed) return;
    state.canGoBack = contents.navigationHistory.canGoBack();
    state.canGoForward = contents.navigationHistory.canGoForward();
    publish({ ...state });
  };

  function share(origin: string, attachment: string, channel: string) {
    const shared: Grant = { origin, attachment, channel, controller: new AbortController(), automation: {} };
    grant = shared;
    state.sharedAttachment = attachment;
    send();
    return shared;
  }

  function clearPointer(settled = false) { clearBrowserPointer(contents, settled); }

  function revoke() {
    const previous = grant;
    grant = undefined;
    previous?.controller.abort(new Error('This Pi no longer has browser access.'));
    if (previous) clearPointer();
    if (state.sharedAttachment) { delete state.sharedAttachment; send(); }
  }

  function guardNavigation(details: { url: string; isMainFrame: boolean; preventDefault(): void }) {
    const url = browserUrl(details.url);
    if (!url) {
      details.preventDefault();
      if (details.isMainFrame) { state.error = 'Browser only opens HTTP(S) pages.'; send(); }
    } else if (details.isMainFrame && grant && url.origin !== grant.origin) {
      details.preventDefault();
      state.error = 'Stop sharing to navigate to another origin.';
      send();
    }
  }

  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('login', (event) => event.preventDefault());
  contents.on('will-frame-navigate', guardNavigation);
  contents.on('will-redirect', guardNavigation);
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
      contents.stop();
      state.loading = false;
      state.error = 'The page took too long to load. Check your connection and try again.';
      send();
    }, 30_000);
    send();
  });
  contents.on('did-stop-loading', () => { clearLoadingTimer(); state.loading = false; send(); });
  function updateTitle(title: string) {
    const next = state.url ? title.replace(/\s+/g, ' ').trim().slice(0, 512) : '';
    if (state.title !== next) { state.title = next; send(); }
  }
  contents.on('page-title-updated', (_event, title) => updateTitle(title));
  contents.on('did-finish-load', () => {
    loaded = Boolean(browserUrl(contents.getURL()));
    if (loaded) updateTitle(contents.getTitle());
  });
  const navigated = (_event: unknown, url: string) => {
    const current = browserUrl(url);
    state.url = current?.href ?? '';
    state.error = undefined;
    view.setVisible(placed && Boolean(current));
    if (grant && current?.origin !== grant.origin) revoke();
    send();
  };
  contents.on('did-navigate', (event, url) => { loaded = false; state.title = ''; navigated(event, url); });
  contents.on('did-navigate-in-page', (event, url, main) => { if (main) navigated(event, url); });
  contents.on('did-fail-load', (_event, code, description, _url, main) => {
    if (main && code !== -3) { loaded = false; state.error = `Could not load this page (${description}).`; send(); }
  });
  contents.on('render-process-gone', () => {
    loaded = false;
    revoke();
    state.loading = false;
    state.title = '';
    state.error = 'The page stopped. Reload to try again.';
    send();
  });
  view.setVisible(false);
  owner.contentView.addChildView(view);

  async function load(url: URL, signal?: AbortSignal) {
    const current = ++navigation;
    const abort = () => {
      if (current === navigation && !contents.isDestroyed() && contents.isLoadingMainFrame()) contents.stop();
    };
    signal?.addEventListener('abort', abort, { once: true });
    try { await contents.loadURL(url.href); }
    catch {
      // A replacement navigation or an explicit cancellation owns the UI now.
      if (current !== navigation) return;
      throw new Error(state.error ?? 'Could not load this page.');
    }
    finally { signal?.removeEventListener('abort', abort); }
  }

  function checkAccess(shared: Grant, signal: AbortSignal, requireReady: boolean) {
    signal.throwIfAborted();
    if (closed || grant !== shared || resolvePi(scope, shared.attachment) !== shared.channel) throw new Error('This Pi no longer has browser access.');
    if (browserUrl(contents.getURL())?.origin !== shared.origin || (requireReady && (!loaded || contents.isLoadingMainFrame()))) {
      throw new Error('Wait for the shared page to finish loading.');
    }
  }

  async function open(shared: Grant, url: URL, signal: AbortSignal) {
    if (url.origin !== shared.origin) throw new Error('Pi may only open URLs on the shared origin.');
    await load(url, signal);
    // loadURL resolves before Chromium clears its loading flag.
    checkAccess(shared, signal, false);
    return { text: `Opened ${contents.getURL()}` };
  }

  return {
    isPlaced: () => placed && !closed && !owner.isMinimized(),
    sharedChannel: () => grant?.channel,
    clearPointer,
    revoke,
    shareWithPi(attachment: string, channel: string) {
      if (grant) throw new Error('Stop sharing before granting access to another Pi terminal.');
      const url = browserUrl(contents.getURL());
      if (!loaded || !url || state.loading) throw new Error('Open a page before sharing.');
      share(url.origin, attachment, channel);
    },
    async openForPi(channel: string, attachment: string, url: URL, signal: AbortSignal) {
      signal.throwIfAborted();
      if (closed || !placed || owner.isMinimized() || resolvePi(scope, attachment) !== channel) throw new Error('The Browser or Pi terminal is no longer available.');
      if (grant || state.url || state.loading) throw new Error('Share the existing Browser with this Pi terminal first.');
      busy = true;
      const shared = share(url.origin, attachment, channel);
      try { return await open(shared, url, AbortSignal.any([signal, shared.controller.signal])); }
      catch (error) { if (grant === shared) revoke(); throw error; }
      finally { busy = false; }
    },
    async run(channel: string, action: BrowserToolAction, signal: AbortSignal) {
      const shared = grant;
      if (!shared || shared.channel !== channel) throw new Error('Share the Browser with this Pi terminal first.');
      signal = AbortSignal.any([signal, shared.controller.signal]);
      if (busy) throw new Error('A browser action is already in progress. Try again after it finishes.');
      const check = () => checkAccess(shared, signal, true);
      check();
      busy = true;
      try {
        if (action.action === 'open') {
          delete shared.automation.screenshot;
          return await open(shared, browserUrl(action.url)!, signal);
        }
        return await automateBrowser(contents, shared.origin, action, shared.automation, check, signal);
      } finally { busy = false; }
    },
    async command(command: BrowserCommand) {
      if (command.action === 'place') {
        const bounds = command.bounds;
        if (!bounds) { placed = false; view.setVisible(false); clearPointer(); return; }
        const zoom = owner.webContents.getZoomFactor();
        const [width, height] = owner.getContentSize();
        const x = Math.min(width, Math.round(bounds.x * zoom));
        const y = Math.min(height, Math.round(bounds.y * zoom));
        const right = Math.min(width, Math.round((bounds.x + bounds.width) * zoom));
        const bottom = Math.min(height, Math.round((bounds.y + bounds.height) * zoom));
        placed = right > x && bottom > y;
        if (placed) view.setBounds({ x, y, width: right - x, height: bottom - y });
        view.setVisible(placed && Boolean(state.url));
      } else if (command.action === 'navigate') {
        const url = browserAddress(command.url);
        if (!url) throw new Error('Enter a web address, such as example.com or localhost:3000.');
        if (grant && grant.origin !== url.origin) revoke();
        else clearPointer();
        await load(url);
      } else if (command.action === 'back' || command.action === 'forward') {
        const history = contents.navigationHistory;
        const back = command.action === 'back';
        if (back ? !history.canGoBack() : !history.canGoForward()) return;
        const target = history.getEntryAtIndex(history.getActiveIndex() + (back ? -1 : 1));
        if (grant && browserUrl(target?.url)?.origin !== grant.origin) revoke();
        else clearPointer();
        navigation++;
        if (back) history.goBack();
        else history.goForward();
      } else if (command.action === 'reload') {
        const url = browserUrl(state.url);
        if (url) { navigation++; clearPointer(); contents.reload(); }
      } else if (command.action === 'cancel') {
        navigation++;
        contents.stop();
        clearLoadingTimer();
        state.loading = false;
        send();
      } else if (command.action === 'stop') revoke();
    },
    whenDestroyed() {
      return contents.isDestroyed() ? Promise.resolve() : new Promise<void>((resolve) => contents.once('destroyed', resolve));
    },
    detachPi(attachment: string) { if (grant?.attachment === attachment) revoke(); },
    close() {
      clearLoadingTimer();
      closed = true;
      revoke();
      if (!owner.isDestroyed()) owner.contentView.removeChildView(view);
      if (!contents.isDestroyed()) contents.close();
    },
  };
}
