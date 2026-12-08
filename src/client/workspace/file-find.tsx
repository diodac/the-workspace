import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Button } from '../ui/shadcn/button';
import { Input } from '../ui/shadcn/input';

const mac = navigator.platform.startsWith('Mac');
const shortcut = mac ? '⌘F' : 'Ctrl+F';
const label = 'Find in file';
export const fileFindLimit = 1000;

export type FileMatches = { total: number; select(index: number): void };
export type FileFindRequest = { query: string; report(matches: FileMatches | undefined): void };

export function useFileFind(scope: string | undefined) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [matches, report] = useState<FileMatches>();
  const [position, setPosition] = useState<{ scope: string; index: number }>();
  const bar = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const previousFocus = useRef<HTMLElement>(undefined);
  const barId = useId();
  const visible = Boolean(open && scope);
  const count = Math.min(matches?.total ?? 0, fileFindLimit);
  const index = count && position && position.scope === scope ? Math.min(position.index, count - 1) : 0;
  const request = visible && query ? { query, report } : undefined;

  function focusField() {
    field.current?.focus({ preventScroll: true });
    field.current?.select();
  }

  function show(from: HTMLElement) {
    if (!bar.current?.contains(from)) previousFocus.current = from;
    if (open) focusField();
    else setOpen(true);
  }

  function close() {
    const from = previousFocus.current;
    if (bar.current?.contains(document.activeElement)) {
      (from?.isConnected && !from.closest('[hidden], [inert]') ? from : trigger.current)?.focus({ preventScroll: true });
    }
    previousFocus.current = undefined;
    setOpen(false);
    setQuery('');
    report(undefined);
    setPosition(undefined);
  }

  function step(direction: number) {
    if (scope && count) setPosition({ scope, index: (index + direction + count) % count });
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const target = event.target;
    if (!scope || event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.shiftKey
      || !(target instanceof HTMLElement) || !event.currentTarget.contains(target) || target.closest('[inert], [hidden]')) return;
    // Leave review inputs and other editable fields alone, but include the read-only editor and find field.
    if (target !== field.current && !target.closest('[data-file-code]')
      && (target.isContentEditable || target.matches('input:not([readonly]), textarea:not([readonly]), select'))) return;
    if (event.key.toLowerCase() === 'f' && (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) show(target);
    } else if (open && event.key === 'Escape' && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  }

  useLayoutEffect(() => {
    if (open) focusField();
  }, [open]);
  useLayoutEffect(() => {
    if (visible && count) matches?.select(index);
  }, [visible, matches, count, index]);

  return {
    onKeyDown, request,
    trigger: scope && <Button ref={trigger} type="button" variant="compact-outline" size="icon-xs" className="w-9"
      aria-label={label} title={`${label} (${shortcut})`} aria-keyshortcuts={mac ? 'Meta+F' : 'Control+F'}
      aria-expanded={visible} aria-controls={visible ? barId : undefined} onClick={(event) => show(event.currentTarget)}><Search aria-hidden="true" /></Button>,
    bar: visible && <div ref={bar} id={barId} role="group" aria-label={label} className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border px-2 py-1.5" onKeyDown={(event) => {
      if (event.target !== field.current || event.key !== 'Enter' || event.nativeEvent.isComposing || event.altKey || event.metaKey || event.ctrlKey) return;
      event.preventDefault();
      step(event.shiftKey ? -1 : 1);
    }}>
      <Input ref={field} type="text" aria-label="Find text in file" autoComplete="off" spellCheck={false} maxLength={1024}
        className="h-[30px] min-w-24 flex-1 rounded border-border bg-background px-2 text-sm dark:bg-background"
        placeholder={label} value={query} onChange={(event) => { setQuery(event.target.value); setPosition(undefined); report(undefined); }} />
      <span role="status" className="min-w-12 text-center text-xs tabular-nums text-muted-foreground">
        {query && (matches ? count ? `${index + 1} / ${count}${matches.total > count ? '+' : ''}` : 'No matches' : '…')}
      </span>
      <Button type="button" size="status" variant="compact-outline" aria-label="Previous match" title="Previous match (Shift+Enter)" disabled={!count} onClick={() => step(-1)}><ChevronUp aria-hidden="true" /></Button>
      <Button type="button" size="status" variant="compact-outline" aria-label="Next match" title="Next match (Enter)" disabled={!count} onClick={() => step(1)}><ChevronDown aria-hidden="true" /></Button>
      <Button type="button" size="status" variant="compact-outline" aria-label="Close find" title="Close find (Escape)" onClick={close}><X aria-hidden="true" /></Button>
    </div>,
  };
}
