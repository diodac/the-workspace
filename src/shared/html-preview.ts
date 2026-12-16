import type { BrowserBounds } from './browser';

// Browser preview paths are workspace-relative. Exclude hidden entries,
// Windows device names/streams, alternate separators and ambiguous segments.
export function isPreviewPath(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 4096 && value.split('/').every(part =>
    part.length > 0 && !/^[.]|[ .]$|[\\/:*?"<>|\p{Cc}\p{Cf}]/u.test(part)
    && !/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(part));
}

export const isHtmlPreviewPath = (value: unknown): value is string => isPreviewPath(value) && /\.html?$/i.test(value);

export type HtmlPreviewCommand = { action: 'mount'; path: string }
  | { action: 'place'; bounds: BrowserBounds | null }
  | { action: 'unmount' };
