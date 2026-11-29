import { createHash, randomUUID } from 'node:crypto';
import type { WebContents } from 'electron';
import { MousePointer2 } from 'lucide-react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { browserScreenshotLimit, type BrowserKey, type BrowserToolAction, type BrowserToolReply } from '../shared/browser';

type Viewport = { url: string; documentTime: number; width: number; height: number; scrollX: number; scrollY: number };
type Point = { x: number; y: number };
type Screenshot = { id: string; expires: number; viewport: Viewport; width: number; height: number; hash: string };
export type BrowserAutomationState = { snapshot?: string; screenshot?: Screenshot };
type DomAction = { action: 'snapshot'; token: string } | { action: 'viewport' }
  | ({ action: 'click-point'; viewport: Viewport } & Point) | Extract<BrowserToolAction, { ref: string }>;
type PointerTarget = [kind: 'click' | 'fill', x: number, y: number, rect?: { width: number; height: number }];

const keyCodes: Record<BrowserKey, number> = {
  ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Enter: 13, Escape: 27, Tab: 9,
  Space: 32, Home: 36, End: 35, PageUp: 33, PageDown: 34,
};
const screenshotLifetime = 120_000;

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
  const viewport = () => ({ url: location.href, documentTime: performance.timeOrigin, width: innerWidth, height: innerHeight, scrollX, scrollY });
  if (command.action === 'viewport') return viewport();
  // Slim Select marks disabled options with a class rather than aria-disabled.
  const unavailable = '[inert], [aria-hidden="true"], [aria-disabled="true"], :disabled, .ss-option.ss-disabled';
  const protectedInput = 'input:is([type="file"], [type="password"], [type="hidden"])';
  const visible = (node: HTMLElement) => node.getClientRects().length > 0 && getComputedStyle(node).visibility === 'visible'
    && !node.closest(unavailable);
  // Some popups stay in the layout after closing (e.g. Slim Select's animated listbox).
  const popupState = new Map<string, boolean>();
  for (const combo of document.querySelectorAll('[role="combobox"][aria-expanded][aria-controls]')) {
    for (const id of combo.getAttribute('aria-controls')!.trim().split(/\s+/)) {
      popupState.set(id, popupState.get(id) === true || combo.getAttribute('aria-expanded') === 'true');
    }
  }
  const inClosedPopup = (node: Element) => {
    const list = node.closest('[role="listbox"][id]');
    return list !== null && popupState.get(list.id) === false;
  };
  const fillable = (node: HTMLElement): node is HTMLInputElement | HTMLTextAreaElement =>
    (node instanceof HTMLTextAreaElement || (node instanceof HTMLInputElement && ['text', 'search', 'email', 'tel', 'url'].includes(node.type))) && !node.readOnly;
  const label = (node: HTMLElement) => {
    const labelledBy = node.getAttribute('aria-labelledby')?.trim().split(/\s+/).slice(0, 10)
      .map(id => document.getElementById(id)?.textContent).join(' ');
    const labels = 'labels' in node ? Array.from((node as HTMLInputElement).labels ?? [], label => label.innerText).join(' ') : '';
    return clean(labelledBy?.trim() || node.getAttribute('aria-label') || labels || node.innerText || node.getAttribute('placeholder') || node.getAttribute('name') || '');
  };
  const tomBacking = 'select.tomselected.ts-hidden-accessible';
  const backingSelect = (node: Element) => node.matches(`${tomBacking}, select[data-ssid]`)
    || (node.matches('select[data-id]') && node.nextElementSibling?.matches('.ss-main[role="combobox"]')
      && node.getAttribute('data-id') === node.nextElementSibling.getAttribute('data-id'));
  const selectedOptions = (node: HTMLElement) => {
    let select: Element | null = node;
    if (node.getAttribute('role') === 'combobox' && !(node instanceof HTMLSelectElement)) {
      const wrapper = node.closest('.ts-wrapper') ?? (node.matches('.ss-main') ? node : null);
      select = wrapper?.previousElementSibling ?? null;
      if (!select || !backingSelect(select)) return;
    }
    if (select instanceof HTMLSelectElement) {
      // Read the committed selection, never the combobox's search text or highlighted option.
      return Array.from(select.selectedOptions).slice(0, 20).map(option => ({ label: clean(option.label), value: option.value.slice(0, 160) }));
    }
  };
  const checkLink = (node: Element | null) => {
    const link = node?.closest('a[href], area[href]');
    if ((link instanceof HTMLAnchorElement || link instanceof HTMLAreaElement) && (link.origin !== origin || link.hasAttribute('download'))) {
      throw new Error('This link is outside the shared origin or requests a download.');
    }
  };
  if (command.action === 'click-point') {
    if (JSON.stringify(viewport()) !== JSON.stringify(command.viewport)) throw new Error('The page moved. Take a fresh screenshot.');
    const { x, y } = command;
    let hit = document.elementFromPoint(x, y);
    while (hit?.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    if (!hit || hit.closest(`iframe, frame, object, embed, ${protectedInput}, ${unavailable}`) || inClosedPopup(hit)) {
      throw new Error('This point is outside the available page controls.');
    }
    checkLink(hit);
    indicate('click', x, y);
    return { x, y };
  }
  if (command.action === 'snapshot') {
    const refs = new Map<string, HTMLElement>();
    world.workspaceBrowserRefs = refs;
    const options: HTMLElement[] = [];
    const other: HTMLElement[] = [];
    const activeIds = new Set(Array.from(document.querySelectorAll('[aria-activedescendant]'), node => node.getAttribute('aria-activedescendant')));
    for (const node of document.querySelectorAll('button, a[href], input, textarea, select, summary, [role="button"], [role="link"], [role="combobox"], [role="option"], [role="listbox"][tabindex]')) {
      if (!(node instanceof HTMLElement) || node.matches(protectedInput) || backingSelect(node) || !visible(node) || inClosedPopup(node)) continue;
      const group = node.getAttribute('role') === 'option' ? options : other;
      if (group.length < (group === options ? 50 : 100)) group.push(node);
    }
    const controls = [...other.slice(0, 100 - options.length), ...options].map(node => {
      const ref = `${command.token}:${refs.size + 1}`;
      refs.set(ref, node);
      const type = node.getAttribute('role') ?? node.tagName.toLowerCase();
      const selection = selectedOptions(node);
      const open = node.getAttribute('aria-expanded');
      return { ref, type, label: label(node),
        ...(fillable(node) ? { fillable: true } : {}),
        ...(node === document.activeElement ? { focused: true } : {}),
        ...(open === 'true' || open === 'false' ? { expanded: open === 'true' } : {}),
        ...(selection ? { selectedOptions: selection } : {}),
        ...(type === 'option' && node.id && activeIds.has(node.id) ? { active: true } : {}),
        // Tom Select sets aria-selected on the highlighted option, not the committed selection.
        ...(type === 'option' && node.hasAttribute('aria-selected') && !node.closest('.ts-dropdown') ? { selected: node.getAttribute('aria-selected') === 'true' } : {}),
      };
    });
    return { title: clean(document.title), text: document.body?.innerText.slice(0, 6000) ?? '', controls };
  }
  const node = world.workspaceBrowserRefs?.get(command.ref);
  if (!node?.isConnected || node.matches(protectedInput) || !visible(node) || inClosedPopup(node)) throw new Error('This control is stale or unavailable. Take a fresh snapshot.');
  if (command.action === 'press') {
    checkLink(node);
    if (document.activeElement !== node) node.focus();
    if (document.activeElement !== node || !visible(node)) throw new Error('This control could not be focused. Take a fresh snapshot.');
    return null;
  }
  if (command.action === 'fill') {
    if (!fillable(node)) throw new Error('This control is not an editable text field.');
    node.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    node.focus({ preventScroll: true });
    if (document.activeElement !== node || !node.isConnected || !visible(node) || !fillable(node)) throw new Error('This field could not be focused. Take a fresh snapshot.');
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
  checkLink(node);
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

export async function automateBrowser(contents: WebContents, origin: string, action: Exclude<BrowserToolAction, { action: 'open' }>, state: BrowserAutomationState, check: () => void): Promise<BrowserToolReply> {
  async function run<T>(command: DomAction): Promise<T> {
    const call = `(${inspectPage.toString()})(${JSON.stringify(command)},${JSON.stringify(origin)},(${showPointer.toString()}).bind(null,${JSON.stringify(pointerSvg)}))`;
    // Electron replaces uncaught renderer exceptions with a generic IPC error.
    const result: { value: T; error?: string } = await contents.executeJavaScriptInIsolatedWorld(browserWorld, [{
      code: `(() => { try { return { value: ${call} }; } catch (error) { return { error: error.message }; } })()`,
    }]);
    check();
    if (result.error) throw new Error(result.error);
    return result.value;
  }
  async function capture() {
    const image = await contents.capturePage(undefined, { stayHidden: true });
    check();
    if (image.isEmpty()) throw new Error('The browser did not capture a page.');
    const { width, height } = image.getSize();
    const scale = Math.min(1, browserScreenshotLimit / Math.max(width, height));
    const size = { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
    const jpeg = image.resize(size).toJPEG(82);
    return { ...size, jpeg, hash: createHash('sha256').update(jpeg).digest('hex') };
  }
  async function dispatch<T>(send: (command: WebContents['debugger']['sendCommand']) => Promise<T>) {
    const api = contents.debugger;
    api.attach('1.3');
    try { return await send(api.sendCommand.bind(api)); }
    finally { if (api.isAttached()) api.detach(); }
  }
  async function click(point: Point, checkFrame = false) {
    await dispatch(async send => {
      if (checkFrame) {
        const { frameTree } = await send('Page.getFrameTree');
        const { frameId, backendNodeId } = await send('DOM.getNodeForLocation', { x: point.x, y: point.y });
        // Chromium can return the frame owner in the main document for an out-of-process frame.
        const { node } = await send('DOM.describeNode', { backendNodeId });
        if (frameId !== frameTree.frame.id || ['iframe', 'frame', 'object', 'embed'].includes(node.localName)) {
          throw new Error('Click points must be on the main page, not an embedded frame.');
        }
      }
      check();
      const mouse = { ...point, button: 'left', clickCount: 1 };
      await send('Input.dispatchMouseEvent', { ...mouse, type: 'mousePressed' });
      // Release a pressed button even when access was revoked during the press.
      await send('Input.dispatchMouseEvent', { ...mouse, type: 'mouseReleased' });
    });
    return { text: 'Clicked. Take a fresh snapshot to see the result.' };
  }
  if (action.action === 'snapshot') {
    const token = randomUUID();
    const page = await run<object>({ action: 'snapshot', token });
    state.snapshot = token;
    return { text: JSON.stringify({ url: contents.getURL(), ...page }, null, 2) };
  }
  const previous = state.screenshot;
  delete state.screenshot;
  if (action.action === 'screenshot') {
    const start = await run<Viewport>({ action: 'viewport' });
    const { jpeg, width, height, hash } = await capture();
    const viewport = await run<Viewport>({ action: 'viewport' });
    if (JSON.stringify(start) !== JSON.stringify(viewport)) throw new Error('The page moved. Take a fresh screenshot.');
    const screenshotId = randomUUID();
    state.screenshot = { id: screenshotId, viewport, width, height, hash, expires: Date.now() + screenshotLifetime };
    return { image: jpeg.toString('base64'), screenshotId, width, height };
  }
  if (action.action === 'click-point') {
    if (!previous || previous.id !== action.screenshotId || Date.now() >= previous.expires) throw new Error('This screenshot is stale or unavailable. Take a fresh screenshot.');
    const { width, height, viewport } = previous;
    if (action.x >= width || action.y >= height) throw new Error('This point is outside the screenshot.');
    const current = await capture();
    if (current.width !== width || current.height !== height || current.hash !== previous.hash) throw new Error('The page looks different. Take a fresh screenshot.');
    const x = Math.floor((action.x + 0.5) * viewport.width / width);
    const y = Math.floor((action.y + 0.5) * viewport.height / height);
    return click(await run<Point>({ action: 'click-point', x, y, viewport }), true);
  }
  if (!state.snapshot || !action.ref.startsWith(`${state.snapshot}:`)) throw new Error('This control is stale or unavailable. Take a fresh snapshot.');
  if (action.action === 'click') return click(await run<Point>(action));
  if (action.action === 'press') {
    const { key } = action;
    const input = { key: key === 'Space' ? ' ' : key, code: key, windowsVirtualKeyCode: keyCodes[key] };
    const text = key === 'Enter' ? '\r' : key === 'Space' ? ' ' : undefined;
    await dispatch(async send => {
      await run(action);
      await send('Input.dispatchKeyEvent', { ...input, ...(text ? { type: 'keyDown', text } : { type: 'rawKeyDown' }) });
      await send('Input.dispatchKeyEvent', { ...input, type: 'keyUp' });
    });
    return { text: 'Pressed. Take a fresh snapshot to see the result.' };
  }
  await run(action);
  return { text: 'Filled the text field.' };
}
