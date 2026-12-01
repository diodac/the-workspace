import { Button } from '@/ui/shadcn/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/shadcn/popover';
import { History } from 'lucide-react';
import { useLayoutEffect, useState } from 'react';
import type { BrowserVisit } from '../../shared/browser';
import { formatLocalDateTime } from '../../shared/local-date-time';

type HistorySnapshot = { entries?: BrowserVisit[]; error?: string };

export function browserHistoryAvailable() {
  const api = window.workspace;
  return typeof api.browserHistory === 'function' && typeof api.onBrowserHistoryChanged === 'function'
    && typeof api.clearBrowserHistory === 'function';
}

export function useBrowserHistory(root: string, enabled: boolean): HistorySnapshot {
  const [snapshot, setSnapshot] = useState<HistorySnapshot>({});
  useLayoutEffect(() => {
    if (!enabled) return;
    let request = 0;
    function refresh() {
      const current = ++request;
      setSnapshot({});
      void window.workspace.browserHistory?.(root).then(entries => {
        if (current === request) setSnapshot({ entries });
      }, () => {
        if (current === request) setSnapshot({ error: 'Could not load Browser history.' });
      });
    }
    const unsubscribe = window.workspace.onBrowserHistoryChanged?.(changedRoot => { if (root === changedRoot) refresh(); });
    refresh();
    return () => { ++request; unsubscribe?.(); };
  }, [root, enabled]);
  return enabled ? snapshot : {};
}

export function browserSuggestions(entries: readonly BrowserVisit[] | undefined, address: string) {
  const text = address.trim().toLowerCase().replace(/\/$/, '');
  return entries?.filter(({ origin }) => origin.includes(text)).slice(0, 8) ?? [];
}

export function BrowserHistoryPicker({ root, open, onOpenChange, snapshot, onNavigate, buttonClass }: {
  root: string; open: boolean; onOpenChange(open: boolean): void; snapshot: HistorySnapshot;
  onNavigate(origin: string): void; buttonClass: string;
}) {
  const [clearStatus, setClearStatus] = useState<'idle' | 'clearing' | 'cleared' | 'error'>('idle');
  const clearing = clearStatus === 'clearing';
  const status = clearing ? 'Clearing history…' : clearStatus === 'cleared' ? 'History cleared.'
    : snapshot.error || snapshot.entries?.length ? '' : snapshot.entries ? 'No history yet.' : 'Loading history…';
  async function clear() {
    if (!window.workspace.clearBrowserHistory) return;
    setClearStatus('clearing');
    try {
      await window.workspace.clearBrowserHistory(root);
      setClearStatus('cleared');
    } catch { setClearStatus('error'); }
  }

  return <Popover open={open} onOpenChange={next => { if (next && !clearing) setClearStatus('idle'); onOpenChange(next); }}>
    <PopoverTrigger asChild>
      <Button type="button" variant="compact-outline" size="status" className={buttonClass} aria-label="Browser history" title="Browser history">
        <History aria-hidden="true" />
      </Button>
    </PopoverTrigger>
    <PopoverContent aria-label="Browser history" align="end" collisionPadding={8}
      className="max-h-[var(--radix-popover-content-available-height)] w-80 max-w-[var(--radix-popover-content-available-width)] overflow-auto">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-medium">Browser history</h2>
        <Button type="button" variant="compact-outline" size="status" disabled={clearing}
          onClick={() => void clear()}>Clear history</Button>
      </div>
      <p className="text-xs text-muted-foreground">Recent sites in this workspace. Only site origins are saved.</p>
      {(clearStatus === 'error' || snapshot.error) && <p role="alert" className="text-xs text-destructive">{clearStatus === 'error' ? 'Could not clear Browser history.' : snapshot.error}</p>}
      <p role="status" className={status ? 'text-xs text-muted-foreground' : 'sr-only'}>{status}</p>
      {!!snapshot.entries?.length && <ul className="space-y-0.5">
        {snapshot.entries.map(({ origin, visitedAt }) => <li key={origin}>
          <button type="button" disabled={clearing}
            className="w-full rounded px-2 py-1 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-hidden disabled:opacity-50"
            onClick={() => { onOpenChange(false); onNavigate(origin); }}>
            <span className="block break-all">{origin}</span>
            <time className="block text-xs text-muted-foreground" dateTime={new Date(visitedAt).toISOString()}>{formatLocalDateTime(visitedAt)}</time>
          </button>
        </li>)}
      </ul>}
    </PopoverContent>
  </Popover>;
}
