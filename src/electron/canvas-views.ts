import { app, protocol, session, WebContentsView, type BrowserWindow } from 'electron';
import { randomUUID } from 'node:crypto';
import type { BrowserBounds } from '../shared/browser';
import { parseCanvasLink } from '../shared/canvas-preview';
import { compileCanvas, loadCanvasRuntime, readCanvasSource } from './canvas-source';

const scheme = 'workspace-canvas';
protocol.registerSchemesAsPrivileged([{ scheme, privileges: { standard: true, secure: true, corsEnabled: true, supportFetchAPI: true } }]);

const html = '<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module" src="/boot.js"></script>';
const bootstrap = `
// Register before importing either SDK or artifact, and keep the native
// methods private so later page-world prototype changes do not affect them.
const prevent = Function.call.bind(Event.prototype.preventDefault);
const stop = Function.call.bind(Event.prototype.stopImmediatePropagation);
for (const type of ['dragenter', 'dragover', 'drop', 'paste']) {
  addEventListener(type, event => { prevent(event); stop(event); }, { capture: true, passive: false });
}
// Document stream APIs can implicitly replace the document and its listeners.
for (const name of ['open', 'write', 'writeln']) {
  Object.defineProperty(Document.prototype, name, { value: () => { throw new Error('Document replacement is disabled.'); }, writable: false, configurable: false });
}
try {
  // Refuse to import any artifact if Chromium did not apply the WebRTC block.
  const pc = new RTCPeerConnection({ iceServers: [] });
  try {
    pc.createDataChannel('policy-check');
    await pc.setLocalDescription(await pc.createOffer());
    for (let i = 0; i < 10 && pc.iceConnectionState !== 'failed'; ++i) await new Promise(resolve => setTimeout(resolve, 50));
    if (pc.iceConnectionState !== 'failed') throw new Error();
  } finally { pc.close(); }
  const { mountCanvas } = await import('./sdk.js');
  await mountCanvas(new URL('./artifact.js', import.meta.url).href);
} catch { document.querySelector('#root').textContent = 'Could not start the isolated Canvas preview.'; }
`;

type Entry = {
  owner: BrowserWindow; origin: string; view?: WebContentsView;
  runtime?: string; module?: string; loaded?: boolean;
};

function readBounds(value: unknown): BrowserBounds | null {
  if (value === null) return null;
  const { x, y, width, height } = (value ?? {}) as Partial<BrowserBounds>;
  const valid = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 32768;
  if (!valid(x) || !valid(y) || !valid(width) || !valid(height)) throw new Error('Invalid Canvas bounds.');
  return { x, y, width, height };
}

export function createCanvasViews() {
  const entries = new Map<string, Entry>();
  const byOrigin = new Map<string, Entry>();
  const byContents = new Map<number, Entry>();
  let profile: Electron.Session | undefined;

  function canvasProfile() {
    if (profile) return profile;
    const next = session.fromPartition('workspace-canvas-offline', { cache: false });
    next.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
    next.setPermissionCheckHandler(() => false);
    next.setDevicePermissionHandler(() => false);
    next.setDisplayMediaRequestHandler((_request, reply) => reply({}));
    next.setSpellCheckerEnabled(false);
    next.on('will-download', event => event.preventDefault());
    const pages = new Set(['/index.html', '/boot.js', '/sdk.js', '/artifact.js']);
    next.webRequest.onBeforeRequest(({ url, webContentsId, method }, done) => {
      const entry = webContentsId === undefined ? undefined : byContents.get(webContentsId);
      if (!entry || method !== 'GET' || !url.startsWith(entry.origin + '/') || !pages.has(url.slice(entry.origin.length))) return done({ cancel: true });
      done({ cancel: false });
    });
    next.protocol.handle(scheme, request => {
      const url = new URL(request.url);
      const origin = `${scheme}://${url.host}`;
      const entry = byOrigin.get(origin);
      if (request.method !== 'GET' || request.url !== origin + url.pathname || !entry?.runtime || entry.module === undefined || !pages.has(url.pathname)) {
        return new Response(null, { status: 404 });
      }
      const document = url.pathname === '/index.html';
      return new Response(document ? html : url.pathname === '/boot.js' ? bootstrap : url.pathname === '/sdk.js' ? entry.runtime : entry.module, {
        headers: {
          'Content-Type': document ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8',
          'Content-Security-Policy': `sandbox allow-scripts; default-src 'none'; script-src ${origin}/boot.js ${origin}/sdk.js ${origin}/artifact.js; style-src 'unsafe-inline'; img-src data: blob:; frame-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
          // CSP connect-src and webRequest alone do not cover Chromium P2P.
          'Connection-Allowlist': '(response-origin)',
          'Access-Control-Allow-Origin': '*', // Scripts are loaded by a sandboxed, opaque document.
          'X-DNS-Prefetch-Control': 'off', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store',
        },
      });
    });
    profile = next;
    return profile;
  }

  function close(id: string) {
    const entry = entries.get(id);
    if (!entry) return;
    entries.delete(id);
    byOrigin.delete(entry.origin);
    const { owner, view } = entry;
    if (!view) return;
    byContents.delete(view.webContents.id);
    if (!owner.isDestroyed()) owner.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close({ waitForBeforeUnload: false });
  }

  function place(entry: Entry, bounds: BrowserBounds | null) {
    const { owner, view } = entry;
    if (!view) return;
    if (!bounds || !entry.loaded) { view.setVisible(false); return; }
    const zoom = owner.webContents.getZoomFactor();
    const [width, height] = owner.getContentSize();
    const x = Math.min(width, Math.round(bounds.x * zoom));
    const y = Math.min(height, Math.round(bounds.y * zoom));
    const right = Math.min(width, Math.round((bounds.x + bounds.width) * zoom));
    const bottom = Math.min(height, Math.round((bounds.y + bounds.height) * zoom));
    const visible = right > x && bottom > y;
    if (visible) view.setBounds({ x, y, width: right - x, height: bottom - y });
    view.setVisible(visible);
  }

  return {
    reset() { for (const id of entries.keys()) close(id); },
    hide(owner: BrowserWindow) { for (const entry of entries.values()) if (entry.owner === owner) place(entry, null); },
    async command(owner: BrowserWindow, id: string, command: unknown) {
      const input = (command ?? {}) as { action?: unknown; href?: unknown; bounds?: unknown };
      const existing = entries.get(id);
      if (existing && existing.owner !== owner) throw new Error('Invalid Canvas surface.');
      if (input.action === 'unmount') { close(id); return; }
      if (input.action === 'place') { if (existing) place(existing, readBounds(input.bounds)); return; }
      if (input.action !== 'mount' || existing || !parseCanvasLink(input.href) || entries.size >= 16) throw new Error('Invalid Canvas preview request.');
      // Security gate: re-audit the connection policy and file chooser guards
      // on Electron upgrades, before permitting any Canvas code to execute.
      if (process.platform !== 'darwin' || process.versions.electron !== '45.4.1') throw new Error('Canvas preview is not supported on this Electron build.');

      const entry: Entry = { owner, origin: `${scheme}://${randomUUID()}` };
      entries.set(id, entry);
      try {
        const { module, kit } = await compileCanvas(await readCanvasSource(app.getPath('home'), input.href));
        const runtime = await loadCanvasRuntime(kit);
        if (entries.get(id) !== entry || owner.isDestroyed()) return;
        entry.runtime = runtime;
        entry.module = module;
        const view = entry.view = new WebContentsView({ webPreferences: {
          session: canvasProfile(), sandbox: true, nodeIntegration: false, contextIsolation: true,
          webSecurity: true, devTools: false, disableDialogs: true, navigateOnDragDrop: false, spellcheck: false,
        } });
        view.setVisible(false);
        const contents = view.webContents;
        contents.setWindowOpenHandler(() => ({ action: 'deny' }));
        contents.on('will-frame-navigate', event => event.preventDefault());
        contents.on('will-redirect', event => event.preventDefault());
        contents.on('will-attach-webview', event => event.preventDefault());
        contents.on('render-process-gone', () => { if (entries.get(id) === entry) close(id); });
        contents.debugger.on('detach', () => { if (entries.get(id) === entry) close(id); });
        byOrigin.set(entry.origin, entry);
        byContents.set(contents.id, entry);
        owner.contentView.addChildView(view);
        try {
          // Give CDP a renderer target before installing the guards. The blank
          // document is trusted and the artifact document is not yet loaded.
          await contents.loadURL('about:blank');
          if (entries.get(id) !== entry) return;
          contents.debugger.attach('1.3');
          await contents.debugger.sendCommand('Page.setInterceptFileChooserDialog', { enabled: true, cancel: true });
          if (entries.get(id) !== entry) return;
          await contents.loadURL(`${entry.origin}/index.html`);
          entry.loaded = true;
        } catch { throw new Error('Could not start the isolated Canvas preview.'); }
      } catch (error) {
        if (entries.get(id) === entry) close(id);
        throw error;
      }
    },
  };
}
