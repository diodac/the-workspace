import { randomUUID } from 'node:crypto';
import type { BrowserWindow, HandlerDetails, Rectangle, Session, WebContents, WebContentsView, WebPreferences, WindowOpenHandlerResponse } from 'electron';
import { browserUrl, type BrowserPopupControl, type BrowserPopupState } from '../shared/browser';

// IPC scheduling headroom, not a user-facing permission. Electron 45.4.1
// cannot attest that a request was caused by this input; the first request can
// win the slot. Admission never runs alongside a Pi grant or action.
export const browserPopupInputMs = 750;
const initialLoadMs = 30_000;
export const browserPopupPresentationMs = 4_000;
const presentationFailure = 'The popup was closed because the Browser could not display it. Check the source page and try again.';
const adoptionFailure = 'The popup could not be verified. Close and reopen this Browser card to try again.';
const deny = { action: 'deny' } as const;
const notAvailable = 'The popup is no longer available. Check the source page and try again.';

export const browserSurfacePreferences = {
  sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInWorker: false,
  nodeIntegrationInSubFrames: false, webviewTag: false, enableWebSQL: false, webSecurity: true,
  allowRunningInsecureContent: false, javascript: true, zoomFactor: 1, devTools: false,
  disableDialogs: true, navigateOnDragDrop: false, spellcheck: false, plugins: false,
  disableHtmlFullscreenWindowResize: true, focusOnNavigation: false,
} satisfies WebPreferences;

export function lockBrowserSurface(contents: WebContents) {
  // window.moveTo/resizeTo are not allowed to resize the app window or its views.
  contents.on('content-bounds-updated', event => event.preventDefault());
  // Electron's default Bluetooth chooser can select a device without a host UI.
  contents.on('select-bluetooth-device', (event, _devices, select) => {
    event.preventDefault();
    select('');
  });
  contents.on('select-client-certificate', (event, _url, _certificates, select) => {
    event.preventDefault();
    // Electron accepts no argument to decline its default first-certificate choice.
    (select as (certificate?: Parameters<typeof select>[0]) => void)();
  });
}

function committedPage(contents: WebContents) {
  try {
    if (!contents.isDestroyed()) {
      const frame = contents.mainFrame;
      const url = browserUrl(frame.url)?.href;
      if (!frame.detached && !frame.isDestroyed() && url) return { url, process: frame.processId, routing: frame.routingId };
    }
  } catch { /* No verifiable primary frame. */ }
}

type Child = {
  token: string;
  adoptionTimer?: ReturnType<typeof setTimeout>;
  loadTimer?: ReturnType<typeof setTimeout>;
  presentation?: { until: number; timer: ReturnType<typeof setTimeout> };
  contents?: WebContents;
  view?: WebContentsView;
  page?: NonNullable<ReturnType<typeof committedPage>> & { token: string };
  hasCommitted?: true;
};

export function createBrowserPopups({ View, owner, session, source, eligible, sourceDocument, changed, offerLink }: {
  View: typeof WebContentsView; owner: BrowserWindow; session: Session; source: WebContents;
  eligible(): boolean; sourceDocument(): string | undefined; changed(): void;
  offerLink?(url: string, verify: () => boolean): void;
}) {
  let input: { document: string; until: number } | undefined;
  let pressedSpace = false;
  let child: Child | undefined;
  let bounds: Rectangle | undefined;
  let notice: string | undefined;
  const closing = new Set<Promise<void>>();
  // Electron has accepted the request but may not yet have handed us its
  // native child. Closing/timeout retires the presentation, not this fence.
  let creating: Child | undefined;
  const blocksSharing = () => Boolean(child || creating || closing.size);

  function clearInput() {
    input = undefined;
    pressedSpace = false;
  }

  function canRoute() {
    return bounds && !blocksSharing() && eligible();
  }

  function rememberInput() {
    input = undefined;
    if (!canRoute()) return;
    const document = sourceDocument();
    if (document) input = { document, until: performance.now() + browserPopupInputMs };
  }

  // Host WebContents input hooks; no guest preload, DOM event or renderer IPC.
  // Use only one edge per click or key so a press/release pair cannot open twice.
  source.on('before-mouse-event', (event, mouse) => {
    if (mouse.type !== 'mouseDown' && mouse.type !== 'mouseUp') return;
    clearInput();
    if (!event.defaultPrevented && mouse.type === 'mouseUp' && (mouse.button === 'left' || mouse.button === 'middle')) rememberInput();
  });
  source.on('before-input-event', (event, key) => {
    if (event.defaultPrevented || key.isComposing || key.alt || key.meta || key.control) { clearInput(); return; }
    if (key.type === 'keyDown') {
      input = undefined;
      if (key.isAutoRepeat) return;
      pressedSpace = key.key === ' ' && Boolean(canRoute());
      if (key.key === 'Enter') rememberInput();
    } else if (key.type === 'keyUp' && key.key === ' ') {
      if (pressedSpace) rememberInput();
      pressedSpace = false;
    }
  });
  source.on('blur', clearInput);
  source.once('destroyed', () => clearTimeout(creating?.adoptionTimer));

  function retire(contents: WebContents) {
    if (contents.isDestroyed()) return;
    const done = new Promise<void>(resolve => contents.once('destroyed', resolve));
    closing.add(done);
    void done.then(() => {
      closing.delete(done);
      if (!closing.size) changed();
    });
    contents.close({ waitForBeforeUnload: false });
  }

  function finish(target: Child, message?: string) {
    if (child !== target) return;
    child = undefined;
    clearTimeout(target.loadTimer);
    clearPresentation(target);
    if (target.view) {
      target.view.setVisible(false);
      if (!owner.isDestroyed()) owner.contentView.removeChildView(target.view);
    }
    if (target.contents) retire(target.contents);
    notice = message;
    changed();
  }

  function failAdoption(target: Child) {
    if (creating !== target) return;
    clearTimeout(target.adoptionTimer);
    // Do not release `creating`: a native child could still arrive later.
    if (child === target) finish(target, adoptionFailure);
    else {
      notice = adoptionFailure;
      changed();
    }
  }

  function clearPresentation(target: Child) {
    clearTimeout(target.presentation?.timer);
    target.presentation = undefined;
  }

  function awaitPresentation(target: Child) {
    // Do not renew an unacknowledged deadline on history/URL churn.
    if (target.presentation) return;
    const timer = setTimeout(() => finish(target, presentationFailure), browserPopupPresentationMs);
    timer.unref();
    target.presentation = { timer, until: performance.now() + browserPopupPresentationMs };
  }

  function attach(target: Child, guest: WebContents, sourcePage: string) {
    // Never use parsed BrowserWindow options. Adopt *only* Electron's native
    // guest to keep Blink's opener/referrer/method/cookie semantics intact.
    guest.setWindowOpenHandler(() => deny);
    guest.on('login', event => event.preventDefault());
    lockBrowserSurface(guest);
    const guard = (details: { url: string; isMainFrame: boolean; preventDefault(): void }) => {
      if (child === target && browserUrl(details.url)) return;
      details.preventDefault();
      if (details.isMainFrame) finish(target, 'The popup was closed: only HTTP(S) addresses without credentials are allowed.');
    };
    guest.on('will-frame-navigate', guard);
    guest.on('will-redirect', guard);
    if (child !== target || !bounds || sourceDocument() !== sourcePage || guest.session !== session) {
      retire(guest);
      finish(target, notAvailable);
      return;
    }
    target.contents = guest;
    guest.once('destroyed', () => finish(target));
    try {
      // v45.4.1 replaces preferences when adopting an existing WebContents.
      // Repeat the exact policy for the child's later renderer processes.
      target.view = new View({ webContents: guest, webPreferences: { ...browserSurfacePreferences, session } });
      target.view.setVisible(false);
      owner.contentView.addChildView(target.view);
    } catch { finish(target, 'Could not attach the popup.'); return; }
    target.loadTimer = setTimeout(() => finish(target, 'The popup did not open a verifiable page in time.'), initialLoadMs);
    target.loadTimer.unref();
    guest.on('did-start-navigation', ({ isMainFrame }) => {
      if (child !== target || !isMainFrame || !target.page) return;
      // Do not display a new document underneath the previous address.
      target.view?.setVisible(false);
      target.page = undefined;
      target.loadTimer = setTimeout(() => finish(target, 'The popup did not finish navigating in time.'), initialLoadMs);
      target.loadTimer.unref();
      changed();
    });
    function commit(url: string) {
      if (child !== target) return;
      // Chromium starts with an empty document even for an HTTP(S) target.
      // It gets no presentation token and remains hidden until a real commit.
      if (!target.hasCommitted && url === 'about:blank') return;
      const actual = committedPage(guest);
      if (!actual || actual.url !== browserUrl(url)?.href) {
        finish(target, 'The popup was closed: its address could not be verified.');
        return;
      }
      clearTimeout(target.loadTimer);
      target.view?.setVisible(false);
      target.hasCommitted = true;
      target.page = { token: randomUUID(), ...actual };
      awaitPresentation(target);
      changed();
    }
    guest.on('did-navigate', (_event, url) => commit(url));
    guest.on('did-navigate-in-page', (_event, url, main, process, routing) => {
      const live = committedPage(guest);
      if (main && live?.url === browserUrl(url)?.href && live?.process === process && live?.routing === routing) commit(url);
    });
    guest.on('did-fail-load', (_event, code, _description, url, main, process, routing) => {
      if (!main || code === -3) return;
      const page = target.page;
      // A late failure from a superseded frame must not hide a presented page.
      if (page && (browserUrl(url)?.href !== page.url || (process >= 0 && process !== page.process)
        || (routing >= 0 && routing !== page.routing))) return;
      finish(target, 'The popup page could not be loaded.');
    });
    guest.on('render-process-gone', () => finish(target, 'The popup page stopped.'));
    if (offerLink) guest.on('context-menu', (_event, params) => {
      const url = browserUrl(params.linkURL);
      const page = target.page;
      function verify() {
        if (!page || child !== target || target.page !== page || target.presentation || owner.isDestroyed()
          || !owner.isFocused() || !owner.isVisible() || owner.isMinimized() || guest.isDestroyed() || guest.isLoadingMainFrame()) return false;
        const live = committedPage(guest);
        return live?.url === page.url && live.process === page.process && live.routing === page.routing;
      }
      if (url && page && guest.isFocused() && verify()) offerLink(url.href, verify);
    });
  }

  function open(details: HandlerDetails): WindowOpenHandlerResponse {
    const gesture = input;
    clearInput(); // Even a refused request uses the slot.
    if (!gesture || performance.now() >= gesture.until || !canRoute()) return deny;
    const document = sourceDocument();
    if (!document || document !== gesture.document) return deny;
    if (!browserUrl(details.url) || !['foreground-tab', 'background-tab', 'new-window'].includes(details.disposition)) {
      notice = 'Popup blocked: only new HTTP(S) pages without credentials are supported.';
      changed();
      return deny;
    }
    notice = undefined;
    const target: Child = { token: randomUUID() };
    target.adoptionTimer = setTimeout(() => failAdoption(target), initialLoadMs);
    target.adoptionTimer.unref();
    child = creating = target;
    changed();
    return {
      action: 'allow', outlivesOpener: false,
      overrideBrowserWindowOptions: { webPreferences: { ...browserSurfacePreferences, session } },
      createWindow(options) {
        // Electron 45.4.1 supplies a native child and requires that exact
        // WebContents back. It does not emit did-create-window on this path.
        // electron.d.ts omits the injected webContents on this callback type.
        const { webContents } = options as typeof options & { webContents?: WebContents };
        if (!webContents) {
          failAdoption(target);
          throw new Error('Electron did not supply the native popup contents.');
        }
        attach(target, webContents, document);
        if (creating === target) {
          clearTimeout(target.adoptionTimer);
          creating = undefined;
          if (notice === adoptionFailure) notice = undefined;
        }
        changed();
        return webContents;
      },
    };
  }
  source.setWindowOpenHandler(open);

  return {
    active: () => Boolean(child),
    blocksSharing,
    state(): BrowserPopupState {
      if (child) return { kind: 'open', token: child.token,
        page: child.page && { token: child.page.token, url: child.page.url } };
      return { kind: 'idle', notice };
    },
    sourcePosition(next: Rectangle | undefined) {
      bounds = next;
      if (!bounds) clearInput();
    },
    conceal() {
      child?.view?.setVisible(false);
      if (child?.page) awaitPresentation(child);
    },
    hide() {
      bounds = undefined;
      clearInput();
      if (child) finish(child);
    },
    present(expected: string, next: Rectangle, unchanged: boolean) {
      const target = child;
      const page = target?.page;
      if (!target?.view || !target.contents || page?.token !== expected) return false;
      if (target.presentation && performance.now() >= target.presentation.until) {
        finish(target, presentationFailure);
        return false;
      }
      const live = committedPage(target.contents);
      if (!live || live.url !== page.url || live.process !== page.process || live.routing !== page.routing) return false;
      if (!unchanged) {
        target.view.setVisible(false);
        target.view.setBounds(next);
        target.view.setVisible(true);
      }
      clearPresentation(target);
      return true;
    },
    reset(close: boolean) {
      clearInput();
      if (child && (close || !child.contents)) finish(child);
    },
    async whenClosed() { await Promise.all(closing); },
    command({ token }: BrowserPopupControl) {
      if (child?.token === token) finish(child);
    },
  };
}
