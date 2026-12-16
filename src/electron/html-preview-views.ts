import { protocol, session, WebContentsView, type BrowserWindow, type Session } from 'electron';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { isHtmlPreviewPath } from '../shared/html-preview';
import { previewAsset, previewRequestPath, readPreviewFile } from './html-preview-files';

const scheme = 'workspace-html';
protocol.registerSchemesAsPrivileged([{ scheme, privileges: { standard: true, secure: true, corsEnabled: true } }]);
const htmlLimit = 16 * 1024 * 1024;
const assetLimit = 8 * 1024 * 1024;

type Entry = {
  owner: BrowserWindow; origin: string; directory: string; name: string;
  html?: Uint8Array<ArrayBuffer>; view?: WebContentsView; loaded?: boolean;
};

function destination(url: string) {
  if (!url.startsWith(`${scheme}://`)) return;
  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password || parsed.port) return;
    const path = previewRequestPath(parsed.pathname);
    if (path) return { origin: `${scheme}://${parsed.hostname}`, path };
  } catch { /* Not a preview URL. */ }
}

// Local files never enter the web Browser profile, history or Pi card registry.
export function createHtmlPreviewViews() {
  const entries = new Map<string, Entry>();
  const byOrigin = new Map<string, Entry>();
  const byContents = new Map<number, Entry>();
  let profile: Session | undefined;

  function offlineProfile() {
    if (profile) return profile;
    const next = session.fromPartition('workspace-html-offline', { cache: false });
    next.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
    next.setPermissionCheckHandler(() => false);
    next.setDevicePermissionHandler(() => false);
    next.setDisplayMediaRequestHandler((_request, reply) => reply({}));
    next.setSpellCheckerEnabled(false);
    next.on('will-download', event => event.preventDefault());
    next.webRequest.onBeforeRequest(({ url, webContentsId, method, resourceType }, done) => {
      const target = destination(url);
      const entry = webContentsId === undefined ? undefined : byContents.get(webContentsId);
      const allowed = method === 'GET' && !!target && entry?.origin === target.origin && (resourceType === 'mainFrame'
        ? target.path === entry.name : previewAsset(target.path)?.resource === resourceType);
      done({ cancel: !allowed });
    });
    next.protocol.handle(scheme, async request => {
      const target = destination(request.url);
      const entry = target && byOrigin.get(target.origin);
      const notFound = () => new Response(null, { status: 404 });
      if (!target || !entry?.html || request.method !== 'GET') return notFound();
      const document = target.path === entry.name;
      const asset = document ? undefined : previewAsset(target.path);
      if (!document && !asset) return notFound();
      try {
        const body = document ? entry.html : await readPreviewFile(entry.directory, target.path, assetLimit);
        if (byOrigin.get(target.origin) !== entry) return notFound();
        return new Response(body, { headers: {
          'Content-Type': asset?.type ?? 'text/html; charset=utf-8',
          'Content-Security-Policy': `sandbox; default-src 'none'; script-src 'none'; style-src 'unsafe-inline' ${entry.origin}; img-src ${entry.origin} data:; font-src ${entry.origin}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
          'Connection-Allowlist': '(response-origin)',
          'Access-Control-Allow-Origin': '*', // Local assets in the sandbox's opaque origin.
          'X-DNS-Prefetch-Control': 'off', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store',
        } });
      } catch { return notFound(); }
    });
    profile = next;
    return next;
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

  function place(entry: Entry, value: unknown) {
    const { owner, view } = entry;
    if (!view || owner.isDestroyed()) return;
    if (value === null || !entry.loaded) { view.setVisible(false); return; }
    const bounds = value as Record<string, unknown> | undefined;
    const valid = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 32768;
    const { x, y, width, height } = bounds ?? {};
    if (!valid(x) || !valid(y) || !valid(width) || !valid(height)) throw new Error('Invalid local Browser bounds.');
    const zoom = owner.webContents.getZoomFactor();
    const [maxWidth, maxHeight] = owner.getContentSize();
    const left = Math.min(maxWidth, Math.round(x * zoom));
    const top = Math.min(maxHeight, Math.round(y * zoom));
    const right = Math.min(maxWidth, Math.round((x + width) * zoom));
    const bottom = Math.min(maxHeight, Math.round((y + height) * zoom));
    const visible = right > left && bottom > top;
    if (visible) view.setBounds({ x: left, y: top, width: right - left, height: bottom - top });
    view.setVisible(visible);
  }

  return {
    reset() { for (const id of entries.keys()) close(id); },
    hide(owner: BrowserWindow) { for (const entry of entries.values()) if (entry.owner === owner) place(entry, null); },
    async command(owner: BrowserWindow, root: string, id: string, command: unknown) {
      const input = (command ?? {}) as { action?: unknown; path?: unknown; bounds?: unknown };
      const existing = entries.get(id);
      if (existing && existing.owner !== owner) throw new Error('Invalid local Browser surface.');
      if (input.action === 'unmount') { close(id); return; }
      if (input.action === 'place') { if (existing) place(existing, input.bounds); return; }
      if (input.action !== 'mount' || existing || !isHtmlPreviewPath(input.path) || entries.size >= 16) {
        throw new Error('Invalid local Browser preview request.');
      }
      const folders = input.path.split('/');
      const name = folders.pop()!;
      const entry: Entry = { owner, origin: `${scheme}://${randomUUID()}`, directory: join(root, ...folders), name };
      entries.set(id, entry);
      try {
        const html = await readPreviewFile(entry.directory, entry.name, htmlLimit);
        if (entries.get(id) !== entry || owner.isDestroyed()) return;
        entry.html = html;
        const view = entry.view = new WebContentsView({ webPreferences: {
          session: offlineProfile(), sandbox: true, nodeIntegration: false, contextIsolation: true,
          webSecurity: true, javascript: false, devTools: false, disableDialogs: true, navigateOnDragDrop: false, spellcheck: false,
        } });
        view.setVisible(false);
        const contents = view.webContents;
        const documentUrl = `${entry.origin}/${encodeURIComponent(entry.name)}`;
        contents.setWindowOpenHandler(() => ({ action: 'deny' }));
        contents.on('will-navigate', event => event.preventDefault());
        contents.on('will-frame-navigate', event => event.preventDefault());
        contents.on('will-redirect', event => event.preventDefault());
        // Chromium can reject an offline navigation before will-navigate and
        // commit an error page. Restore only our in-memory document, with a
        // bounded recovery so a malformed document cannot loop indefinitely.
        let recovered = false;
        contents.on('did-fail-load', (_event, code, _description, url, mainFrame) => {
          if (!mainFrame || code === -3 || url === documentUrl || !entry.loaded || recovered) return;
          recovered = true;
          setImmediate(() => {
            if (entries.get(id) !== entry || contents.isDestroyed()) return;
            void contents.loadURL(documentUrl).catch(() => {});
          });
        });
        contents.on('will-attach-webview', event => event.preventDefault());
        contents.on('render-process-gone', () => { if (entries.get(id) === entry) close(id); });
        byOrigin.set(entry.origin, entry);
        byContents.set(contents.id, entry);
        owner.contentView.addChildView(view);
        await contents.loadURL(documentUrl);
        if (entries.get(id) === entry) entry.loaded = true;
      } catch (error) {
        if (entries.get(id) === entry) close(id);
        throw error;
      }
    },
  };
}
