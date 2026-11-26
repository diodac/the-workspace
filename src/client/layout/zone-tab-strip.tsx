import * as Popover from '@radix-ui/react-popover';
import { Check, ChevronDown } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { describeSignals, SignalIndicators, type ViewSignal } from '../ui/signal-indicators';

type Tab = { id: string; title: string; triggerId: string; signals?: readonly ViewSignal[] };

function revealTab(list: HTMLElement, tab: HTMLElement) {
  const visible = list.getBoundingClientRect();
  const bounds = tab.getBoundingClientRect();
  if (bounds.left < visible.left) list.scrollLeft += bounds.left - visible.left;
  else if (bounds.right > visible.right) list.scrollLeft += Math.min(bounds.left - visible.left, bounds.right - visible.right);
}

export function ZoneTabStrip({ tabs, activeId, onSelect, children }: {
  tabs: readonly Tab[];
  activeId: string | undefined;
  onSelect(id: string): void;
  children: ReactNode;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [hiddenCount, setHiddenCount] = useState(0);
  const hasOverflow = hiddenCount > 0;
  const picked = useRef(false);

  useLayoutEffect(() => {
    const container = strip.current!;
    const viewport = list.current!;
    const entries = Array.from(viewport.children);
    function measure() {
      // Compare against the full strip so the button cannot keep itself visible after a resize.
      if (!container.clientWidth || viewport.scrollWidth <= container.clientWidth) {
        setHiddenCount(0);
        return;
      }
      const visible = viewport.getBoundingClientRect();
      const clipped = entries.filter((entry) => {
        const bounds = entry.getBoundingClientRect();
        return bounds.left < visible.left - 1 || bounds.right > visible.right + 1;
      });
      setHiddenCount(Math.max(1, clipped.length));
    }
    const observer = new ResizeObserver(measure);
    [container, viewport, ...entries].forEach((element) => observer.observe(element));
    viewport.addEventListener('scroll', measure, { passive: true });
    measure();
    return () => {
      observer.disconnect();
      viewport.removeEventListener('scroll', measure);
    };
  }, [tabs, hasOverflow]);

  useLayoutEffect(() => {
    const viewport = list.current!;
    const tab = viewport.querySelector<HTMLElement>('[data-active="true"]');
    if (tab) revealTab(viewport, tab);
  }, [activeId, hasOverflow]);

  const label = `${hiddenCount} hidden ${hiddenCount === 1 ? 'tab' : 'tabs'}`;
  return <div ref={strip} className="flex min-w-0 flex-1 items-center gap-1">
    <div ref={list} role="tablist" aria-label="Zone modules" className="zone-tabs">{children}</div>
    {hasOverflow && <Popover.Root>
      <Popover.Trigger aria-label={`${label} — show zone tabs`} title={label} className="zone-tab-overflow">
        +{hiddenCount}<ChevronDown aria-hidden className="size-3" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content aria-label="Zone tabs" align="end" sideOffset={4} collisionPadding={8}
          className="zone-module-picker zone-tab-picker" onOpenAutoFocus={() => { picked.current = false; }}
          onCloseAutoFocus={(event) => { if (picked.current) event.preventDefault(); }}>
          {tabs.map(({ id, title, triggerId, signals }) => <Popover.Close key={id} title={title} aria-label={title}
            aria-description={describeSignals(signals)} aria-current={id === activeId || undefined}
            className="zone-module-option flex w-full items-center gap-2" onClick={() => {
              picked.current = true;
              const trigger = document.getElementById(triggerId);
              trigger?.focus({ preventScroll: true });
              if (trigger?.parentElement) revealTab(list.current!, trigger.parentElement);
              onSelect(id);
            }}>
            <SignalIndicators signals={signals} />
            <span className="truncate">{title}</span>
            {id === activeId && <Check aria-hidden className="ml-auto size-3.5 shrink-0" />}
          </Popover.Close>)}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>}
  </div>;
}
