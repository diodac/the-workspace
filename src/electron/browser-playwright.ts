import { readFileSync } from 'node:fs';
import type { BrowserAriaSnapshot, BrowserLocatorAction } from '../shared/browser';

export type PlaywrightPoint = { x: number; y: number };
export type PlaywrightCommand = { request: BrowserAriaSnapshot | BrowserLocatorAction; token: string;
  phase: 'probe' | 'commit' | 'pointer' | 'focus' | 'checked'; modal?: 'single' | 'multiple' | 'shadow' | null };
export type PlaywrightResult = { kind: 'pending'; reason: string } | { kind: 'error'; reason: string }
  | { kind: 'ready'; point?: PlaywrightPoint; documentPoint?: PlaywrightPoint; already?: true; needsInput?: true } | { kind: 'read'; value: unknown };

type AriaNode = Partial<Record<'role' | 'name' | 'text' | 'placeholder' | 'checked' | 'disabled' | 'expanded' | 'invalid' | 'level' | 'pressed' | 'selected', string | boolean | number>>
  & { children?: (AriaNode | string)[] };
type Engine = {
  parseSelector(selector: string): unknown;
  querySelectorAll(selector: unknown, root: Document | Element): Element[];
  elementState(node: Element, state: string, frameVisible?: boolean): { matches: boolean; received?: string };
  expectHitTarget(point: PlaywrightPoint, target: Element): unknown;
  fill(node: Element, value: string): string;
  selectOptions(node: Element, options: HTMLOptionElement[]): unknown;
  ariaSnapshotJSON(node: Element, options: { depth: number; mode: 'default' }): { json: AriaNode[] };
};

type Remembered = { token: string; node: Element; box: string; point?: PlaywrightPoint };
type World = typeof globalThis & { workspacePlaywright?: Engine; workspacePlaywrightTarget?: Remembered };

let injected: string | undefined;
export function initializePlaywright(origin: string) {
  injected ??= readFileSync(new URL('./playwright-injected.txt', import.meta.url), 'utf8');
  return `(() => {
    if (location.origin !== ${JSON.stringify(origin)}) return false;
    if (!globalThis.workspacePlaywright) {
      const module = {};
      ${injected}
      globalThis.workspacePlaywright = new (module.exports.InjectedScript())(globalThis, {
        isUnderTest: false, sdkLanguage: 'javascript', frameSeq: 0, testIdAttributeName: 'data-testid',
        stableRafCount: 1, browserName: 'chromium', shouldPrependErrorPrefix: false, isUtilityWorld: true, customEngines: [],
      });
    }
    return true;
  })()`;
}

// Runs in the Browser's isolated world. Only the pinned engine and validated data enter this function.
export function inspectPlaywright(command: PlaywrightCommand, origin: string,
  indicate: (kind: 'click' | 'fill' | 'hover', x: number, y: number, rect?: { width: number; height: number }) => void): PlaywrightResult {
  const world = globalThis as World;
  const engine = world.workspacePlaywright;
  const { request, phase, token, modal } = command;
  const pending = (reason: string): PlaywrightResult => ({ kind: 'pending', reason });
  const error = (reason: string): PlaywrightResult => ({ kind: 'error', reason });
  if (location.origin !== origin || !engine) return error('The shared page changed.');
  const blocked = 'iframe, frame, object, embed, input:is([type="password"], [type="file"], [type="hidden"])';
  const unavailable = '[hidden], [inert], [aria-hidden="true"], [aria-disabled="true"], :disabled, .ss-option.ss-disabled';
  const parent = (node: Element) => node.parentElement ?? ((node.getRootNode() as ShadowRoot).host || null);
  function closest(node: Element | null, selector: string) {
    for (; node; node = parent(node)) if (node.matches(selector)) return node;
    return null;
  }
  function contains(ancestor: Element, node: Element | null) {
    for (; node; node = parent(node)) if (node === ancestor) return true;
    return false;
  }
  function protectedLabel(node: Element) {
    const label = closest(node, 'label');
    return label instanceof HTMLLabelElement && !!label.control?.matches(blocked);
  }
  function linkBlocked(node: Element) {
    const link = closest(node, 'a[href], area[href]');
    return (link instanceof HTMLAnchorElement || link instanceof HTMLAreaElement)
      && link.origin !== origin && !(link.protocol === 'data:' && link.hasAttribute('download'));
  }
  const attr = (value: string, exact = true) => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"${exact ? 's' : 'i'}`;
  let root: Document | Element = document;
  let matches: Element[] = [];
  try {
    for (const [index, step] of (request.locator ?? []).entries()) {
      const selector = step.by === 'role' ? `internal:role=${step.role}${step.name === undefined ? '' : `[name=${attr(step.name, step.exact)}]`}`
        : step.by === 'css' ? `css=${step.text}`
        : step.by === 'test-id' ? `internal:testid=[data-testid=${attr(step.text)}]`
        : step.by === 'placeholder' ? `internal:attr=[placeholder=${attr(step.text, step.exact)}]`
        : `internal:${step.by}=${JSON.stringify(step.text)}${'exact' in step && step.exact === false ? 'i' : 's'}`;
      matches = engine.querySelectorAll(engine.parseSelector(selector), root).filter(element => !closest(element, blocked));
      if (step.nth !== undefined) matches = matches.slice(step.nth, step.nth + 1);
      if (index + 1 !== request.locator!.length) {
        if (matches.length > 1) return error('Playwright locator scope matched several elements; narrow it or specify nth.');
        if (!matches.length) break;
        root = matches[0];
      }
    }
  } catch { return error('Playwright could not parse or match this locator. Check its role or CSS syntax.'); }
  const read = (value: unknown): PlaywrightResult => ({ kind: 'read', value });
  if (request.action === 'locator' && request.operation === 'count') return read({ count: matches.length });
  if (matches.length > 1) return error('Playwright locator matched several elements; narrow it or specify nth.');
  const node = matches[0];
  if (request.action === 'aria-snapshot') {
    const scope = request.locator ? node : document.body;
    if (!scope) return error('No element matches the Playwright snapshot scope.');
    const { json } = engine.ariaSnapshotJSON(scope, { depth: 12, mode: 'default' });
    let budget = 14_000;
    const keep = (entry: AriaNode | string): AriaNode | string | undefined => {
      if (budget <= 0) return;
      budget -= 80;
      const clipped = (text: string) => {
        const result = text.slice(0, Math.min(300, Math.max(0, budget)));
        budget -= JSON.stringify(result).length;
        return result;
      };
      if (typeof entry === 'string') return clipped(entry);
      if (entry.role === 'iframe') return;
      const out: AriaNode = {};
      for (const key of ['role', 'name', 'text', 'placeholder', 'checked', 'disabled', 'expanded', 'invalid', 'level', 'pressed', 'selected'] as const) {
        const value = entry[key];
        if (typeof value === 'string') out[key] = clipped(value);
        else if (typeof value === 'number' || typeof value === 'boolean') out[key] = value;
      }
      if (entry.children) {
        out.children = [];
        for (const child of entry.children) {
          if (budget <= 0) break;
          const next = keep(child);
          if (next !== undefined) out.children.push(next);
        }
      }
      return out;
    };
    const tree = [];
    for (const item of json) {
      if (budget <= 0) break;
      const next = keep(item);
      if (next !== undefined) tree.push(next);
    }
    return read({ tree, ...(budget <= 0 && { truncated: true }) });
  }
  // This world belongs to the main document, so there is no iframe visibility to check.
  const visible = !!node && engine.elementState(node, 'visible', true).matches;
  const enabled = !!node && engine.elementState(node, 'enabled').matches && !closest(node, unavailable);
  if (request.operation === 'wait') {
    const { state } = request;
    const matched = state === 'attached' ? !!node : state === 'detached' ? !node : state === 'visible' ? visible : state === 'hidden' ? !visible : visible && enabled;
    return matched ? read({ matched: state }) : pending(`waiting for ${state}`);
  }
  if (!node || !visible) return pending('target is missing or not visible');
  const modals = [...document.querySelectorAll('dialog:modal')];
  if (modal === 'multiple' || modal === 'shadow' || (modal === 'single' ? modals.length !== 1 : modals.length !== 0)) {
    return pending('the active modal is changing or is not supported');
  }
  if (modal === 'single' && !contains(modals[0], node)) return pending('target is behind a modal');
  if (linkBlocked(node)) return error('The link leaves the shared origin.');
  if (protectedLabel(node)) return error('This label targets a protected field.');
  if (!enabled) return pending('target is disabled or unavailable');
  const { operation } = request;
  let active: Element | null = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  const saved = world.workspacePlaywrightTarget;
  if (phase !== 'probe' && (saved?.token !== token || saved.node !== node)) return error('The Playwright target changed before input.');
  if (phase === 'focus') return active === node || (active && node instanceof HTMLElement && node.isContentEditable && contains(active, node))
    ? { kind: 'ready' } : error('Focus moved before Playwright could send input.');
  if (phase === 'checked') return engine.elementState(node, 'checked').matches === (operation === 'check')
    ? { kind: 'ready' } : error('The control did not reach the requested checked state.');
  if (operation === 'check' || operation === 'uncheck') {
    const role = node.getAttribute('role');
    if (!(node instanceof HTMLInputElement && ['checkbox', 'radio'].includes(node.type)) && !['checkbox', 'radio', 'switch'].includes(role ?? '')) {
      return error('Use check or uncheck with a checkbox, radio button, or switch.');
    }
    if (engine.elementState(node, 'checked').matches === (operation === 'check')) return { kind: 'ready', already: true };
    if (operation === 'uncheck' && (role === 'radio' || node instanceof HTMLInputElement && node.type === 'radio')) return error('Choose another radio button instead of unchecking this one.');
  }
  if (operation === 'fill') {
    if (!(node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement || node instanceof HTMLElement && node.isContentEditable)) {
      return error('To fill a field, locate the input, textarea, or editable element itself.');
    }
    if (!engine.elementState(node, 'editable').matches) return pending('field is not editable');
  }
  if (operation === 'select' && (!(node instanceof HTMLSelectElement) || node.multiple)) return error('Use select on a native single-select. Click a custom widget’s visible options instead.');
  const rect = node.getBoundingClientRect();
  const box = JSON.stringify([rect.x, rect.y, rect.width, rect.height]);
  if (phase === 'probe') {
    node.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    if (operation === 'scroll-into-view') return { kind: 'ready' };
    if (saved?.token !== token || saved.node !== node || saved.box !== box) {
      world.workspacePlaywrightTarget = { token, node, box };
      return pending('waiting for the target to be stable');
    }
  }
  if (operation === 'press' || operation === 'fill') {
    if (phase === 'probe') return { kind: 'ready' };
    if (!(node instanceof HTMLElement)) return error('This target cannot receive keyboard input.');
    if (operation === 'press') {
      node.focus({ preventScroll: true });
      return { kind: 'ready' };
    }
    const result = engine.fill(node, request.text);
    indicate('fill', Math.max(0, rect.x), Math.max(0, rect.y), { width: Math.min(rect.width, innerWidth), height: Math.min(rect.height, innerHeight) });
    if (result === 'needsinput') return { kind: 'ready', needsInput: true };
    return result === 'done' ? { kind: 'ready' } : error('Playwright could not fill this field.');
  }
  const left = Math.max(0, rect.left), right = Math.min(innerWidth, rect.right);
  const top = Math.max(0, rect.top), bottom = Math.min(innerHeight, rect.bottom);
  function reachable(point: PlaywrightPoint) {
    let hit = document.elementFromPoint(point.x, point.y);
    while (hit?.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(point.x, point.y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    return !!hit && !closest(hit, `${blocked}, ${unavailable}`) && !protectedLabel(hit) && !linkBlocked(hit)
      && engine!.expectHitTarget(point, node) === 'done';
  }
  const point = phase === 'probe' && right > left && bottom > top
    ? [[0.5, 0.5], [0.25, 0.25], [0.75, 0.75], [0.25, 0.75], [0.75, 0.25]]
      .map(([x, y]) => ({ x: Math.floor(left + x * (right - left)), y: Math.floor(top + y * (bottom - top)) })).find(reachable)
    : saved?.point;
  if (!point || !reachable(point)) return phase === 'probe' ? pending('target is offscreen or covered') : error('The target moved or is covered.');
  if (phase === 'probe') {
    world.workspacePlaywrightTarget = { token, node, box, point };
    return { kind: 'ready', point };
  }
  if (operation === 'select') {
    const select = node as HTMLSelectElement;
    const option = request.option;
    const matching = [...select.options].filter(item => !item.matches(':disabled') && !closest(item, '[hidden], [aria-hidden="true"]')
      && ('label' in option ? item.label === option.label : item.value === option.value));
    if (matching.length !== 1) return error('Select requires exactly one enabled option with that label or value.');
    if (matching[0].selected) return { kind: 'ready', already: true };
    const result = engine.selectOptions(select, matching);
    return Array.isArray(result) ? { kind: 'ready' } : error('Playwright could not select the option.');
  }
  if (phase === 'commit') indicate(operation === 'hover' ? 'hover' : 'click', point.x, point.y);
  // Chromium DOM hit-testing uses document coordinates; mouse input uses viewport coordinates.
  return { kind: 'ready', point, documentPoint: { x: Math.floor(point.x + scrollX), y: Math.floor(point.y + scrollY) } };
}
