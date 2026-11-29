import { webUrl } from './web-url';

export type BrowserBounds = { x: number; y: number; width: number; height: number };
export type BrowserScope = { root: string; taskId: string; id: string };
export type BrowserOpenRequest = BrowserScope & { attachments: string[] };
export type BrowserState = { id: string; url: string; title: string; loading: boolean; canGoBack: boolean; canGoForward: boolean; sharedAttachment?: string; error?: string };
export type BrowserCommand =
  | { action: 'mount' | 'unmount' | 'back' | 'forward' | 'reload' | 'cancel' | 'stop' }
  | { action: 'place'; bounds: BrowserBounds | null }
  | { action: 'navigate'; url: string }
  | { action: 'share'; attachment: string };

export type BrowserToolAction =
  | { action: 'snapshot' }
  | { action: 'screenshot' }
  | { action: 'open'; url: string }
  | { action: 'click'; ref: string }
  | { action: 'fill'; ref: string; text: string };
export type BrowserToolReply = { text: string } | { image: string };

export function browserUrl(value: unknown): URL | undefined {
  if (typeof value === 'string' && value.length <= 2048) return webUrl(value);
}

export function isLocalBrowserUrl(url: URL): boolean {
  return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}

export function browserAddress(value: string): URL | undefined {
  const address = value.trim();
  const explicit = browserUrl(address);
  if (explicit) return explicit;
  // Only infer a scheme for a bare host, with an optional port and path.
  if (!/^(?:\[[\da-f:.]+\]|[^\s\\:/?#@]+)(?::\d+)?(?:[/?#].*)?$/i.test(address)) return;
  const secure = browserUrl(`https://${address}`);
  return secure && isLocalBrowserUrl(secure) ? browserUrl(`http://${address}`) : secure;
}

export function readBrowserToolAction(value: unknown): BrowserToolAction {
  const { action, url, ref, text } = (value ?? {}) as Record<string, unknown>;
  if (action === 'snapshot' || action === 'screenshot') return { action };
  if (action === 'open' && typeof url === 'string' && browserUrl(url)) return { action, url };
  if (typeof ref === 'string' && /^[\da-f-]{36}:[1-9]\d{0,2}$/.test(ref)) {
    if (action === 'click') return { action, ref };
    if (action === 'fill' && typeof text === 'string' && text.length <= 4096) return { action, ref, text };
  }
  throw new Error('Invalid Workspace Browser action. Use an HTTP(S) URL or a ref from a fresh snapshot.');
}
