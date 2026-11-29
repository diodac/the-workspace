import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { WebContents } from 'electron';
import { MousePointer2 } from 'lucide-react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { browserDomId, browserScreenshotLimit, type BrowserKey, type BrowserSnapshotScope, type BrowserToolAction, type BrowserToolReply } from '../shared/browser';

type Viewport = { url: string; documentTime: number; width: number; height: number; scrollX: number; scrollY: number };
type Point = { x: number; y: number };
type Screenshot = { id: string; expires: number; viewport: Viewport; width: number; height: number; hash: string };
export type BrowserAutomationState = { snapshot?: string; screenshot?: Screenshot };
type WaitAction = Extract<BrowserToolAction, { action: 'wait' }>;
type DomAction = { action: 'snapshot'; token: string; scope?: BrowserSnapshotScope } | { action: 'viewport' }
  | ({ action: 'click-point'; viewport: Viewport } & Point) | Extract<BrowserToolAction, { ref: string }> | Omit<WaitAction, 'timeoutMs'>;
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
function inspectPage(command: DomAction, origin: string, domId: RegExp, indicate: (...args: PointerTarget) => void) {
  if (location.origin !== origin) throw new Error('The page changed origins.');
  const world = globalThis as typeof globalThis & { workspaceBrowserRefs?: Map<string, HTMLElement> };
  const normalize = (text: string) => text.replace(/\s+/g, ' ').trim();
  const clean = (text: string) => normalize(text).slice(0, 160);
  const viewport = () => ({ url: location.href, documentTime: performance.timeOrigin, width: innerWidth, height: innerHeight, scrollX, scrollY });
  if (command.action === 'viewport') return viewport();
  // Slim Select marks disabled options with a class rather than aria-disabled.
  const unavailable = '[inert], [aria-hidden="true"], [aria-disabled="true"], :disabled, .ss-option.ss-disabled';
  const protectedInput = 'input:is([type="file"], [type="password"], [type="hidden"])';
  const controlSelector = 'button, a[href], input, textarea, select, summary, [role="button"], [role="link"], [role="combobox"], [role="option"], [role="listbox"][tabindex], [role="checkbox"], [role="switch"]';
  const rendered = (node: Element) => node.getClientRects().length > 0 && getComputedStyle(node).visibility === 'visible';
  const visible = (node: HTMLElement) => rendered(node) && !node.closest(unavailable);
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
  // Text sources need not have a box (e.g. display:contents labels). Cache styles and
  // ancestor decisions only for this inspection, and prune hidden subtrees before reading text.
  const styles = new WeakMap<Element, CSSStyleDeclaration>();
  const styleOf = (node: Element) => {
    let style = styles.get(node);
    if (!style) { style = getComputedStyle(node); styles.set(node, style); }
    return style;
  };
  const branches = new WeakMap<Element, boolean>();
  const hiddenInDetails = (parent: Element | null, child: Node) => parent instanceof HTMLDetailsElement && !parent.open
    && child !== parent.querySelector(':scope > summary');
  const branchShown = (node: Element) => {
    const path: Element[] = [];
    let shown = true;
    for (let current: Element | null = node; current; current = current.parentElement) {
      const cached = branches.get(current);
      if (cached !== undefined) { shown = cached; break; }
      const style = styleOf(current);
      if (current.matches('[hidden], [aria-hidden="true"]') || style.display === 'none' || style.opacity === '0'
        || style.contentVisibility === 'hidden' || hiddenInDetails(current.parentElement, current)
        || (current.matches('[role="listbox"][id]') && popupState.get(current.id) === false)) {
        branches.set(current, false);
        shown = false;
        break;
      }
      path.push(current);
    }
    for (const element of path) branches.set(element, shown);
    return shown;
  };
  const exposed = (node: Element) => branchShown(node) && node.getClientRects().length > 0 && styleOf(node).visibility === 'visible';
  const omitText = `script, style, template, noscript, title, desc, defs, iframe, frame, object, embed, audio, video, canvas, select, textarea, ${protectedInput}`;
  const lines = new WeakMap<Element, Element>();
  const lineOf = (node: Element) => {
    let current = node;
    while (current.parentElement && /^(inline|contents|ruby)/.test(styleOf(current).display)) {
      const cached = lines.get(current);
      if (cached) { current = cached; break; }
      current = current.parentElement;
    }
    lines.set(node, current);
    return current;
  };
  const displayCase = (text: string, transform: string, previous: string) => {
    if (transform === 'uppercase') return text.toUpperCase();
    if (transform === 'lowercase') return text.toLowerCase();
    if (transform === 'capitalize') {
      // Don't treat an inline text-node boundary as a new word.
      return text.replace(/(^|[^\p{L}\p{M}\p{N}_'’])(\p{L})/gu, (match, boundary: string, first: string) =>
        !boundary && /[\p{L}\p{M}\p{N}_'’]/u.test(previous) ? match : boundary + first.toUpperCase());
    }
    return text;
  };
  const textOf = (root: Element | null, limit = Infinity) => {
    if (!root || root.closest(omitText) || !branchShown(root)) return '';
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) => {
      if (node instanceof Element) {
        if (node.matches(omitText) || !branchShown(node)) return NodeFilter.FILTER_REJECT;
        return node.localName === 'br' && styleOf(node).visibility === 'visible' ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      }
      const parent = node.parentElement!;
      return styleOf(parent).visibility === 'visible' && !hiddenInDetails(parent, node) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    });
    const pieces: string[] = [];
    let length = 0;
    let last = '\n';
    let previousLine: Element | undefined;
    const append = (text: string) => {
      const part = text.slice(0, limit - length);
      if (part) { pieces.push(part); length += part.length; last = part.at(-1)!; }
    };
    for (let node = walker.nextNode(); node && length < limit; node = walker.nextNode()) {
      if (node instanceof Element) { if (last !== '\n') append('\n'); continue; }
      const parent = node.parentElement!;
      const line = lineOf(parent);
      const text = (node.nodeValue ?? '').replace(/\s+/g, ' ');
      const hasText = Boolean(text.trim());
      if (previousLine && line !== previousLine && hasText && last !== '\n') append('\n');
      const fragment = last === ' ' || last === '\n' ? text.trimStart() : text;
      if (fragment) append(displayCase(fragment, styleOf(parent).textTransform, last));
      if (hasText) previousLine = line;
    }
    return pieces.join('').trim();
  };
  const labelTexts = new WeakMap<Element, string>();
  const visibleTextFrom = (target: Element | null, root: Document | HTMLElement) => {
    if (!target || !root.contains(target)) return '';
    let text = labelTexts.get(target);
    if (text === undefined) { text = textOf(target, 160); labelTexts.set(target, text); }
    return text;
  };
  const linkedText = (node: HTMLElement, attribute: string, root: Document | HTMLElement) =>
    (node.getAttribute(attribute)?.trim().split(/\s+/).slice(0, 10) ?? [])
      .map(id => visibleTextFrom(document.getElementById(id), root)).join(' ').trim();
  const ariaName = (node: HTMLElement, root: Document | HTMLElement) => linkedText(node, 'aria-labelledby', root) || node.getAttribute('aria-label') || '';
  const label = (node: HTMLElement, root: Document | HTMLElement) => {
    const labels = 'labels' in node ? Array.from((node as HTMLInputElement).labels ?? [], target => visibleTextFrom(target, root)).join(' ').trim() : '';
    return clean(ariaName(node, root) || labels || visibleTextFrom(node, root) || node.getAttribute('placeholder') || node.getAttribute('name') || '');
  };
  const typeOf = (node: HTMLElement) => node.getAttribute('role') ?? node.tagName.toLowerCase();
  const scopeType = (node: Element) => node.matches('dialog, [role="dialog"], [role="alertdialog"]') ? 'dialog' : 'form';
  function* scopeNodes() {
    for (const node of document.querySelectorAll('form, dialog, [role="form"], [role="dialog"], [role="alertdialog"]')) {
      if (node instanceof HTMLElement && !node.closest(omitText) && branchShown(node) && (rendered(node)
        || (styleOf(node).display === 'contents' && styleOf(node).visibility === 'visible'))) yield node;
    }
  }
  const scopeName = (node: HTMLElement) => clean(ariaName(node, node));
  const within = (scope: BrowserSnapshotScope) => {
    const byId = 'id' in scope;
    const target = byId ? scope.id : normalize(scope.name);
    let match: HTMLElement | undefined;
    for (const node of scopeNodes()) {
      if (scopeType(node) !== scope.type || (byId ? node.id : scopeName(node)) !== target) continue;
      if (match) throw new Error('Browser scope is ambiguous. Use its DOM id.');
      match = node;
    }
    if (!match) throw new Error('No visible form or dialog matches the browser scope. Take a fresh snapshot.');
    return match;
  };
  const checked = (node: HTMLElement) => {
    if (node instanceof HTMLInputElement && node.type === 'checkbox') return node.indeterminate && typeOf(node) !== 'switch' ? 'mixed' : node.checked;
    if (!node.matches('[role="checkbox"], [role="switch"]')) return;
    const value = node.getAttribute('aria-checked');
    if (value === 'mixed') return typeOf(node) === 'checkbox' ? 'mixed' : false;
    if (value === 'true' || value === 'false') return value === 'true';
  };
  const tomBacking = 'select.tomselected.ts-hidden-accessible';
  const backingSelect = (node: Element) => node.matches(`${tomBacking}, select[data-ssid]`)
    || (node.matches('select[data-id]') && node.nextElementSibling?.matches('.ss-main[role="combobox"]')
      && node.getAttribute('data-id') === node.nextElementSibling.getAttribute('data-id'));
  const selectedOptions = (node: HTMLElement, root: Document | HTMLElement) => {
    let select: Element | null = node;
    if (node.getAttribute('role') === 'combobox' && !(node instanceof HTMLSelectElement)) {
      const wrapper = node.closest('.ts-wrapper') ?? (node.matches('.ss-main') ? node : null);
      select = wrapper?.previousElementSibling ?? null;
      if (!select || !backingSelect(select)) return;
    }
    if (select instanceof HTMLSelectElement && root.contains(select)) {
      // Read the committed selection, never the combobox's search text or highlighted option.
      return Array.from(select.selectedOptions).slice(0, 20).map(option => ({ label: clean(option.label), value: option.value.slice(0, 160) }));
    }
  };
  const blockedLink = (node: Element | null) => {
    const link = node?.closest('a[href], area[href]');
    return (link instanceof HTMLAnchorElement || link instanceof HTMLAreaElement) && (link.origin !== origin || link.hasAttribute('download'));
  };
  const checkLink = (node: Element | null) => {
    if (blockedLink(node)) throw new Error('This link is outside the shared origin or requests a download.');
  };
  const tomFocusProxy = (node: HTMLElement) => {
    // Standard Tom Select hides just its focus/input proxy at rest, not the widget.
    // Keep that existing input path only when the visible widget itself is available.
    if (!node.matches('.ts-control > input[role="combobox"]') || node.hasAttribute('hidden') || node.closest(unavailable)) return false;
    const wrapper = node.closest('.ts-wrapper.input-hidden');
    return Boolean(wrapper?.previousElementSibling?.matches(tomBacking) && node.parentElement && exposed(node.parentElement)
      && rendered(node) && styleOf(node).contentVisibility !== 'hidden');
  };
  const control = (node: Element): node is HTMLElement => node instanceof HTMLElement && !node.matches(protectedInput)
    && !backingSelect(node) && (exposed(node) || tomFocusProxy(node)) && !inClosedPopup(node);
  const isInvalid = (node: HTMLElement) => {
    const aria = node.getAttribute('aria-invalid');
    return Boolean(aria && aria !== 'false') || ((node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement || node instanceof HTMLSelectElement)
      && node.willValidate && !node.validity.valid);
  };
  if (command.action === 'wait') {
    const root = command.scope ? within(command.scope) : document.body;
    const { until } = command;
    if ('text' in until) {
      const found = normalize(textOf(root)).includes(normalize(until.text));
      return found === (until.kind === 'text-present');
    }
    if (until.kind === 'element-gone') {
      if (!root) return true;
      // Check every matching ID inside the scope, even when malformed markup repeats it.
      if (root.id === until.id && rendered(root)) return false;
      return !Array.from(root.querySelectorAll(`[id="${CSS.escape(until.id)}"]`)).some(rendered);
    }
    const targetLabel = normalize(until.label);
    const controlRoot = command.scope && root ? root : document;
    let match: HTMLElement | undefined;
    for (const node of controlRoot.querySelectorAll(controlSelector)) {
      if (!control(node) || label(node, controlRoot) !== targetLabel) continue;
      if (match) throw new Error('Browser wait control label is ambiguous. Narrow the scope or use a unique label.');
      match = node;
    }
    return !!match && visible(match) && !blockedLink(match) && match.getAttribute('aria-readonly') !== 'true'
      && (!(match instanceof HTMLInputElement || match instanceof HTMLTextAreaElement) || !match.readOnly);
  }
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
    const root = command.scope ? within(command.scope) : document;
    const refs = new Map<string, HTMLElement>();
    const options: HTMLElement[] = [];
    const other: HTMLElement[] = [];
    const unavailableControls: { type: string; label: string; checked?: ReturnType<typeof checked> }[] = [];
    const activeIds = new Set(Array.from(document.querySelectorAll('[aria-activedescendant]'), node => node.getAttribute('aria-activedescendant')));
    const candidates = root.querySelectorAll(controlSelector);
    for (const node of candidates) {
      if (!control(node)) continue;
      const isOption = typeOf(node) === 'option';
      if (node.closest(unavailable)) {
        if (!isOption && unavailableControls.length < 30) {
          const name = label(node, root);
          if (name) unavailableControls.push({ type: typeOf(node), label: name, checked: checked(node) });
        }
        continue;
      }
      const group = isOption ? options : other;
      if (group.length < (isOption ? 50 : 100)) group.push(node);
    }
    let messagesLeft = 30;
    const errorText = (node: HTMLElement) => {
      if (!messagesLeft) return '';
      // Native validationMessage can hold arbitrary non-rendered text from setCustomValidity.
      const message = clean(linkedText(node, 'aria-errormessage', root));
      if (message) messagesLeft--;
      return message;
    };
    const returned = new Set([...other.slice(0, 100 - options.length), ...options]);
    const controls = Array.from(returned, node => {
      const ref = `${command.token}:${refs.size + 1}`;
      refs.set(ref, node);
      const type = typeOf(node);
      const selection = selectedOptions(node, root);
      const open = node.getAttribute('aria-expanded');
      const toggled = checked(node);
      const invalid = isInvalid(node);
      const message = invalid ? errorText(node) : '';
      return { ref, type, label: label(node, root),
        ...(toggled !== undefined ? { checked: toggled } : {}),
        ...(invalid ? { invalid: true, ...(message ? { validationMessage: message } : {}) } : {}),
        ...(fillable(node) ? { fillable: true } : {}),
        ...(node === document.activeElement ? { focused: true } : {}),
        ...(open === 'true' || open === 'false' ? { expanded: open === 'true' } : {}),
        ...(selection ? { selectedOptions: selection } : {}),
        ...(type === 'option' && node.id && activeIds.has(node.id) ? { active: true } : {}),
        // Tom Select sets aria-selected on the highlighted option, not the committed selection.
        ...(type === 'option' && node.hasAttribute('aria-selected') && !node.closest('.ts-dropdown') ? { selected: node.getAttribute('aria-selected') === 'true' } : {}),
      };
    });
    world.workspaceBrowserRefs = refs;
    const validation: { type: string; label: string; message?: string }[] = [];
    for (const node of candidates) {
      if (validation.length >= 30) break;
      if (!(node instanceof HTMLElement) || returned.has(node) || !isInvalid(node) || !control(node)) continue;
      const message = errorText(node);
      validation.push({ type: typeOf(node), label: label(node, root), ...(message ? { message } : {}) });
    }
    const scopes: { type: 'form' | 'dialog'; name?: string; id?: string }[] = [];
    if (!command.scope) for (const node of scopeNodes()) {
      const name = scopeName(node);
      const id = domId.test(node.id) ? node.id : '';
      if (name || id) scopes.push({ type: scopeType(node), ...(name ? { name } : {}), ...(id ? { id } : {}) });
      if (scopes.length >= 30) break;
    }
    return { title: clean(document.title), text: textOf(root === document ? document.body : root as HTMLElement, 6000), controls,
      ...(validation.length ? { validation } : {}),
      ...(unavailableControls.length ? { unavailableControls } : {}),
      ...(!command.scope ? { scopes } : {}),
    };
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

async function waitForBrowser(contents: WebContents, action: WaitAction, probe: (command: Omit<WaitAction, 'timeoutMs'>) => Promise<boolean>, signal: AbortSignal, check: () => void): Promise<BrowserToolReply> {
  const { timeoutMs, ...command } = action;
  const controller = new AbortController();
  const pending = AbortSignal.any([signal, controller.signal]);
  pending.throwIfAborted();
  const timeout = new Error(`Browser wait timed out after ${timeoutMs} ms (${action.until.kind}). Take a fresh snapshot to check the page.`);
  const deadline = performance.now() + timeoutMs;
  const timer = setTimeout(() => controller.abort(timeout), timeoutMs);
  const navigation = () => controller.abort(new Error('The shared page navigated during the wait. Take a fresh snapshot once it has loaded.'));
  const startedNavigation = ({ isMainFrame }: { isMainFrame: boolean }) => { if (isMainFrame) navigation(); };
  const inPageNavigation = (_event: unknown, _url: string, isMainFrame: boolean) => { if (isMainFrame) navigation(); };
  contents.on('did-start-navigation', startedNavigation);
  contents.on('did-navigate-in-page', inPageNavigation);
  let rejectWait!: (reason: unknown) => void;
  const cancelled = new Promise<never>((_resolve, reject) => { rejectWait = reject; });
  const abort = () => rejectWait(pending.reason);
  pending.addEventListener('abort', abort, { once: true });

  // Sample only a boolean, not snapshots. Keep timing on the host so a busy or
  // background page cannot delay cancellation, and never queue concurrent probes.
  const verify = () => {
    pending.throwIfAborted();
    if (performance.now() >= deadline) throw timeout;
    check();
  };
  async function testUntilReady() {
    while (true) {
      verify();
      const matched = await probe(command);
      verify();
      if (matched) return { text: `Browser wait matched (${action.until.kind}). Take a fresh snapshot to verify the result.` };
      await delay(100, undefined, { signal: pending });
    }
  }
  try { return await Promise.race([cancelled, testUntilReady()]); }
  finally {
    clearTimeout(timer);
    pending.removeEventListener('abort', abort);
    contents.off('did-start-navigation', startedNavigation);
    contents.off('did-navigate-in-page', inPageNavigation);
    controller.abort();
  }
}

export async function automateBrowser(contents: WebContents, origin: string, action: Exclude<BrowserToolAction, { action: 'open' }>, state: BrowserAutomationState, check: () => void, signal: AbortSignal): Promise<BrowserToolReply> {
  async function run<T>(command: DomAction): Promise<T> {
    const call = `(${inspectPage.toString()})(${JSON.stringify(command)},${JSON.stringify(origin)},${browserDomId},(${showPointer.toString()}).bind(null,${JSON.stringify(pointerSvg)}))`;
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
  if (action.action === 'wait') return waitForBrowser(contents, action, run<boolean>, signal, check);
  if (action.action === 'snapshot') {
    const token = randomUUID();
    const page = await run<object>({ ...action, token });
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
