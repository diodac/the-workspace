import { useRef, useState } from 'react';
import type { DragEvent, ReactNode } from 'react';
import type { ScreenTabColor } from '../../shared/screen-tabs';
import { Button } from '../ui/shadcn/button';
import { Popover, PopoverAnchor } from '../ui/shadcn/popover';
import { ScreenTabColorPicker } from './screen-tab-color-picker';
import { Tabs, TabsList, TabsTrigger } from '../ui/shadcn/tabs';
import { SignalIndicators, type ViewSignal } from '../ui/signal-indicators';

export type ScreenTab = {
  key: string;
  title: string;
  tooltip?: string;
  icon?: ReactNode;
  pinned?: boolean;
  signals?: readonly ViewSignal[];
  color?: ScreenTabColor;
  onContextMenu?(x: number, y: number): Promise<'set-color' | undefined>;
};

export function ScreenTabs({ tabs, selected, select, close, move, setColor, actions, toolbar, afterHeader, sidebar, children }: {
  tabs: readonly ScreenTab[];
  selected: string;
  select(key: string): void;
  close(key: string): void;
  move(key: string, target: string, after: boolean): void;
  setColor(key: string, color?: ScreenTabColor): void;
  actions?: ReactNode;
  toolbar?: ReactNode;
  afterHeader?: ReactNode;
  sidebar?: ReactNode;
  children: ReactNode;
}) {
  const [dragged, setDragged] = useState<string>();
  const [drop, setDrop] = useState<{ key: string; after: boolean }>();
  const tabList = useRef<HTMLDivElement>(null);
  const pinnedTab = useRef<HTMLButtonElement>(null);
  const [colorPicker, setColorPicker] = useState<string>();
  const latestMenu = useRef(0);

  function triggerFor(key: string) {
    return tabList.current?.querySelector<HTMLButtonElement>(`[data-screen-key="${CSS.escape(key)}"]`);
  }

  async function showMenu(key: string, action: NonNullable<ScreenTab['onContextMenu']>, x: number, y: number) {
    const request = ++latestMenu.current;
    setColorPicker(undefined);
    if (await action(x, y) === 'set-color' && request === latestMenu.current && triggerFor(key)) setColorPicker(key);
  }

  function closeTab(key: string) {
    setColorPicker(current => current === key ? undefined : current);
    if (selected === key) pinnedTab.current?.focus();
    else tabList.current?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')?.focus();
    close(key);
  }

  function dropAfter(event: DragEvent<HTMLElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    return event.clientX >= bounds.left + bounds.width / 2;
  }

  function clearDrag() { setDragged(undefined); setDrop(undefined); }

  const tabBar = (
    <div className="screen-tabbar col-start-2 row-start-1">
      <TabsList unstyled ref={tabList} aria-label="Workspace screens" className="screen-tabs">
        {tabs.map(({ key, title, tooltip, icon, pinned, signals, color, onContextMenu }, index) => {
          const tab = <div role="presentation" className={pinned ? 'shrink-0' : 'closable-screen-tab'} data-drop={drop?.key === key ? (drop.after ? 'after' : 'before') : undefined}
            onContextMenu={onContextMenu && ((event) => { event.preventDefault(); void showMenu(key, onContextMenu, event.clientX, event.clientY); })}
            onDragOver={(event) => {
              if (pinned || !dragged || dragged === key) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = 'move';
              setDrop({ key, after: dropAfter(event) });
            }} onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDrop((current) => current?.key === key ? undefined : current);
            }} onDrop={(event) => {
              if (pinned || !dragged) return;
              event.preventDefault();
              move(dragged, key, dropAfter(event));
              clearDrag();
            }}>
            <TabsTrigger unstyled ref={pinned ? pinnedTab : undefined} value={key} title={tooltip ?? title} draggable={!pinned}
              data-screen-key={key} data-tab-color={color}
              className={`screen-tab flex w-full items-center gap-2${pinned ? '' : ' pr-8'}`}
              aria-haspopup={onContextMenu ? 'menu' : undefined} onDragStart={(event) => {
                if (pinned) return;
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('application/x-workspace-tab', key);
                setDragged(key);
              }} onDragEnd={clearDrag} onKeyDown={(event) => {
                if (event.key === 'Delete') {
                  event.preventDefault();
                  if (!pinned) closeTab(key);
                } else if (onContextMenu && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
                  event.preventDefault();
                  const bounds = event.currentTarget.getBoundingClientRect();
                  void showMenu(key, onContextMenu, bounds.left, bounds.bottom);
                } else if (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
                  event.preventDefault();
                  const after = event.key === 'ArrowRight';
                  const neighbor = tabs[index + (after ? 1 : -1)];
                  if (!pinned && neighbor && !neighbor.pinned) move(key, neighbor.key, after);
                }
              }}>
              {icon}
              <span className={icon ? 'sr-only' : 'order-last min-w-0 truncate'}>{title}</span>
              <SignalIndicators signals={signals} />
            </TabsTrigger>
            {!pinned && <Button type="button" variant="compact-ghost" size="icon-xs" aria-label={`Close tab: ${title}`} onClick={() => closeTab(key)}
              className="close-screen-tab grid size-5 rounded-sm border-0 text-base leading-none font-normal hover:text-accent-foreground focus-visible:ring-0 focus-visible:outline-2 focus-visible:outline-solid active:not-aria-[haspopup]:-translate-y-1/2">
              <span aria-hidden="true">×</span>
            </Button>}
          </div>;
          return <Popover key={key} open={colorPicker === key} onOpenChange={open => {
            if (!open) setColorPicker(current => current === key ? undefined : current);
          }}>
            <PopoverAnchor asChild>{tab}</PopoverAnchor>
            <ScreenTabColorPicker title={title} color={color} focusTab={() => triggerFor(key)?.focus()}
              pick={value => { setColor(key, value); setColorPicker(undefined); }} />
          </Popover>;
        })}
      </TabsList>
      {actions}
    </div>
  );

  return <Tabs unstyled value={selected} onValueChange={select} activationMode="manual" className="flex min-h-0 flex-1 flex-col">
    <header className={`window-titlebar ${navigator.userAgent.includes('Macintosh') ? 'window-titlebar-mac' : ''}`}>
      {toolbar}
    </header>
    <div className="screen-layout">
      {tabBar}
      <div className="col-start-2 row-start-2">{afterHeader}</div>
      {sidebar}
      <div className="col-start-2 row-start-3 flex min-h-0 min-w-0 flex-col">{children}</div>
    </div>
  </Tabs>;
}
