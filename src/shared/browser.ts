import { webUrl } from './web-url';
import { locatorOperations, locatorStates, readBrowserLocator, type BrowserLocator, type BrowserLocatorState } from './browser-locator';

export type BrowserBounds = { x: number; y: number; width: number; height: number };
export type BrowserContext = { root: string } & ({ taskId: string; workspaceTabId?: never } | { workspaceTabId: string; taskId?: never });
export type BrowserScope = BrowserContext & { id: string };
export type BrowserTaskDirectory = { path: string; dev: string; ino: string };
export const sameBrowserTaskDirectory = (a: BrowserTaskDirectory | undefined, b: BrowserTaskDirectory | undefined) =>
  a?.path === b?.path && a?.dev === b?.dev && a?.ino === b?.ino;
export type BrowserPiEndpoint = { path: string; coreId: string; address: string; moduleId?: string; taskDirectory?: BrowserTaskDirectory };
export type BrowserLaunchEnd = 'terminal-exit' | 'core-mismatch';
export type BrowserPlacementRequest = BrowserScope & { moduleId?: string; deadline: number };
export type BrowserOpenRequest = BrowserPlacementRequest | (BrowserScope & { link: { url: string; sourceId: string; share?: true } });
export type BrowserLinkIntent = { url: string; attachments: string[] };
export const sameBrowserContext = (a: BrowserContext, b: BrowserContext) =>
  a.root === b.root && a.taskId === b.taskId && a.workspaceTabId === b.workspaceTabId;
export type BrowserVisit = { origin: string; visitedAt: number };
export type BrowserState = {
  id: string; url: string; addressRevision: number; title: string; loading: boolean; canGoBack: boolean; canGoForward: boolean;
  externalPage?: string; sharePage?: string; shared?: true; sharedAttachment?: string; error?: string;
  linkChoice?: { token: string; attachments: string[] };
  popup?: BrowserPopupState; popupLayout?: { token: string };
};
export const browserPopupBarHeight = 72;
// Legacy in-memory Browser tabs used a v8 UUID. Never restore their addresses.
export const isLegacyManualBrowserId = (id: string) => id[14] === '8';
export type BrowserPopupState =
  | { kind: 'idle'; notice?: string }
  | { kind: 'open'; token: string; selected: boolean; page?: { token: string; url: string } };
export type BrowserPopupTab = 'source' | 'popup';
export type BrowserPopupControl = { action: 'close'; token: string } | { action: 'select'; token: string; tab: BrowserPopupTab };
export type BrowserPopupCommand = BrowserPopupControl
  | { action: 'present'; token: string; sequence: number; bounds: BrowserBounds | null; sharePicker?: true; popover?: true;
      chrome: BrowserBounds | null; viewport: { width: number; height: number } };
export const browserFindTextLimit = 256;
export type BrowserFindCommand = { session: string } & (
  | { action: 'find-open'; fromGuest: boolean }
  | { action: 'find-query'; token: string; text: string }
  | { action: 'find-step'; token: string; forward: boolean }
  | { action: 'find-close'; restorePageFocus: boolean }
);
export type BrowserFindEvent = { id: string } & (
  | { kind: 'shortcut' }
  | { kind: 'reset'; session: string }
  | { kind: 'result'; session: string; token: string; matches: number; active: number }
);
export type BrowserCommand = BrowserFindCommand
  | { action: 'mount'; popupPresentation?: true; openRequest?: true }
  | { action: 'unmount' | 'back' | 'forward' | 'reload' | 'cancel' | 'stop' }
  | { action: 'place'; bounds: BrowserBounds | null; sharePicker?: true }
  | { action: 'navigate' | 'restore'; url: string }
  | { action: 'share'; attachment: string; token: string }
  | ({ action: 'follow-link' } & BrowserLinkIntent)
  | { action: 'choose-link-pi'; token: string; attachment: string };

export const browserKeys = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', 'Escape', 'Tab', 'Space', 'Home', 'End', 'PageUp', 'PageDown'] as const;
export type BrowserKey = typeof browserKeys[number];
export const browserScreenshotLimit = 1200;
export const browserScrollDirections = ['up', 'down', 'left', 'right'] as const;
export type BrowserScrollDirection = typeof browserScrollDirections[number];
export const browserScrollDefault = 600;
export const browserScrollLimit = 1200;
export const browserSelectValueLimit = 4096;
export const browserWaitDefault = 5_000;
export const browserWaitLimit = 30_000;
export const browserDomId = /^[A-Za-z0-9_:.\-]{1,160}$/;

export type BrowserSnapshotScope = { type: 'form' | 'dialog' } & ({ name: string } | { id: string });
export type BrowserWaitCondition =
  | { kind: 'text-present' | 'text-absent'; text: string }
  | { kind: 'element-gone'; id: string }
  | { kind: 'control-ready'; label: string };

export type BrowserLocatorAction = { action: 'locator'; locator: BrowserLocator; timeoutMs: number } & (
  | { operation: 'fill'; text: string }
  | { operation: 'press'; key: BrowserKey }
  | { operation: 'select'; option: { value: string } | { label: string } }
  | { operation: 'wait'; state: BrowserLocatorState }
  | { operation: 'click' | 'dblclick' | 'hover' | 'check' | 'uncheck' | 'scroll-into-view' | 'count' }
);
export type BrowserAriaSnapshot = { action: 'aria-snapshot'; locator?: BrowserLocator };
export type BrowserCardAction =
  | BrowserLocatorAction | BrowserAriaSnapshot
  | { action: 'snapshot'; scope?: BrowserSnapshotScope }
  | { action: 'wait'; until: BrowserWaitCondition; scope?: BrowserSnapshotScope; timeoutMs: number }
  | { action: 'screenshot' }
  | { action: 'diagnostics' }
  | { action: 'open'; url: string }
  | { action: 'click'; ref: string }
  | { action: 'click-point'; screenshotId: string; x: number; y: number }
  | { action: 'press'; ref: string; key: BrowserKey }
  | { action: 'fill'; ref: string; text: string }
  | { action: 'scroll'; ref?: string; direction: BrowserScrollDirection; pixels: number }
  | { action: 'hover'; ref: string }
  | { action: 'select'; ref: string; value: string };
export type BrowserToolAction = { action: 'list' } | { action: 'diagnostics'; cardId: string }
  | (Exclude<BrowserCardAction, { action: 'diagnostics' }> & { cardId?: string });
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

const nonempty = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max && Boolean(value.trim());
const validId = (value: unknown): value is string => typeof value === 'string' && browserDomId.test(value);
const fields = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const only = (value: object, allowed: string[]) => Object.keys(value).every(key => allowed.includes(key));

function readScope(value: unknown): BrowserSnapshotScope {
  const scope = fields(value);
  const { type, name, id } = scope;
  if (type === 'form' || type === 'dialog') {
    if (nonempty(name, 160) && only(scope, ['type', 'name'])) return { type, name };
    if (validId(id) && only(scope, ['type', 'id'])) return { type, id };
  }
  throw new Error('Invalid browser scope. Use a form or dialog with exactly one name or DOM id.');
}

function readWaitCondition(value: unknown): BrowserWaitCondition {
  const until = fields(value);
  const { kind, text, label, id } = until;
  if ((kind === 'text-present' || kind === 'text-absent') && nonempty(text, 512) && only(until, ['kind', 'text'])) return { kind, text };
  if (kind === 'element-gone' && validId(id) && only(until, ['kind', 'id'])) return { kind, id };
  if (kind === 'control-ready' && nonempty(label, 160) && only(until, ['kind', 'label'])) return { kind, label };
  throw new Error('Invalid browser wait condition. Use text-present, text-absent, element-gone, or control-ready with its matching target.');
}

const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const isUuid = (value: unknown): value is string => typeof value === 'string' && value.length === 36 && new RegExp(`^${uuid}$`).test(value);

export function readBrowserToolAction(value: unknown): BrowserToolAction {
  const { cardId, ...input } = fields(value);
  if (input.action === 'list') {
    if (cardId !== undefined || !only(input, ['action'])) throw new Error('Browser list does not take parameters.');
    return { action: 'list' };
  }
  if (input.action === 'diagnostics') {
    if (!isUuid(cardId) || !only(input, ['action'])) throw new Error('Browser diagnostics requires an explicit cardId from list and no other parameters.');
    return { action: 'diagnostics', cardId };
  }
  if (cardId === undefined) return readBrowserCardAction(input);
  if (!isUuid(cardId)) throw new Error('Invalid Browser cardId. Use an ID returned by list.');
  return { ...readBrowserCardAction(input), cardId };
}

function readBrowserCardAction(input: Record<string, unknown>): Exclude<BrowserCardAction, { action: 'diagnostics' }> {
  const { action, url, ref, text, key, screenshotId, x, y, scope, until, timeoutMs = browserWaitDefault } = input;
  if (action === 'aria-snapshot' && only(input, ['action', 'locator'])) {
    return { action, ...(input.locator !== undefined && { locator: readBrowserLocator(input.locator) }) };
  }
  if (action === 'locator') {
    const { operation, locator, option, state = 'visible' } = input;
    if (typeof timeoutMs !== 'number' || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > browserWaitLimit) throw new Error('Invalid Playwright timeout.');
    const base = { action, locator: readBrowserLocator(locator), timeoutMs } as const;
    const keys = ['action', 'locator', 'timeoutMs', 'operation'];
    if (operation === 'fill' && typeof text === 'string' && text.length <= 4096 && only(input, [...keys, 'text'])) return { ...base, operation, text };
    if (operation === 'press' && browserKeys.includes(key as BrowserKey) && only(input, [...keys, 'key'])) return { ...base, operation, key: key as BrowserKey };
    if (operation === 'select' && only(input, [...keys, 'option'])) {
      const selector = fields(option);
      if (typeof selector.value === 'string' && selector.value.length <= browserSelectValueLimit && only(selector, ['value'])) return { ...base, operation, option: { value: selector.value } };
      if (nonempty(selector.label, 512) && only(selector, ['label'])) return { ...base, operation, option: { label: selector.label } };
    }
    if (operation === 'wait' && locatorStates.includes(state as BrowserLocatorState) && only(input, [...keys, 'state'])) return { ...base, operation, state: state as BrowserLocatorState };
    if (locatorOperations.includes(operation as typeof locatorOperations[number]) && operation !== 'fill' && operation !== 'press'
      && operation !== 'select' && operation !== 'wait' && only(input, keys)) {
      return { ...base, operation: operation as Exclude<typeof locatorOperations[number], 'fill' | 'press' | 'select' | 'wait'> };
    }
    throw new Error('Invalid Playwright operation or parameters.');
  }
  if (action === 'snapshot' || action === 'wait') {
    const scoped = scope === undefined ? {} : { scope: readScope(scope) };
    if (action === 'snapshot') return { action, ...scoped };
    if (!only(input, ['action', 'scope', 'until', 'timeoutMs'])) throw new Error('Unexpected browser wait parameter.');
    if (typeof timeoutMs !== 'number' || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > browserWaitLimit) {
      throw new Error(`Browser wait timeoutMs must be an integer from 1 to ${browserWaitLimit}.`);
    }
    return { action, ...scoped, until: readWaitCondition(until), timeoutMs };
  }
  if (action === 'screenshot') return { action };
  if (action === 'open' && typeof url === 'string' && browserUrl(url)) return { action, url };
  const pixel = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < browserScreenshotLimit;
  if (action === 'click-point' && isUuid(screenshotId) && pixel(x) && pixel(y)) {
    return { action, screenshotId, x, y };
  }
  const validRef = typeof ref === 'string' && new RegExp(`^${uuid}:[1-9]\\d{0,2}$`).test(ref);
  if (action === 'scroll') {
    const { direction, pixels = browserScrollDefault } = input;
    if (!only(input, ['action', 'ref', 'direction', 'pixels'])) throw new Error('Unexpected browser scroll parameter.');
    if (!browserScrollDirections.includes(direction as BrowserScrollDirection)) throw new Error('Browser scroll direction must be up, down, left, or right.');
    if (typeof pixels !== 'number' || !Number.isInteger(pixels) || pixels < 1 || pixels > browserScrollLimit) {
      throw new Error(`Browser scroll pixels must be an integer from 1 to ${browserScrollLimit}.`);
    }
    if (ref !== undefined && !validRef) throw new Error('Use a scroll region ref from a fresh snapshot, or omit ref to scroll the page.');
    return { action, direction: direction as BrowserScrollDirection, pixels, ...(validRef ? { ref } : {}) };
  }
  if (validRef) {
    if (action === 'hover' && only(input, ['action', 'ref'])) return { action, ref };
    if (action === 'select' && only(input, ['action', 'ref', 'value'])) {
      const { value } = input;
      if (typeof value !== 'string' || value.length > browserSelectValueLimit) throw new Error(`Browser select requires an exact option value of at most ${browserSelectValueLimit} characters.`);
      return { action, ref, value };
    }
    if (action === 'click') return { action, ref };
    if (action === 'press' && browserKeys.includes(key as BrowserKey)) return { action, ref, key: key as BrowserKey };
    if (action === 'fill' && typeof text === 'string' && text.length <= 4096) return { action, ref, text };
  }
  throw new Error('Invalid Workspace Browser action. Use an HTTP(S) URL, a ref from a fresh snapshot, or a point from a fresh screenshot.');
}
