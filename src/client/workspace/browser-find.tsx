import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { useEffectEvent, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Button } from '@/ui/shadcn/button';
import { Input } from '@/ui/shadcn/input';
import { browserFindTextLimit, type BrowserFindCommand, type BrowserFindEvent, type BrowserScope } from '../../shared/browser';

const mac = navigator.platform.startsWith('Mac');
export const findShortcut = mac ? '⌘F' : 'Ctrl+F';
export const findAriaShortcut = mac ? 'Meta+F' : 'Control+F';

type Match = { matches: number; active: number };

export function useBrowserFind({ scope, section, visible, ready, suggestionsId, closeSuggestions }: {
  scope: BrowserScope; section: RefObject<HTMLElement | null>; visible: boolean; ready: boolean;
  suggestionsId: string; closeSuggestions(): void;
}) {
  const available = typeof window.workspace.onBrowserFind === 'function';
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [match, setMatch] = useState<Match>();
  const session = useRef<string>(undefined);
  const token = useRef<string>(undefined);
  const guestTransfer = useRef<symbol>(undefined);
  const previousFocus = useRef<HTMLElement | 'page' | undefined>(undefined);
  const field = useRef<HTMLInputElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();

  const command = (input: BrowserFindCommand) => window.workspace.browserCommand(scope, input);

  function ownsFocus(target: EventTarget | null) {
    if (!(target instanceof HTMLElement) || !section.current) return false;
    if (section.current.contains(target)) return true;
    const panel = section.current.closest('[role="tabpanel"]');
    return target.matches('[role="tab"][aria-selected="true"]') && target.getAttribute('aria-controls') === panel?.id;
  }

  function canUseFind() {
    return available && visible && ready && !document.hidden && section.current && !section.current.closest('[hidden], [inert]')
      && !document.querySelector('dialog[open], [data-slot="dialog-overlay"], [role="menu"], [role="dialog"][aria-modal="true"]')
      && Array.from(document.querySelectorAll('[data-radix-popper-content-wrapper]')).every(overlay => overlay.contains(document.getElementById(suggestionsId)));
  }

  function focusField() {
    field.current?.focus();
    field.current?.select();
  }

  function show(from: HTMLElement | 'page' | undefined) {
    if (!open || from === 'page' || (from && !bar.current?.contains(from))) previousFocus.current = from;
    closeSuggestions();
    if (open) focusField();
    else setOpen(true);
  }

  function openFromToolbar(from: HTMLElement | undefined = trigger.current ?? undefined) {
    if (!canUseFind()) return;
    guestTransfer.current = undefined;
    if (!open) {
      const active = session.current ??= crypto.randomUUID();
      void command({ action: 'find-open', session: active, fromGuest: false }).catch(() => {});
    }
    show(from);
  }

  function clear() {
    guestTransfer.current = undefined;
    session.current = undefined;
    token.current = undefined;
    previousFocus.current = undefined;
    setOpen(false);
    setText('');
    setMatch(undefined);
  }

  function close() {
    const from = previousFocus.current;
    const restore = Boolean(canUseFind() && document.hasFocus() && bar.current?.contains(document.activeElement));
    if (session.current) void command({ action: 'find-close', session: session.current, restorePageFocus: restore && from === 'page' }).catch(() => {});
    if (restore && from !== 'page') {
      (from?.isConnected && ownsFocus(from) ? from : trigger.current)?.focus();
    }
    clear();
  }

  function update(text: string) {
    if (!session.current) return;
    setText(text);
    setMatch(undefined);
    token.current = crypto.randomUUID();
    void command({ action: 'find-query', session: session.current, token: token.current, text }).catch(() => {});
  }

  function step(forward: boolean) {
    if (!session.current || !match?.matches) return;
    token.current = crypto.randomUUID();
    void command({ action: 'find-step', session: session.current, token: token.current, forward }).catch(() => {});
  }

  const receive = useEffectEvent(async (event: BrowserFindEvent, current: () => boolean) => {
    if (event.id !== scope.id) return;
    if (event.kind !== 'shortcut') {
      if (event.session !== session.current) return;
      if (event.kind === 'reset') clear();
      else if (event.token === token.current) setMatch({ matches: event.matches, active: event.active });
    } else if (canUseFind() && !guestTransfer.current) {
      const previous = document.activeElement;
      const active = session.current ??= crypto.randomUUID();
      const transfer = guestTransfer.current = Symbol();
      const transferred = await command({ action: 'find-open', session: active, fromGuest: true }).then(() => true, () => false);
      if (!current() || guestTransfer.current !== transfer) return;
      guestTransfer.current = undefined;
      // A newer focus interaction in the host must not be overwritten by the reply.
      if (transferred && canUseFind() && document.hasFocus() && (document.activeElement === previous || document.activeElement === document.body)) show('page');
      else if (!field.current) {
        if (transferred) void command({ action: 'find-close', session: active, restorePageFocus: false }).catch(() => {});
        clear();
      }
    }
  });
  useLayoutEffect(() => {
    if (!visible || !available) { clear(); return; }
    let live = true;
    const unsubscribe = window.workspace.onBrowserFind?.(event => { void receive(event, () => live); });
    return () => { live = false; unsubscribe?.(); };
  }, [scope, visible, available]);
  useLayoutEffect(() => {
    if (open) focusField();
  }, [open]);

  const keyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey || !ownsFocus(event.target) || !canUseFind()) return;
    if (event.key.toLowerCase() === 'f' && (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) {
      event.preventDefault();
      if (!event.repeat) openFromToolbar(event.target as HTMLElement);
    } else if (open && event.key === 'Escape' && !event.metaKey && !event.ctrlKey && !document.getElementById(suggestionsId)) {
      event.preventDefault();
      close();
    }
  });
  useLayoutEffect(() => {
    if (!visible || !available) return;
    const handler = (event: KeyboardEvent) => keyDown(event);
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [visible, available]);

  return {
    available, trigger, open, id, openFromToolbar,
    bar: visible && open && <div id={id} ref={bar} role="group" aria-label="Find on page" className="flex min-w-0 flex-wrap items-center gap-1.5 border-b border-border px-2 py-1.5"
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
        if (event.key === 'Enter' && event.target === field.current) {
          event.preventDefault();
          step(!event.shiftKey);
        }
      }}>
      <Input ref={field} type="text" aria-label="Find text on page" className="h-[30px] min-w-24 flex-1 rounded border-border bg-background px-2 text-sm dark:bg-background"
        autoComplete="off" spellCheck={false} maxLength={browserFindTextLimit} placeholder="Find on page" value={text} onChange={event => update(event.target.value)} />
      <span role="status" className="min-w-12 text-center text-xs tabular-nums text-muted-foreground">
        {text && (match ? `${match.active} / ${match.matches}` : '…')}
      </span>
      <Button type="button" size="status" variant="compact-outline" aria-label="Previous match" title="Previous match (Shift+Enter)" disabled={!match?.matches} onClick={() => step(false)}><ChevronUp aria-hidden="true" /></Button>
      <Button type="button" size="status" variant="compact-outline" aria-label="Next match" title="Next match (Enter)" disabled={!match?.matches} onClick={() => step(true)}><ChevronDown aria-hidden="true" /></Button>
      <Button type="button" size="status" variant="compact-outline" aria-label="Close find" title="Close find (Escape)" onClick={close}><X aria-hidden="true" /></Button>
    </div>,
  };
}
