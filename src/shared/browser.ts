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

export const browserKeys = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', 'Escape', 'Tab', 'Space', 'Home', 'End', 'PageUp', 'PageDown'] as const;
export type BrowserKey = typeof browserKeys[number];
export const browserScreenshotLimit = 1200;

export type BrowserToolAction =
  | { action: 'snapshot' }
  | { action: 'screenshot' }
  | { action: 'open'; url: string }
  | { action: 'click'; ref: string }
  | { action: 'click-point'; screenshotId: string; x: number; y: number }
  | { action: 'press'; ref: string; key: BrowserKey }
  | { action: 'fill'; ref: string; text: string };
export type BrowserToolReply = { text: string } | { image: string; screenshotId: string; width: number; height: number };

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
  const { action, url, ref, text, key, screenshotId, x, y } = (value ?? {}) as Record<string, unknown>;
  if (action === 'snapshot' || action === 'screenshot') return { action };
  if (action === 'open' && typeof url === 'string' && browserUrl(url)) return { action, url };
  const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  const pixel = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < browserScreenshotLimit;
  if (action === 'click-point' && typeof screenshotId === 'string' && new RegExp(`^${uuid}$`).test(screenshotId) && pixel(x) && pixel(y)) {
    return { action, screenshotId, x, y };
  }
  if (typeof ref === 'string' && new RegExp(`^${uuid}:[1-9]\\d{0,2}$`).test(ref)) {
    if (action === 'click') return { action, ref };
    if (action === 'press' && browserKeys.includes(key as BrowserKey)) return { action, ref, key: key as BrowserKey };
    if (action === 'fill' && typeof text === 'string' && text.length <= 4096) return { action, ref, text };
  }
  throw new Error('Invalid Workspace Browser action. Use an HTTP(S) URL, a ref from a fresh snapshot, or a point from a fresh screenshot.');
}
