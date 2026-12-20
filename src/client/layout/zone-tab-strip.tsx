import * as Popover from '@radix-ui/react-popover';
import { Check, CheckCheck, ChevronDown } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type HTMLAttributes, type ReactNode } from 'react';
import { describeSignals, SignalIndicators, type ViewSignal } from '../ui/signal-indicators';

import type { SplitPlacement, ZoneModule } from './zone-tree';

type Tab = { module: ZoneModule<unknown>; id: string; title: string; triggerId: string; signals?: readonly ViewSignal[]; customClose: boolean };

function revealTab(list: HTMLElement, tab: HTMLElement) {
  const visible = list.getBoundingClientRect();
  const bounds = tab.getBoundingClientRect();
  if (bounds.left < visible.left) list.scrollLeft += bounds.left - visible.left;
  else if (bounds.right > visible.right) list.scrollLeft += Math.min(bounds.left - visible.left, bounds.right - visible.right);
}

export function ZoneTabStrip({ tabs, activeId, onSelect, onMarkAllRead, dragSource, dropTarget, renderClose, children }: {
  tabs: readonly Tab[];
  onMarkAllRead?(): void;
  activeId: string | undefined;
  onSelect(id: string): void;
  dragSource(id: string): HTMLAttributes<HTMLButtonElement>;
  dropTarget(id: string): HTMLAttributes<HTMLDivElement> & { 'data-tab-drop'?: SplitPlacement };
  renderClose(tab: Tab): ReactNode;
  children: ReactNode;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const overflow = useRef<HTMLButtonElement>(null);
  const [hiddenCount, setHiddenCount] = useState(0);
  const hasOverflow = hiddenCount > 0;
  const picked = useRef(false);
  const focusedRow = useRef<{ id: string; index: number }>(undefined);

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

  useLayoutEffect(() => {
    const row = focusedRow.current;
    if (!menu.current || !row || tabs.some(({ id }) => id === row.id) || document.activeElement !== document.body) return;
    const choices = menu.current.querySelectorAll<HTMLButtonElement>('[data-zone-tab-choice]');
    choices[Math.min(row.index, choices.length - 1)]?.focus();
  }, [tabs]);

  const label = `${hiddenCount} hidden ${hiddenCount === 1 ? 'tab' : 'tabs'}`;
  return <div ref={strip} className="flex min-w-0 flex-1 items-center gap-1">
    <div ref={list} role="tablist" aria-label="Zone modules" className="zone-tabs">{children}</div>
    {hasOverflow && <Popover.Root>
      <Popover.Trigger ref={overflow} aria-label={`${label} — show zone tabs`} title={label} className="zone-tab-overflow">
        +{hiddenCount}<ChevronDown aria-hidden className="size-3" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content ref={menu} aria-label="Zone tabs" align="end" sideOffset={4} collisionPadding={8}
          className="zone-module-picker zone-tab-picker" onOpenAutoFocus={() => {
            picked.current = false;
            focusedRow.current = undefined;
          }} onCloseAutoFocus={(event) => {
            if (picked.current) event.preventDefault();
            else if (!overflow.current && document.activeElement === document.body) {
              list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
            }
          }}>
          <div className="min-h-0 overflow-y-auto">
          {tabs.map((tab, index) => {
            const { id, title, triggerId, signals } = tab;
            return <div key={id} className="zone-tab-row" {...dropTarget(id)} onFocus={() => { focusedRow.current = { id, index }; }}>
              <Popover.Close {...dragSource(id)} title={title} aria-label={title} data-zone-tab-choice data-tab-color={tab.module.color}
                aria-description={describeSignals(signals)} aria-current={id === activeId || undefined}
                className="zone-module-option flex min-w-0 flex-1 items-center gap-2" onClick={() => {
                  picked.current = true;
                  const trigger = document.getElementById(triggerId);
                  trigger?.focus({ preventScroll: true });
                  if (trigger?.parentElement) revealTab(list.current!, trigger.parentElement);
                  onSelect(id);
                }}>
                <SignalIndicators signals={signals} />
                <span className="truncate">{title}</span>
                {id === activeId && <Check aria-hidden className="ml-auto size-3.5 shrink-0" />}
              </Popover.Close>
              {renderClose(tab)}
            </div>;
          })}
          </div>
          {onMarkAllRead && <div className="mt-1 shrink-0 border-t border-border pt-1">
            <Popover.Close className="zone-module-option flex w-full items-center gap-2" onClick={onMarkAllRead}>
              <CheckCheck aria-hidden className="size-3.5" />Mark all as read
            </Popover.Close>
          </div>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>}
  </div>;
}
