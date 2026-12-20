import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { WebContents } from 'electron';
import { browserDomId, browserScreenshotLimit, type BrowserAriaSnapshot, type BrowserCardAction, type BrowserKey, type BrowserLocatorAction, type BrowserSnapshotScope, type BrowserToolReply } from '../shared/browser';
import { initializePlaywright, inspectPlaywright, type PlaywrightCommand, type PlaywrightResult } from './browser-playwright';

type Viewport = { url: string; documentTime: number; width: number; height: number; scrollX: number; scrollY: number };
type Point = { x: number; y: number };
type Screenshot = { id: string; expires: number; viewport: Viewport; width: number; height: number; hash: string };
export type BrowserAutomationState = { snapshot?: string; screenshot?: Screenshot; playwrightReady?: boolean };
type WaitAction = Extract<BrowserCardAction, { action: 'wait' }>;
type HoverTarget = { point: Point; viewport: Viewport };
type ModalScope = 'single' | 'multiple' | 'shadow' | null;
type DomAction = { action: 'snapshot'; token: string; scope?: BrowserSnapshotScope } | { action: 'viewport' }
  | ({ action: 'click-point'; viewport: Viewport } & Point) | Extract<BrowserCardAction, { ref: string } | { action: 'scroll' }> | Omit<WaitAction, 'timeoutMs'>
  | ({ action: 'verify-hover' | 'mark-hover'; ref: string } & HoverTarget);
type PointerTarget = [kind: 'click' | 'fill' | 'hover', x: number, y: number, rect?: { width: number; height: number }];

const keyCodes: Record<BrowserKey, number> = {
  ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Enter: 13, Escape: 27, Tab: 9,
  Space: 32, Home: 36, End: 35, PageUp: 33, PageDown: 34,
};
const screenshotLifetime = 120_000;

type PointerWorld = typeof globalThis & {
  workspaceBrowserPointer?: { marker: HTMLElement; x: number; y: number; clear(settled?: boolean): void };
};
const browserWorld = 1001;

// This runs in the same isolated world as control lookup. The marker never receives input.
function showPointer(...[kind, x, y, rect]: PointerTarget) {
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
  // Parsing markup requires TrustedHTML on pages enforcing Trusted Types, even in this world.
  const svg = 'http://www.w3.org/2000/svg';
  const shape = document.createElementNS(svg, 'svg');
  shape.setAttribute('width', '22');
  shape.setAttribute('height', '22');
  const arrow = document.createElementNS(svg, 'path');
  arrow.setAttribute('d', 'M4 4 L19 10 L12 12 L10 19 Z');
  arrow.setAttribute('fill', '#7c3aed');
  arrow.setAttribute('stroke', '#fff');
  arrow.setAttribute('stroke-width', '1.5');
  arrow.setAttribute('stroke-linejoin', 'round');
  shape.append(arrow);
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
function inspectPage(command: DomAction, origin: string, domId: RegExp, indicate: (...args: PointerTarget) => void, modalScope?: ModalScope) {
  if (location.origin !== origin) throw new Error('The page changed origins.');
  type Ref = { node: HTMLElement; kind: 'control' | 'password' | 'scroll' };
  const world = globalThis as typeof globalThis & { workspaceBrowserRefs?: Map<string, Ref> };
  const normalize = (text: string) => text.replace(/\s+/g, ' ').trim();
  const clean = (text: string) => normalize(text).slice(0, 160);
  const viewport = () => ({ url: location.href, documentTime: performance.timeOrigin, width: innerWidth, height: innerHeight, scrollX, scrollY });
  if (command.action === 'viewport') return viewport();
  // Slim Select marks disabled options with a class rather than aria-disabled.
  const unavailable = '[inert], [aria-hidden="true"], [aria-disabled="true"], :disabled, .ss-option.ss-disabled';
  const protectedInput = 'input:is([type="file"], [type="password"], [type="hidden"])';
  const embedded = 'iframe, frame, object, embed';
  const controlSelector = 'button, a[href], input, textarea, select, summary, [role="button"], [role="link"], [role="combobox"], [role="option"], [role="listbox"][tabindex], [role="checkbox"], [role="switch"]';
  const rendered = (node: Element) => node.getClientRects().length > 0 && getComputedStyle(node).visibility === 'visible';
  const visible = (node: HTMLElement) => rendered(node) && !node.closest(unavailable);
  // Some popups stay in the layout after closing (e.g. Slim Select's animated listbox).
  const popupState = new Map<string, boolean>();
  const refreshPopupState = () => {
    popupState.clear();
    for (const combo of document.querySelectorAll('[role="combobox"][aria-expanded][aria-controls]')) {
      for (const id of combo.getAttribute('aria-controls')!.trim().split(/\s+/)) {
        popupState.set(id, popupState.get(id) === true || combo.getAttribute('aria-expanded') === 'true');
      }
    }
  };
  refreshPopupState();
  const inClosedPopup = (node: Element) => {
    const list = node.closest('[role="listbox"][id]');
    return list !== null && popupState.get(list.id) === false;
  };
  const passwordInput = (node: Element) => node instanceof HTMLInputElement && node.type === 'password';
  const fillable = (node: HTMLElement): node is HTMLInputElement | HTMLTextAreaElement =>
    (node instanceof HTMLTextAreaElement || (node instanceof HTMLInputElement && ['text', 'search', 'email', 'tel', 'url', 'password'].includes(node.type)))
    && !node.readOnly && (!passwordInput(node) || node.getAttribute('aria-readonly') !== 'true');
  // Text sources need not have a box (e.g. display:contents labels). Cache styles and
  // ancestor decisions only for this inspection, and prune hidden subtrees before reading text.
  const styles = new WeakMap<Element, CSSStyleDeclaration>();
  const styleOf = (node: Element) => {
    let style = styles.get(node);
    if (!style) { style = getComputedStyle(node); styles.set(node, style); }
    return style;
  };
  let branches = new WeakMap<Element, boolean>();
  const hiddenInDetails = (parent: Element | null, child: Node) => parent instanceof HTMLDetailsElement && !parent.open
    && child !== parent.querySelector(':scope > summary');
  // The host's top-layer query can see shadow dialogs, but its ordering may be
  // stale. Never pick among stacked dialogs. For the single-dialog case, use
  // the actual element from this document in the same task as the DOM action.
  const modals = modalScope === undefined ? [] : [...document.querySelectorAll('dialog:modal')];
  const ambiguousModal = modalScope === 'multiple' || modals.length > 1
    || (modalScope === 'single' && modals.length !== 1) || (modalScope === null && modals.length !== 0);
  const activeModal = modalScope === 'single' && !ambiguousModal ? modals[0] : undefined;
  const modalBlocked = modalScope === 'shadow' || ambiguousModal;
  const insideModal = (node: Element) => !modalBlocked && (!activeModal || activeModal.contains(node));
  const checkUnambiguousModal = () => {
    if (ambiguousModal) throw new Error('Multiple or changing modal dialogs make this action unavailable. Close extra dialogs and take a fresh snapshot.');
  };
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
    // Do not surface password input attributes (even as fallback labels).
    if (passwordInput(node)) return 'Password';
    const labels = 'labels' in node ? Array.from((node as HTMLInputElement).labels ?? [], target => visibleTextFrom(target, root)).join(' ').trim() : '';
    return clean(ariaName(node, root) || labels || visibleTextFrom(node, root) || node.getAttribute('placeholder') || node.getAttribute('name') || '');
  };
  const typeOf = (node: HTMLElement) => passwordInput(node) ? 'input' : node.getAttribute('role') ?? node.tagName.toLowerCase();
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
    return (link instanceof HTMLAnchorElement || link instanceof HTMLAreaElement)
      && link.origin !== origin && !(link.protocol === 'data:' && link.hasAttribute('download'));
  };
  const checkLink = (node: Element | null) => {
    if (blockedLink(node)) throw new Error('This link is outside the shared origin.');
  };
  const tomFocusProxy = (node: HTMLElement) => {
    // Standard Tom Select hides just its focus/input proxy at rest, not the widget.
    // Keep that existing input path only when the visible widget itself is available.
    if (!node.matches('.ts-control > input[role="combobox"]') || node.hasAttribute('hidden') || node.closest(unavailable)) return false;
    const wrapper = node.closest('.ts-wrapper.input-hidden');
    return Boolean(wrapper?.previousElementSibling?.matches(tomBacking) && node.parentElement && exposed(node.parentElement)
      && rendered(node) && styleOf(node).contentVisibility !== 'hidden');
  };
  const passwordEditable = (node: HTMLElement) => passwordInput(node) && fillable(node) && visible(node) && exposed(node);
  const control = (node: Element): node is HTMLElement => node instanceof HTMLElement && !inClosedPopup(node)
    && (passwordInput(node) ? passwordEditable(node) : !node.matches(protectedInput) && !backingSelect(node) && (exposed(node) || tomFocusProxy(node)));
  const viewportOverflow = () => {
    const root = document.documentElement;
    const body = document.body;
    const rootStyle = styleOf(root);
    const standalone = (style: CSSStyleDeclaration) => style.display === 'none' || style.display === 'contents'
      || style.contain !== 'none' || style.contentVisibility !== 'visible' || /(?:^|\s)(?:inline-)?size(?:\s|$)/.test(style.containerType);
    // Chromium propagates the body's overflow as a pair, not independently per axis.
    const delegates = root instanceof HTMLHtmlElement && body instanceof HTMLBodyElement
      && rootStyle.overflowX === 'visible' && rootStyle.overflowY === 'visible'
      && !standalone(rootStyle) && !standalone(styleOf(body));
    return { style: delegates ? styleOf(body) : rootStyle, delegatedBody: delegates ? body : null };
  };
  const scrollableAxes = (node: HTMLElement, delegatedBody: HTMLElement | null) => {
    if (node === document.documentElement || node === document.scrollingElement || node === delegatedBody || !insideModal(node)) return;
    const wide = node.clientWidth > 0 && node.scrollWidth > node.clientWidth;
    const tall = node.clientHeight > 0 && node.scrollHeight > node.clientHeight;
    if (!wide && !tall) return;
    const style = styleOf(node);
    const allowedOverflow = /^(auto|scroll|overlay)$/;
    const horizontal = wide && allowedOverflow.test(style.overflowX);
    const vertical = tall && allowedOverflow.test(style.overflowY);
    if ((horizontal || vertical) && !node.closest(`${embedded}, ${protectedInput}, ${unavailable}`)
      && !backingSelect(node) && exposed(node)) return { horizontal, vertical };
  };
  const selectable = (node: HTMLElement): node is HTMLSelectElement => node instanceof HTMLSelectElement
    && !backingSelect(node) && exposed(node) && !node.closest(embedded) && node.getAttribute('aria-readonly') !== 'true';
  const optionAvailable = (option: HTMLOptionElement) => !option.closest(unavailable) && branchShown(option) && styleOf(option).visibility === 'visible';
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
      if (!control(node) || !insideModal(node) || label(node, controlRoot) !== targetLabel) continue;
      if (match) throw new Error('Browser wait control label is ambiguous. Narrow the scope or use a unique label.');
      match = node;
    }
    return !!match && visible(match) && !blockedLink(match) && match.getAttribute('aria-readonly') !== 'true'
      && (!(match instanceof HTMLInputElement || match instanceof HTMLTextAreaElement) || !match.readOnly);
  }
  const checkPoint = (target: Element | null, x: number, y: number) => {
    let hit = target;
    while (hit?.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    if (!hit || hit.closest(`${embedded}, ${protectedInput}, ${unavailable}`) || inClosedPopup(hit)) {
      throw new Error('This point is outside the available page controls.');
    }
    checkLink(hit);
  };
  const samplePoints = (rect: Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>): Point[] => {
    const left = Math.max(0, rect.left);
    const top = Math.max(0, rect.top);
    const right = Math.min(innerWidth, rect.right);
    const bottom = Math.min(innerHeight, rect.bottom);
    if (left >= right || top >= bottom) return [];
    return [[0.5, 0.5], [0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]].map(([x, y]) =>
      ({ x: left + x * (right - left), y: top + y * (bottom - top) }));
  };
  const hitAt = ({ x, y }: Point) => document.elementFromPoint(x, y);
  const assertScrollReachable = (panel?: HTMLElement) => {
    const points = samplePoints(panel?.getBoundingClientRect() ?? { left: 0, top: 0, right: innerWidth, bottom: innerHeight });
    const candidates = new Map<HTMLElement, Point[]>();
    for (const point of points) {
      // A viewport scroll targets the main document, not the content at a point.
      // For a panel the ordinary hit must already belong to its visible surface.
      const hit = panel ? hitAt(point) : document.documentElement;
      if (!hit || (panel && (!panel.contains(hit) || !branchShown(hit)
        || hit.closest(`${embedded}, ${protectedInput}, ${unavailable}`)))) continue;
      let host: Element | null = hit;
      // A real IMG, CANVAS or SVG hit cannot be retargeted by an author shadow
      // root, but won't render an HTML probe. Don't climb from SVG <use>, which
      // can retarget a hit from its instance tree, or from ordinary HTML hosts.
      if (panel && (hit instanceof HTMLImageElement || hit instanceof HTMLCanvasElement
        || (hit instanceof SVGElement && !(hit instanceof SVGUseElement)))) {
        host = hit.parentElement;
        while (host && !(host instanceof HTMLElement)) host = host.parentElement;
      }
      if (!(host instanceof HTMLElement) || (panel && !panel.contains(host))) continue;
      const sameHost = candidates.get(host);
      if (sameHost) sameHost.push(point);
      else candidates.set(host, [point]);
    }
    const unavailableScroll = () => new Error('This scroll target is not reachable in the active page. It may be offscreen, covered, or blocked by a modal dialog.');
    if (!candidates.size) throw unavailableScroll();
    // The probe only narrows the first test: Chromium must hit this exact child
    // at the *same* point. When the hit is a shadow host, the probe stays
    // unassigned there, so a retargeted hit is not proof of reachability.
    // Scrolling runs in this same renderer task, after the probe is removed.
    const probe = document.createElement('span');
    probe.slot = `workspace-${crypto.getRandomValues(new Uint32Array(4)).join('-')}`;
    const css = { all: 'initial', display: 'block', position: 'fixed', inset: '0', opacity: '0', 'pointer-events': 'auto', 'z-index': '2147483647' };
    for (const [name, value] of Object.entries(css)) probe.style.setProperty(name, value, 'important');
    for (const [host, hits] of candidates) {
      try {
        host.append(probe);
        if (hits.some(point => hitAt(point) === probe)) return;
      } finally { probe.remove(); }
    }
    throw unavailableScroll();
  };
  if (command.action === 'click-point') {
    if (JSON.stringify(viewport()) !== JSON.stringify(command.viewport)) throw new Error('The page moved. Take a fresh screenshot.');
    const { x, y } = command;
    checkPoint(document.elementFromPoint(x, y), x, y);
    indicate('click', x, y);
    return { x, y };
  }
  if (command.action === 'snapshot') {
    const root = command.scope ? within(command.scope) : document;
    const refs = new Map<string, Ref>();
    const addRef = (node: HTMLElement, kind: Ref['kind']) => {
      const ref = `${command.token}:${refs.size + 1}`;
      refs.set(ref, { node, kind });
      return ref;
    };
    const options: HTMLElement[] = [];
    const other: HTMLElement[] = [];
    const unavailableControls: { type: string; label: string; checked?: ReturnType<typeof checked> }[] = [];
    const activeIds = new Set(Array.from(document.querySelectorAll('[aria-activedescendant]'), node => node.getAttribute('aria-activedescendant')));
    const candidates = root.querySelectorAll(controlSelector);
    for (const node of candidates) {
      if (!control(node)) continue;
      const isOption = typeOf(node) === 'option';
      if (node.closest(unavailable) || !insideModal(node)) {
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
    let optionBudget = 60;
    const availableOptions = (node: HTMLElement) => {
      if (!optionBudget || !selectable(node) || node.multiple || blockedLink(node)) return;
      const values = new Map<string, HTMLOptionElement | null>();
      for (const option of node.options) {
        const value = option.value;
        if (value.length <= 160 && optionAvailable(option)) values.set(value, values.has(value) ? null : option);
      }
      const result: { label: string; value: string }[] = [];
      for (const [value, option] of values) {
        if (!option) continue;
        result.push({ label: clean(option.label), value });
        if (!--optionBudget || result.length === 20) break;
      }
      return result;
    };
    const returned = new Set([...other.slice(0, 100 - options.length), ...options]);
    const controls = Array.from(returned, node => {
      if (passwordInput(node)) {
        return { ref: addRef(node, 'password'), type: 'input', label: label(node, root), fillable: true };
      }
      const ref = addRef(node, 'control');
      const type = typeOf(node);
      const selection = selectedOptions(node, root);
      const choices = availableOptions(node);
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
        ...(choices ? { availableOptions: choices } : {}),
        ...(type === 'option' && node.id && activeIds.has(node.id) ? { active: true } : {}),
        // Tom Select sets aria-selected on the highlighted option, not the committed selection.
        ...(type === 'option' && node.hasAttribute('aria-selected') && !node.closest('.ts-dropdown') ? { selected: node.getAttribute('aria-selected') === 'true' } : {}),
      };
    });
    const scrollRegions: { ref: string; label: string; axes: string[] }[] = [];
    const { delegatedBody } = viewportOverflow();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let panel = root instanceof HTMLElement ? root : walker.nextNode();
    for (let scanned = 0; panel && scanned < 10_000 && scrollRegions.length < 20; scanned++, panel = walker.nextNode()) {
      if (!(panel instanceof HTMLElement)) continue;
      const axes = scrollableAxes(panel, delegatedBody);
      if (!axes) continue;
      const name = ariaName(panel, root) || panel.id || textOf(panel, 160);
      scrollRegions.push({ ref: addRef(panel, 'scroll'), label: clean(name),
        axes: [...(axes.horizontal ? ['horizontal'] : []), ...(axes.vertical ? ['vertical'] : [])] });
    }
    world.workspaceBrowserRefs = refs;
    const validation: { type: string; label: string; message?: string }[] = [];
    for (const node of candidates) {
      if (validation.length >= 30) break;
      if (!(node instanceof HTMLElement) || returned.has(node) || passwordInput(node) || !isInvalid(node) || !control(node)) continue;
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
      ...(scrollRegions.length ? { scrollRegions } : {}),
      ...(validation.length ? { validation } : {}),
      ...(unavailableControls.length ? { unavailableControls } : {}),
      ...(!command.scope ? { scopes } : {}),
    };
  }
  if (command.action === 'mark-hover') {
    if (performance.timeOrigin === command.viewport.documentTime && location.href === command.viewport.url) {
      indicate('hover', command.point.x, command.point.y);
    }
    return null;
  }
  const target = command.ref ? world.workspaceBrowserRefs?.get(command.ref) : undefined;
  if (command.action === 'scroll') {
    checkUnambiguousModal();
    const horizontal = command.direction === 'left' || command.direction === 'right';
    const amount = command.direction === 'up' || command.direction === 'left' ? -command.pixels : command.pixels;
    const delta: ScrollToOptions = { left: horizontal ? amount : 0, top: horizontal ? 0 : amount, behavior: 'instant' };
    const { style, delegatedBody } = viewportOverflow();
    if (!command.ref) {
      if (activeModal || modalBlocked) throw new Error('The page viewport is unavailable while a modal dialog is active.');
      const overflow = horizontal ? style.overflowX : style.overflowY;
      if (overflow === 'hidden' || overflow === 'clip') throw new Error('The page does not allow viewport scrolling on this axis.');
      const before = horizontal ? scrollX : scrollY;
      assertScrollReachable();
      window.scrollBy(delta);
      return before !== (horizontal ? scrollX : scrollY);
    }
    const region = target?.kind === 'scroll' ? target.node : undefined;
    const axes = region?.isConnected && scrollableAxes(region, delegatedBody);
    if (!region || !axes) throw new Error('This scroll region is stale or unavailable. Use a scroll region ref from a fresh snapshot.');
    if (!(horizontal ? axes.horizontal : axes.vertical)) throw new Error('This scroll region does not scroll on that axis.');
    const before = horizontal ? region.scrollLeft : region.scrollTop;
    assertScrollReachable(region);
    region.scrollBy(delta);
    return before !== (horizontal ? region.scrollLeft : region.scrollTop);
  }
  const node = target?.node;
  const passwordFill = target?.kind === 'password' && command.action === 'fill';
  if (!node?.isConnected || (passwordFill ? !passwordEditable(node) : target?.kind !== 'control' || node.matches(protectedInput))
    || !visible(node) || inClosedPopup(node)) {
    throw new Error('This control is stale or unavailable. Take a fresh snapshot.');
  }
  if (command.action === 'select') {
    checkUnambiguousModal();
    if (!(node instanceof HTMLSelectElement) || backingSelect(node)) throw new Error('Use select with a native select control, not a custom dropdown.');
    if (!selectable(node) || !insideModal(node)) throw new Error('This select is unavailable. Take a fresh snapshot.');
    if (node.multiple) throw new Error('Browser select does not support multiple-selection controls.');
    checkLink(node);
    let index = -1;
    for (const option of node.options) {
      // :disabled includes options in a disabled optgroup; reject hidden options too.
      if (option.value !== command.value || !optionAvailable(option)) continue;
      if (index !== -1) throw new Error('More than one enabled option has that exact value.');
      index = option.index;
    }
    if (index === -1) throw new Error('No enabled option matches that exact value.');
    // The host's modal observation can be stale, particularly for closed shadow
    // DOM. A native select cannot host an author shadow root; require that the
    // browser can hit the select itself in the same task as the mutation.
    if (!samplePoints(node.getBoundingClientRect()).some(point => hitAt(point) === node)) {
      throw new Error('This select is not reachable in the active page. It may be offscreen, covered, or blocked by a modal dialog.');
    }
    if (node.selectedIndex === index) return false;
    node.selectedIndex = index;
    node.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    node.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }
  if (command.action === 'hover' || command.action === 'verify-hover') {
    checkLink(node);
    if (!exposed(node) || node.closest(embedded)) throw new Error('This control is unavailable. Take a fresh snapshot.');
    const view = viewport();
    const { left, top, right, bottom } = node.getBoundingClientRect();
    const x = Math.floor((Math.max(0, left) + Math.min(innerWidth, right)) / 2);
    const y = Math.floor((Math.max(0, top) + Math.min(innerHeight, bottom)) / 2);
    if (command.action === 'verify-hover' && (x !== command.point.x || y !== command.point.y || JSON.stringify(view) !== JSON.stringify(command.viewport))) {
      throw new Error('The hover target moved. Take a fresh snapshot.');
    }
    const hit = document.elementFromPoint(x, y);
    if (!hit || !node.contains(hit)) throw new Error('This control is covered or outside the viewport. Scroll it into view before hovering.');
    checkPoint(hit, x, y);
    return { point: { x, y }, viewport: view };
  }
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
    // Focus handlers can hide an ancestor or close a popup without changing its layout.
    if (passwordFill) {
      refreshPopupState();
      branches = new WeakMap();
    }
    if (document.activeElement !== node || !node.isConnected || !visible(node) || !fillable(node)
      || (passwordFill ? !passwordEditable(node) : node.matches(protectedInput))) {
      throw new Error('This field could not be focused. Take a fresh snapshot.');
    }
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

export async function clearBrowserPointer(contents: WebContents, settled: boolean) {
  if (contents.isDestroyed()) return;
  try {
    await contents.executeJavaScriptInIsolatedWorld(browserWorld, [{
      code: `globalThis.workspaceBrowserPointer?.clear(${settled}); void 0`,
    }]);
  } catch { /* The document may already be gone. */ }
}

async function waitForBrowser(action: WaitAction, probe: (command: Omit<WaitAction, 'timeoutMs'>, verify: () => void) => Promise<boolean>,
  signal: AbortSignal, check: () => void, rejectEarly: (reason: unknown) => void): Promise<BrowserToolReply> {
  const { timeoutMs, ...command } = action;
  const controller = new AbortController();
  const pending = AbortSignal.any([signal, controller.signal]);
  pending.throwIfAborted();
  const timeout = new Error(`Browser wait timed out after ${timeoutMs} ms (${action.until.kind}). Take a fresh snapshot to check the page.`);
  const deadline = performance.now() + timeoutMs;
  const timer = setTimeout(() => controller.abort(timeout), timeoutMs);
  const abort = () => rejectEarly(pending.reason);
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
      const matched = await probe(command, verify);
      verify();
      if (matched) return { text: `Browser wait matched (${action.until.kind}). Take a fresh snapshot to verify the result.` };
      await delay(100, undefined, { signal: pending });
    }
  }
  // Don't race the worker itself: a probe may still be in Chromium and own
  // the card's debugger even after the caller has received its cancellation.
  try { return await testUntilReady(); }
  finally {
    clearTimeout(timer);
    pending.removeEventListener('abort', abort);
    controller.abort();
  }
}

export async function automateBrowser(contents: WebContents, origin: string, action: Exclude<BrowserCardAction, { action: 'open' | 'diagnostics' }>,
  state: BrowserAutomationState, check: () => void, signal: AbortSignal, rejectEarly: (reason: unknown) => void): Promise<BrowserToolReply> {
  async function run<T>(command: DomAction, modalScope?: ModalScope, verify = check): Promise<T> {
    verify();
    const call = `(${inspectPage.toString()})(${JSON.stringify(command)},${JSON.stringify(origin)},${browserDomId},(${showPointer.toString()}),${JSON.stringify(modalScope)})`;
    // Electron replaces uncaught renderer exceptions with a generic IPC error.
    const result: { value: T; error?: string } = await contents.executeJavaScriptInIsolatedWorld(browserWorld, [{
      code: `(() => { try { return { value: ${call} }; } catch (error) { return { error: error.message }; } })()`,
    }]);
    verify();
    if (result.error) throw new Error(result.error);
    return result.value;
  }
  async function capture() {
    check();
    const image = await contents.capturePage(undefined, { stayHidden: true });
    check();
    if (image.isEmpty()) throw new Error('The browser did not capture a page.');
    const { width, height } = image.getSize();
    const scale = Math.min(1, browserScreenshotLimit / Math.max(width, height));
    const size = { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
    const jpeg = image.resize(size).toJPEG(82);
    return { ...size, jpeg, hash: createHash('sha256').update(jpeg).digest('hex') };
  }
  async function dispatch<T>(send: (command: WebContents['debugger']['sendCommand']) => Promise<T>, verify = check) {
    verify();
    const api = contents.debugger;
    api.attach('1.3');
    try {
      return await send((...args) => {
        verify(); // Stop even the follow-up CDP calls that were not dispatched yet.
        return api.sendCommand(...args);
      });
    } finally { if (api.isAttached()) api.detach(); }
  }
  async function inspectModalScope(send: WebContents['debugger']['sendCommand']): Promise<ModalScope> {
    await send('DOM.enable');
    // Initialize the DOM agent. A top-layer node can belong to a local child
    // frame; only modal dialogs belonging to the main document affect its refs.
    await send('DOM.getDocument', { depth: 0 });
    const { nodeIds } = await send('DOM.getTopLayerElements');
    let executionContextId: number | undefined;
    let scope: ModalScope = null;
    for (const nodeId of nodeIds) {
      check();
      const { node } = await send('DOM.describeNode', { nodeId });
      if (node.localName !== 'dialog') continue;
      if (executionContextId === undefined) {
        const { frameTree } = await send('Page.getFrameTree');
        const world = await send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'Workspace modal inspection' });
        executionContextId = world.executionContextId;
      }
      const { object } = await send('DOM.resolveNode', { nodeId, executionContextId, objectGroup: 'workspace-modal' });
      const { result, exceptionDetails } = await send('Runtime.callFunctionOn', {
        objectId: object.objectId, returnByValue: true,
        functionDeclaration: `function () {
          if (this.ownerDocument !== document || !this.matches('dialog:modal')) return null;
          return this.getRootNode() === document ? 'single' : 'shadow';
        }`,
      });
      if (exceptionDetails) throw new Error('The modal dialog changed. Take a fresh snapshot.');
      await send('Runtime.releaseObjectGroup', { objectGroup: 'workspace-modal' });
      if (result.value !== 'single' && result.value !== 'shadow') continue;
      if (scope) return 'multiple';
      scope = result.value;
    }
    return scope;
  }
  const runWithModal = <T,>(command: DomAction, verify = check) => dispatch(async send => run<T>(command, await inspectModalScope(send), verify), verify);
  async function checkMainFrame(send: WebContents['debugger']['sendCommand'], point: Point) {
    const { frameTree } = await send('Page.getFrameTree');
    const hit = await send('DOM.getNodeForLocation', point);
    const { frameId, backendNodeId } = hit;
    // Chromium can return the frame owner in the main document for an out-of-process frame.
    const { node } = await send('DOM.describeNode', { backendNodeId });
    if (frameId !== frameTree.frame.id || ['iframe', 'frame', 'object', 'embed'].includes(node.localName)) {
      throw new Error('Pointer input must be on the main page, not an embedded frame.');
    }
    return hit;
  }
  async function click(point: Point, checkFrame = false) {
    await dispatch(async send => {
      if (checkFrame) await checkMainFrame(send, point);
      const mouse = { ...point, button: 'left', clickCount: 1 };
      await send('Input.dispatchMouseEvent', { ...mouse, type: 'mousePressed' });
      // The checked send also guards release, which can activate a control.
      await send('Input.dispatchMouseEvent', { ...mouse, type: 'mouseReleased' });
    });
    return { text: 'Clicked. Take a fresh snapshot to see the result.' };
  }
  async function playwright(request: BrowserAriaSnapshot | BrowserLocatorAction): Promise<BrowserToolReply> {
    const token = randomUUID();
    const operation = request.action === 'locator' ? request.operation : 'aria-snapshot';
    const mutates = operation !== 'aria-snapshot' && operation !== 'count' && operation !== 'wait';
    if (mutates) delete state.screenshot;
    const timeoutMs = request.action === 'locator' ? request.timeoutMs : 5_000;
    let last = 'waiting for the page';
    const timeout = new AbortController();
    const pending = AbortSignal.any([signal, timeout.signal]);
    const deadline = performance.now() + timeoutMs;
    const timeoutError = () => new Error(`Playwright ${operation} timed out after ${timeoutMs} ms: ${last}.`);
    const timer = setTimeout(() => timeout.abort(timeoutError()), timeoutMs);
    const abort = () => rejectEarly(pending.reason);
    pending.addEventListener('abort', abort, { once: true });
    const verify = () => {
      pending.throwIfAborted();
      if (performance.now() >= deadline) throw timeoutError();
      check();
    };
    async function read(phase: PlaywrightCommand['phase'], modal?: ModalScope) {
      verify();
      const command: PlaywrightCommand = { request, phase, token, modal };
      const call = `(${inspectPlaywright.toString()})(${JSON.stringify(command)},${JSON.stringify(origin)},(${showPointer.toString()}))`;
      const result = await contents.executeJavaScriptInIsolatedWorld(browserWorld, [{ code: `(() => {
        try { return ${call}; } catch { return { kind: 'error', reason: 'Playwright could not inspect the current page.' }; }
      })()` }]) as PlaywrightResult;
      verify();
      if (result.kind === 'error') throw new Error(result.reason);
      return result;
    }
    async function ready(phase: PlaywrightCommand['phase'], modal: ModalScope) {
      const result = await read(phase, modal);
      if (result.kind !== 'ready') throw new Error('The Playwright target changed. Inspect the page before retrying.');
      return result;
    }
    async function pressKey(send: WebContents['debugger']['sendCommand'], key: BrowserKey | 'Backspace') {
      const input = { key: key === 'Space' ? ' ' : key, code: key, windowsVirtualKeyCode: key === 'Backspace' ? 8 : keyCodes[key] };
      const text = key === 'Enter' ? '\r' : key === 'Space' ? ' ' : undefined;
      await send('Input.dispatchKeyEvent', { ...input, ...(text ? { type: 'keyDown', text } : { type: 'rawKeyDown' }) });
      await send('Input.dispatchKeyEvent', { ...input, type: 'keyUp' });
    }
    try {
      verify();
      if (!state.playwrightReady) {
        const initialized = await contents.executeJavaScriptInIsolatedWorld(browserWorld, [{ code: initializePlaywright(origin) }]);
        verify();
        if (initialized !== true) throw new Error('Could not initialize Playwright on the shared page.');
        state.playwrightReady = true;
      }
      for (;;) {
        const result = mutates ? await dispatch(async send => read('probe', await inspectModalScope(send)), verify) : await read('probe');
        if (result.kind === 'read') return { text: JSON.stringify(result.value) };
        if (result.kind === 'pending') {
          last = result.reason;
          await delay(80, undefined, { signal: pending });
          continue;
        }
        if (result.kind === 'ready') {
          if (result.already || operation === 'scroll-into-view') return { text: JSON.stringify({ operation, ...(result.already && { already: true }) }) };
          break;
        }
      }
      if (request.action !== 'locator') throw new Error('Invalid Playwright result.');
      // Do not retry after input starts. Even a failed check can follow an action that took effect.
      await dispatch(async send => {
        const modal = await inspectModalScope(send);
        if (request.operation === 'select') { await ready('commit', modal); return; }
        if (request.operation === 'fill' || request.operation === 'press') {
          const result = await ready('commit', modal);
          if (request.operation === 'press' || result.needsInput) {
            await ready('focus', modal);
            if (request.operation === 'press') await pressKey(send, request.key);
            else if (request.text === '') await pressKey(send, 'Backspace');
            else await send('Input.insertText', { text: request.text });
          }
          return;
        }
        const observed = await ready('pointer', modal);
        if (observed.already) return;
        const point = observed.point;
        if (!point || !observed.documentPoint) throw new Error('The Playwright target has no reachable point.');
        await checkMainFrame(send, observed.documentPoint);
        await send('Input.dispatchMouseEvent', { ...point, type: 'mouseMoved' });
        if (request.operation === 'hover') {
          // Hover may reveal an overlay. Drawing the marker is optional once the move was sent.
          await read('commit', modal).catch(() => {});
          pending.throwIfAborted();
          return;
        }
        const verified = await ready('commit', await inspectModalScope(send));
        if (verified.already) return;
        for (let clickCount = 1; clickCount <= (request.operation === 'dblclick' ? 2 : 1); clickCount++) {
          const current = clickCount > 1 ? await ready('pointer', await inspectModalScope(send)) : verified;
          if (!current.documentPoint) throw new Error('The Playwright target moved before input.');
          await checkMainFrame(send, current.documentPoint);
          const mouse = { ...point, button: 'left', clickCount };
          await send('Input.dispatchMouseEvent', { ...mouse, type: 'mousePressed' });
          await send('Input.dispatchMouseEvent', { ...mouse, type: 'mouseReleased' });
        }
        if (request.operation === 'check' || request.operation === 'uncheck') await ready('checked', await inspectModalScope(send));
      }, verify);
      return { text: JSON.stringify({ operation }) };
    } finally {
      clearTimeout(timer);
      pending.removeEventListener('abort', abort);
    }
  }
  if (action.action === 'locator' || action.action === 'aria-snapshot') return playwright(action);
  if (action.action === 'wait') {
    const probe = action.until.kind === 'control-ready' ? runWithModal<boolean>
      : (command: DomAction, verify: () => void) => run<boolean>(command, undefined, verify);
    return waitForBrowser(action, probe, signal, check, rejectEarly);
  }
  if (action.action === 'snapshot') {
    const token = randomUUID();
    const page = await runWithModal<object>({ ...action, token });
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
  if (action.ref !== undefined && (!state.snapshot || !action.ref.startsWith(`${state.snapshot}:`))) {
    throw new Error('This ref is stale or unavailable. Take a fresh snapshot.');
  }
  if (action.action === 'scroll') {
    const moved = await runWithModal<boolean>(action);
    return { text: moved ? 'Scrolled. Take a fresh snapshot or screenshot to see the result.' : 'No scroll movement (the target may be at its boundary).' };
  }
  if (action.action === 'hover') {
    const target = await dispatch(async send => {
      const target = await run<HoverTarget>(action);
      const { point } = target;
      const first = await checkMainFrame(send, point);
      await run({ action: 'verify-hover', ref: action.ref, ...target });
      const latest = await send('DOM.getNodeForLocation', point);
      if (latest.frameId !== first.frameId || latest.backendNodeId !== first.backendNodeId) {
        throw new Error('The hover target changed. Take a fresh snapshot.');
      }
      check();
      await send('Input.dispatchMouseEvent', { ...point, type: 'mouseMoved' });
      return target;
    });
    // A page can react to the marker via CSS or a mutation observer. Never let it
    // affect hit-testing for this move, and don't draw after navigation or revoke.
    await run({ action: 'mark-hover', ref: action.ref, ...target }).catch(() => {});
    return { text: 'Hovered. Take a fresh snapshot to see the result.' };
  }
  if (action.action === 'select') {
    const changed = await runWithModal<boolean>(action);
    return { text: `${changed ? 'Selected the option.' : 'The option was already selected.'} Take a fresh snapshot to verify selectedOptions.` };
  }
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
