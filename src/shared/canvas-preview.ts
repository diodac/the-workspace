import type { BrowserBounds } from './browser';

export type CanvasCommand =
  | { action: 'mount'; href: string }
  | { action: 'place'; bounds: BrowserBounds | null }
  | { action: 'unmount' };

// Pi and other Markdown terminals put the link destination into OSC 8, not
// necessarily a URL. Never infer a Canvas from its visible caption.
export function parseCanvasLink(value: unknown): { path: string; project: string; name: string } | undefined {
  if (typeof value !== 'string' || value.length > 4096) return;
  const uri = /^(?:file:\/\/(?:localhost)?|(?:cursor|vscode|vscode-insiders):\/\/file)(\/[^?#]*)$/i.exec(value);
  const raw = uri?.[1] ?? value;
  if (!raw.startsWith('/') || /%(?:2f|5c)/i.test(raw)) return;
  let path: string;
  try { path = decodeURIComponent(raw); } catch { return; }
  if (/[\\\x00-\x1f\x7f]/.test(path) || path.slice(1).split('/').some(part => !part || part === '.' || part === '..')) return;
  const match = /\/\.cursor\/projects\/([^/]+)\/canvases\/([^/]+\.canvas\.tsx)$/.exec(path);
  if (match) return { path, project: match[1], name: match[2] };
}
