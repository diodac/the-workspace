import * as Tabs from '@radix-ui/react-tabs';
import { useRef, useState } from 'react';
import type { DragEvent, ReactNode } from 'react';

export type ScreenTab = { key: string; title: string; tooltip?: string; indicator?: ReactNode; onContextMenu?(x: number, y: number): void };

export function ScreenTabs({ home, tabs, selected, select, close, move, actions, children }: {
  home: { key: string; label: string; tooltip: string; icon: ReactNode };
  tabs: readonly ScreenTab[];
  selected: string;
  select(key: string): void;
  close(key: string): void;
  move(key: string, target: string, after: boolean): void;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const [dragged, setDragged] = useState<string>();
  const [drop, setDrop] = useState<{ key: string; after: boolean }>();
  const tabList = useRef<HTMLDivElement>(null);
  const homeTab = useRef<HTMLButtonElement>(null);

  function closeTab(key: string) {
    if (selected === key) homeTab.current?.focus();
    else tabList.current?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')?.focus();
    close(key);
  }

  function dropAfter(event: DragEvent<HTMLElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    return event.clientX >= bounds.left + bounds.width / 2;
  }

  function clearDrag() { setDragged(undefined); setDrop(undefined); }

  return <Tabs.Root value={selected} onValueChange={select} activationMode="manual" className="flex min-h-0 flex-1 flex-col">
    <header className={`window-titlebar ${navigator.userAgent.includes('Macintosh') ? 'window-titlebar-mac' : ''}`}>
      <Tabs.List ref={tabList} aria-label="Workspace screens" className="screen-tabs">
        <Tabs.Trigger ref={homeTab} value={home.key} title={home.tooltip} className="screen-tab inline-flex items-center justify-center px-3">
          {home.icon}<span className="sr-only">{home.label}</span>
        </Tabs.Trigger>
        {tabs.map(({ key, title, tooltip, indicator, onContextMenu }, index) => (
          <div key={key} role="presentation" className="closable-screen-tab" data-drop={drop?.key === key ? (drop.after ? 'after' : 'before') : undefined}
            onContextMenu={onContextMenu && ((event) => { event.preventDefault(); onContextMenu(event.clientX, event.clientY); })}
            onDragOver={(event) => {
              if (!dragged || dragged === key) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = 'move';
              setDrop({ key, after: dropAfter(event) });
            }} onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDrop((current) => current?.key === key ? undefined : current);
            }} onDrop={(event) => {
              if (!dragged) return;
              event.preventDefault();
              move(dragged, key, dropAfter(event));
              clearDrag();
            }}>
            <Tabs.Trigger value={key} title={tooltip ?? title} draggable className="screen-tab flex w-full items-center gap-2 pr-8"
              aria-haspopup={onContextMenu ? 'menu' : undefined} onDragStart={(event) => {
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('application/x-workspace-tab', key);
                setDragged(key);
              }} onDragEnd={clearDrag} onKeyDown={(event) => {
                if (event.key === 'Delete') {
                  event.preventDefault();
                  closeTab(key);
                } else if (onContextMenu && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
                  event.preventDefault();
                  const bounds = event.currentTarget.getBoundingClientRect();
                  onContextMenu(bounds.left, bounds.bottom);
                } else if (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
                  event.preventDefault();
                  const after = event.key === 'ArrowRight';
                  const neighbor = tabs[index + (after ? 1 : -1)];
                  if (neighbor) move(key, neighbor.key, after);
                }
              }}>
              <span className="order-last min-w-0 truncate">{title}</span>
              {indicator}
            </Tabs.Trigger>
            <button type="button" className="close-screen-tab" aria-label={`Close tab: ${title}`} onClick={() => closeTab(key)}>
              <span aria-hidden="true">×</span>
            </button>
          </div>
        ))}
        {actions}
      </Tabs.List>
    </header>
    {children}
  </Tabs.Root>;
}
