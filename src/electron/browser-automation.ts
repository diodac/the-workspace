import { randomUUID } from 'node:crypto';
import type { WebContents } from 'electron';
import { MousePointer2 } from 'lucide-react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BrowserToolAction, BrowserToolReply } from '../shared/browser';

type DomAction = { action: 'snapshot'; token: string } | Extract<BrowserToolAction, { ref: string }>;
type PointerTarget = [kind: 'click' | 'fill', x: number, y: number, rect?: { width: number; height: number }];

type PointerWorld = typeof globalThis & {
  workspaceBrowserPointer?: { marker: HTMLElement; x: number; y: number; clear(settled?: boolean): void };
};
const browserWorld = 1001;
const pointerSvg = renderToStaticMarkup(createElement(MousePointer2, { size: 22, fill: '#7c3aed', stroke: '#fff', strokeWidth: 1.6 }));

// This runs in the same isolated world as control lookup. The marker never receives input.
function showPointer(svg: string, ...[kind, x, y, rect]: PointerTarget) {
  const world = globalThis as PointerWorld;
  const previous = world.workspaceBrowserPointer;
  previous?.clear();
  const marker = document.createElement('div');
  marker.dataset.workspacePiPointer = kind;
  marker.setAttribute('aria-hidden', 'true');
  const styles = { all: 'initial', position: 'fixed', left: `${x}px`, top: `${y}px`, 'z-index': '2147483647',
    'pointer-events': 'none', width: `${rect?.width ?? 0}px`, height: `${rect?.height ?? 0}px` };
  for (const [name, value] of Object.entries(styles)) marker.style.setProperty(name, value, 'important');
  const shadow = marker.attachShadow({ mode: 'closed' });
  const shape = document.importNode(new DOMParser().parseFromString(svg, 'image/svg+xml').querySelector('svg')!, true);
  // Align the arrow tip, not the padded SVG viewBox, with the target point.
  shape.style.cssText = 'position:absolute;left:-4px;top:-4px;filter:drop-shadow(0 1px 2px #0008);';
  if (rect) {
    const outline = document.createElement('div');
    outline.style.cssText = 'position:absolute;inset:0;border-radius:4px;box-shadow:0 0 0 2px #8b5cf6,0 0 0 4px #fff;';
    shadow.append(outline);
    outline.animate([{ opacity: 1 }, { opacity: 1, offset: 0.65 }, { opacity: 0 }], { duration: 850, fill: 'forwards' });
  }
  const label = document.createElement('span');
  label.textContent = 'Pi';
  label.style.cssText = 'position:absolute;top:16px;left:18px;background:#5b21b6;color:#fff;font:600 11px system-ui;padding:2px 5px;border:1px solid #fff;border-radius:4px;';
  shadow.append(shape, label);
  document.documentElement.append(marker);
  if (previous && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    for (const node of [shape, label]) node.animate([
      { transform: `translate(${previous.x - x}px, ${previous.y - y}px)` }, { transform: 'translate(0, 0)' },
    ], { duration: 130, easing: 'ease-out' });
  }
  const started = performance.now();
  const listeners = new AbortController();
  const options = { capture: true, passive: true, signal: listeners.signal };
  let automaticPress = kind === 'click';
  let timer = setTimeout(clear, 90_000); // Fallback if the Pi process exits without a lifecycle event.
  function clear(settled = false) {
    clearTimeout(timer);
    // Even when a tool call ends the turn immediately, leave its marker visible briefly.
    const remaining = 900 - (performance.now() - started);
    if (settled && remaining > 0) { timer = setTimeout(clear, remaining); return; }
    listeners.abort();
    marker.remove();
    if (world.workspaceBrowserPointer?.marker === marker) delete world.workspaceBrowserPointer;
  }
  window.addEventListener('pointerdown', (event) => {
    if (!event.isTrusted) return;
    // The imminent CDP mouse press is trusted as well; ignore just that press at the target point.
    if (automaticPress && performance.now() - started < 500 && Math.abs(event.clientX - x) < 2 && Math.abs(event.clientY - y) < 2) {
      automaticPress = false;
      return;
    }
    clear();
  }, options);
  window.addEventListener('wheel', (event) => { if (event.isTrusted) clear(); }, options);
  window.addEventListener('keydown', (event) => { if (event.isTrusted) clear(); }, options);
  world.workspaceBrowserPointer = { marker, x, y, clear };
}

// Serialized into a dedicated isolated world. Only this code and validated data enter the page.
function inspectPage(command: DomAction, origin: string, indicate: (...args: PointerTarget) => void) {
  if (location.origin !== origin) throw new Error('The page changed origins.');
  const world = globalThis as typeof globalThis & { workspaceBrowserRefs?: Map<string, HTMLElement> };
  const clean = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 160);
  const visible = (node: HTMLElement) => node.getClientRects().length > 0 && getComputedStyle(node).visibility === 'visible'
    && !node.closest('[inert], [aria-hidden="true"]') && !node.matches(':disabled, [aria-disabled="true"]');
  const fillable = (node: HTMLElement): node is HTMLInputElement | HTMLTextAreaElement =>
    (node instanceof HTMLTextAreaElement || (node instanceof HTMLInputElement && ['text', 'search', 'email', 'tel', 'url'].includes(node.type))) && !node.readOnly;
  if (command.action === 'snapshot') {
    const refs = new Map<string, HTMLElement>();
    world.workspaceBrowserRefs = refs;
    const controls = [];
    for (const node of document.querySelectorAll<HTMLElement>('button, a[href], input, textarea, select, summary, [role="button"], [role="link"]')) {
      if (!(node instanceof HTMLElement) || !visible(node) || (node instanceof HTMLInputElement && ['file', 'password', 'hidden'].includes(node.type))) continue;
      const ref = `${command.token}:${refs.size + 1}`;
      refs.set(ref, node);
      const labels = 'labels' in node ? Array.from((node as HTMLInputElement).labels ?? [], label => label.innerText).join(' ') : '';
      controls.push({ ref, type: node.getAttribute('role') ?? node.tagName.toLowerCase(),
        label: clean(node.getAttribute('aria-label') || labels || node.innerText || node.getAttribute('placeholder') || node.getAttribute('name') || ''),
        ...(fillable(node) ? { fillable: true } : {}) });
      if (refs.size === 100) break;
    }
    return { title: clean(document.title), text: document.body?.innerText.slice(0, 6000) ?? '', controls };
  }
  const node = world.workspaceBrowserRefs?.get(command.ref);
  if (!node?.isConnected || !visible(node)) throw new Error('This control is stale or unavailable. Take a fresh snapshot.');
  if (command.action === 'fill') {
    if (!fillable(node)) throw new Error('This control is not an editable text field.');
    node.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    const { left, top, right, bottom } = node.getBoundingClientRect();
    const x = Math.max(0, left);
    const y = Math.max(0, top);
    const width = Math.min(innerWidth, right) - x;
    const height = Math.min(innerHeight, bottom) - y;
    if (width > 0 && height > 0) indicate('fill', x, y, { width, height });
    const prototype = node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(node, command.text);
    node.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertReplacementText' }));
    node.dispatchEvent(new Event('change', { bubbles: true }));
    return null;
  }
  if (node instanceof HTMLAnchorElement && (node.origin !== origin || node.hasAttribute('download'))) {
    throw new Error('This link is outside the shared origin or requests a download.');
  }
  node.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  const rect = node.getBoundingClientRect();
  const x = (Math.max(0, rect.left) + Math.min(innerWidth, rect.right)) / 2;
  const y = (Math.max(0, rect.top) + Math.min(innerHeight, rect.bottom)) / 2;
  if (!node.contains(document.elementFromPoint(x, y))) throw new Error('This control is covered or outside the viewport.');
  indicate('click', x, y);
  return { x, y };
}

export function clearBrowserPointer(contents: WebContents, settled: boolean) {
  if (contents.isDestroyed()) return;
  void contents.executeJavaScriptInIsolatedWorld(browserWorld, [{
    code: `globalThis.workspaceBrowserPointer?.clear(${settled}); void 0`,
  }]).catch(() => {});
}

export async function automateBrowser(contents: WebContents, origin: string, action: Exclude<BrowserToolAction, { action: 'open' }>, check: () => void): Promise<BrowserToolReply> {
  if (action.action === 'screenshot') {
    const image = await contents.capturePage(undefined, { stayHidden: true });
    check();
    if (image.isEmpty()) throw new Error('The browser did not capture a page.');
    const { width, height } = image.getSize();
    const scale = Math.min(1, 1200 / Math.max(width, height));
    return { image: image.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }).toJPEG(82).toString('base64') };
  }
  const command: DomAction = action.action === 'snapshot' ? { action: 'snapshot', token: randomUUID() } : action;
  const call = `(${inspectPage.toString()})(${JSON.stringify(command)},${JSON.stringify(origin)},(${showPointer.toString()}).bind(null,${JSON.stringify(pointerSvg)}))`;
  // Electron replaces uncaught renderer exceptions with a generic IPC error.
  const result: { value?: unknown; error?: string } = await contents.executeJavaScriptInIsolatedWorld(browserWorld, [{
    code: `(() => { try { return { value: ${call} }; } catch (error) { return { error: error.message }; } })()`,
  }]);
  check();
  if (result.error) throw new Error(result.error);
  if (action.action === 'snapshot') return { text: JSON.stringify({ url: contents.getURL(), ...(result.value as object) }, null, 2) };
  if (action.action === 'click') {
    const point = result.value as { x: number; y: number };
    const debuggerApi = contents.debugger;
    debuggerApi.attach('1.3');
    try {
      const mouse = { ...point, button: 'left', clickCount: 1 };
      await debuggerApi.sendCommand('Input.dispatchMouseEvent', { ...mouse, type: 'mousePressed' });
      // Release a pressed button even when access was revoked during the press.
      await debuggerApi.sendCommand('Input.dispatchMouseEvent', { ...mouse, type: 'mouseReleased' });
    } finally { if (debuggerApi.isAttached()) debuggerApi.detach(); }
  }
  return { text: action.action === 'click' ? 'Clicked. Take a fresh snapshot to see the result.' : 'Filled the text field.' };
}
