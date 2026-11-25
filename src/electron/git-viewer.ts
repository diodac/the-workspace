import { protocol, session } from 'electron';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const scheme = 'workspace-git';
export const viewerOrigin = `${scheme}://viewer`;
protocol.registerSchemesAsPrivileged([{ scheme, privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
export function installGitViewer() {
  // Serve only the isolated build, never the workspace, app renderer or filesystem at large.
  protocol.handle(scheme, async request => {
    const url = new URL(request.url);
    if (url.host !== 'viewer' || request.method !== 'GET' || url.search || !/^\/(?:index\.html|assets\/[\w.-]+\.(?:js|css))$/.test(url.pathname)) return new Response(null, { status: 404 });
    try {
      const bytes = await readFile(join(__dirname, '../git-viewer', url.pathname));
      return new Response(new Uint8Array(bytes), { headers: {
        'Content-Type': url.pathname.endsWith('.js') ? 'application/javascript' : url.pathname.endsWith('.css') ? 'text/css' : 'text/html',
        'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src data:; connect-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'",
        'X-DNS-Prefetch-Control': 'off', 'X-Content-Type-Options': 'nosniff',
      } });
    } catch { return new Response(null, { status: 404 }); }
  });
  session.defaultSession.webRequest.onBeforeRequest((details, done) => {
    const fromViewer = [details.frame?.url, details.referrer].some(url => url === viewerOrigin || url?.startsWith(viewerOrigin + '/'));
    done({ cancel: fromViewer && !details.url.startsWith(viewerOrigin + '/') });
  });
}
