import { Inbox } from 'lucide-react';
import { useCallback, useId, useLayoutEffect, useRef, useState, type CSSProperties, type Ref } from 'react';
import type { InboxSnapshot } from '../../shared/inbox';
import { TitlebarShortcut } from '../ui/titlebar-shortcut';
import { InboxView } from './inbox';

function InboxWithDocuments() {
  return <svg data-inbox-documents width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M5.5 5 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-2-4" />
    <path d="M10.5 2.5h6a1.5 1.5 0 0 1 1.5 1.5v6M7.5 12V6a1 1 0 0 1 1-1h5l2 2v5" />
    <path d="M22 12h-6l-2 3h-4l-2-3H2" />
  </svg>;
}

const acknowledgeAfterMs = 3_000;

function isInboxVisible(panel: HTMLElement | null) {
  // Includes the CSS-only reveal while a control has keyboard focus or a popover is open.
  return !document.hidden && !!panel?.getClientRects().length;
}

function useInboxBadge(root: string | undefined, snapshot: InboxSnapshot | undefined) {
  const panelRef = useRef<HTMLElement>(null);
  const observed = useRef<Map<string, string>>(undefined);
  const pending = useRef(new Set<string>());
  const [count, setCount] = useState(0);
  const acknowledge = useCallback(() => {
    pending.current.clear();
    setCount(0);
  }, []);

  useLayoutEffect(() => {
    if (!snapshot) return;
    const hidden = !isInboxVisible(panelRef.current);
    const previous = observed.current;
    const seen = previous ?? new Map<string, string>();
    const next = new Set<string>();
    // The first snapshot is the baseline. Status, urgency and ordering changes are not new cases.
    for (const { id, version, disposition } of snapshot.items) {
      const known = seen.get(id) === version;
      seen.set(id, version);
      if (disposition.kind === 'active' && (known ? pending.current.has(id) : previous && hidden)) next.add(id);
    }
    observed.current = seen;
    pending.current = next;
    setCount(next.size);
  }, [snapshot]);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    let visible = false;
    let timer: number | undefined;
    const update = () => {
      const next = isInboxVisible(panel);
      if (next === visible) return;
      visible = next;
      window.clearTimeout(timer);
      if (visible) timer = window.setTimeout(() => {
        if (isInboxVisible(panel)) acknowledge();
      }, acknowledgeAfterMs);
    };
    const observer = new ResizeObserver(update);
    observer.observe(panel);
    document.addEventListener('visibilitychange', update);
    update();
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', update);
      window.clearTimeout(timer);
    };
  }, [root, acknowledge]);

  return { count, panelRef, acknowledge };
}

export function useInboxSidebar(root: string | undefined, snapshot?: InboxSnapshot) {
  const { count, panelRef, acknowledge } = useInboxBadge(root, snapshot);
  const id = useId();
  const key = `workspace-inbox-sidebar-pinned:v1:${root}`;
  const [pinned, setPinned] = useState(() => {
    try { return !!root && localStorage.getItem(key) === 'true'; } catch { return false; }
  });
  if (!root) return {};

  function togglePinned() {
    setPinned(!pinned);
    try { localStorage.setItem(key, String(!pinned)); } catch { /* Keep the current window preference. */ }
  }
  const countLabel = count === 1 ? '1 new case' : `${count} new cases`;
  const shortcut = <TitlebarShortcut count={count} className="inbox-sidebar-toggle" data-inbox-shortcut aria-label="Pin Inbox" aria-pressed={pinned}
    aria-controls={id} aria-description={count ? countLabel : undefined} title={`${pinned ? 'Unpin' : 'Pin'} Inbox${count ? ` · ${countLabel}` : ''}`} onClick={togglePinned}>
    {count > 0 ? <InboxWithDocuments /> : <Inbox size={16} strokeWidth={1.8} aria-hidden="true" />}
  </TitlebarShortcut>;
  return { shortcut, panel: <InboxSidebar id={id} root={root} pinned={pinned} panelRef={panelRef} acknowledge={acknowledge} /> };
}

function InboxSidebar({ id, root, pinned, panelRef, acknowledge }: {
  id: string; root: string; pinned: boolean; panelRef: Ref<HTMLElement>; acknowledge(): void;
}) {
  const slot = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; width: number; next?: number } | undefined>(undefined);
  const widthKey = `workspace-inbox-sidebar-width:v1:${root}`;
  const [preferred, setPreferred] = useState(() => {
    try {
      const stored = Number(localStorage.getItem(widthKey));
      if (Number.isFinite(stored) && stored > 0) return stored;
    } catch { /* Use the default width when storage is unavailable. */ }
  });
  const [available, setAvailable] = useState(0);
  const [peek, setPeek] = useState(false);
  const [resizing, setResizing] = useState(false);

  useLayoutEffect(() => {
    const container = slot.current?.parentElement;
    if (!container) return;
    const measure = () => setAvailable(container.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => { if (pinned) setPeek(false); }, [pinned]);

  const min = Math.min(260, Math.floor(available * 0.45));
  const max = Math.min(720, Math.floor(available * 0.65));
  const clamp = (value: number) => Math.min(max, Math.max(min, Math.round(value)));
  const width = clamp(preferred ?? Math.min(400, available * (pinned ? 0.45 : 0.65)));
  function save(value: number) {
    try { localStorage.setItem(widthKey, String(value)); } catch { /* Keep the current window preference. */ }
  }

  return <div ref={slot} className="inbox-sidebar-slot" data-mode={pinned ? 'pinned' : 'overlay'}
    data-peek={peek || undefined} data-resizing={resizing || undefined}
    style={{ '--inbox-sidebar-width': available ? `${width}px` : undefined } as CSSProperties}
    onPointerEnter={event => {
      if (!pinned && event.pointerType !== 'touch' && !event.buttons) setPeek(true);
    }} onPointerLeave={() => setPeek(false)}>
    <aside ref={panelRef} id={id} aria-label="Workspace Inbox" className="inbox-sidebar" data-native-surface-overlay={!pinned || undefined}
      onClickCapture={acknowledge}>
      <InboxView key={root} />
    </aside>
    <div role="separator" aria-label="Resize Inbox" aria-orientation="vertical" aria-controls={id} tabIndex={0}
      aria-valuemin={min} aria-valuemax={max} aria-valuenow={width} aria-valuetext={`${width} pixels`}
      className="inbox-sidebar-divider resize-divider resize-divider-columns"
      onPointerDown={event => {
        if (event.button !== 0 || !event.isPrimary) return;
        drag.current = { x: event.clientX, width };
        event.currentTarget.setPointerCapture(event.pointerId);
        setResizing(true);
        event.preventDefault();
      }} onPointerMove={event => {
        const start = drag.current;
        if (!start || !event.currentTarget.hasPointerCapture(event.pointerId) || event.clientX === start.x && start.next === undefined) return;
        const next = clamp(start.width + event.clientX - start.x);
        start.next = next;
        setPreferred(next);
      }} onLostPointerCapture={() => {
        const next = drag.current?.next;
        drag.current = undefined;
        setResizing(false);
        if (next !== undefined) save(next);
      }} onKeyDown={event => {
        const next = event.key === 'ArrowLeft' ? width - 16 : event.key === 'ArrowRight' ? width + 16
          : event.key === 'Home' ? min : event.key === 'End' ? max : undefined;
        if (next === undefined) return;
        event.preventDefault();
        setPreferred(clamp(next));
        save(clamp(next));
      }} />
  </div>;
}
