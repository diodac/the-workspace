import { Button } from '@/ui/shadcn/button';
import type { ScreenTabColor } from '../../shared/screen-tabs';
import { ScreenTabColorPicker } from './screen-tab-color-picker';
import { Popover, PopoverAnchor, PopoverClose, PopoverContent, PopoverTrigger } from '@/ui/shadcn/popover';
import { Columns2, Maximize, Minimize, Plus, Rows2, X } from 'lucide-react';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, DragEvent, MouseEventHandler, PointerEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { TabMenuAction } from '../../shared/desktop-api';
import type { PiHistoryRef } from '../../shared/pi-history';
import { SignalIndicators, type ViewSignal } from '../ui/signal-indicators';
import { TabNameDialog } from '../ui/tab-name-dialog';
import { ModuleReference, ModuleReferenceContext, useModuleReferences } from './module-reference';
import { ZoneTabStrip } from './zone-tab-strip';
import type { ModuleState, SplitDirection, SplitPlacement, ZoneModule, ZoneTree } from './zone-tree';

type ModuleChoice<Module> = { value: Module; label: string };
export type ModuleCloseAction = { title: string; disabled: boolean; run: MouseEventHandler<HTMLButtonElement> };
export type RenderModuleClose = (moduleId: string, title: string) => ReactNode;
type SetCloseAction = (id: string, action?: ModuleCloseAction) => void;

interface ZoneLayoutProps<Module> {
  tree: ZoneTree<Module>;
  maximizedZone: string | undefined;
  onToggleMaximize(id: string): void;
  onSplit(id: string, direction: SplitDirection, placement: SplitPlacement): void;
  onResize(id: string, ratio: number): void;
  onCloseZone(id: string): void;
  onCloseModule(zoneId: string, moduleId: string): void;
  onActivateModule(zoneId: string, moduleId: string): void;
  onEnterModule?(module: ZoneModule<Module>): void;
  onMoveModule(sourceId: string, moduleId: string, destinationId: string): void;
  onReorderModule(zoneId: string, moduleId: string, targetId: string, placement: SplitPlacement): void;
  moduleChoices: readonly ModuleChoice<Module>[];
  renderModuleExtras?(close: () => void): ReactNode;
  onAddModule(zoneId: string, module: Module): void;
  moduleTitle(module: Module, moduleId: string, state?: ModuleState): string;
  renderTabIcon?(module: ZoneModule<Module>): ReactNode;
  showTabMenu(x: number, y: number, canDetach: boolean, attachment: string | undefined, module: ZoneModule<Module>, zoneId: string): Promise<TabMenuAction | null>;
  onOpenPiHistory?(moduleId: string, ref: PiHistoryRef): void;
  onColorModule(moduleId: string, color?: ScreenTabColor): void;
  onRenameModule(moduleId: string, title?: string): void;
  moduleSignals?(module: ZoneModule<Module>): readonly ViewSignal[];
  markAllReadFor?(modules: readonly ZoneModule<Module>[]): (() => void) | undefined;
  moduleReference?(module: Module): string | undefined;
  renderTabActions?(module: ZoneModule<Module>, zoneId: string, renderCustomClose: RenderModuleClose): ReactNode;
  moduleHandlesClose?(module: Module): boolean;
  renderModule(module: Module, view: { moduleId: string; tabTitle?: string; zoneId: string; selected: boolean; state?: ModuleState; restartRevision?: number; actionsHost: HTMLElement;
    setCloseAction(action?: ModuleCloseAction): void; onAttachmentChange(attachment?: string): void }): ReactNode;
  renderEmpty(id: string): ReactNode;
}

type Length = { fraction: number; px: number };
type Span = { start: Length; size: Length };
type Bounds = { x: Span; y: Span };
type Placement<Module> =
  | { node: Extract<ZoneTree<Module>, { kind: 'zone' }>; bounds: Bounds; kind: 'zone' }
  | { node: Extract<ZoneTree<Module>, { kind: 'split' }>; bounds: Bounds; available: Length; kind: 'split' };

const dividerSize = 8;
const full: Span = { start: { fraction: 0, px: 0 }, size: { fraction: 1, px: 0 } };
const add = (a: Length, b: Length): Length => ({ fraction: a.fraction + b.fraction, px: a.px + b.px });
const scale = (length: Length, ratio: number): Length => ({ fraction: length.fraction * ratio, px: length.px * ratio });
const cssLength = ({ fraction, px }: Length) => `calc(${fraction * 100}% ${px < 0 ? '-' : '+'} ${Math.abs(px)}px)`;

function position({ x, y }: Bounds): CSSProperties {
  return { left: cssLength(x.start), top: cssLength(y.start), width: cssLength(x.size), height: cssLength(y.size) };
}

function* place<Module>(node: ZoneTree<Module>, bounds: Bounds): Generator<Placement<Module>> {
  if (node.kind === 'zone') {
    yield { kind: 'zone', node, bounds };
    return;
  }
  const axis = node.direction === 'side-by-side' ? 'x' : 'y';
  const { start, size } = bounds[axis];
  const available = { ...size, px: size.px - dividerSize };
  const first = scale(available, node.ratio);
  const divider = { fraction: 0, px: dividerSize };
  const dividerStart = add(start, first);
  yield* place(node.first, { ...bounds, [axis]: { start, size: first } });
  yield { kind: 'split', node, bounds: { ...bounds, [axis]: { start: dividerStart, size: divider } }, available };
  yield* place(node.second, { ...bounds, [axis]: { start: add(dividerStart, divider), size: scale(available, 1 - node.ratio) } });
}

function ModuleMount<Module>({ entry, zoneId, selected, panelId, zoneSlotId, restartRevision, setCloseAction, onAttachmentChange, render }: {
  entry: ZoneModule<Module>;
  zoneId: string;
  selected: boolean;
  panelId: string;
  zoneSlotId: string;
  restartRevision?: number;
  setCloseAction: SetCloseAction;
  onAttachmentChange(attachment?: string): void;
  render: ZoneLayoutProps<Module>['renderModule'];
}) {
  const [panelHost] = useState(() => Object.assign(document.createElement('div'), { className: 'contents' }));
  const [actionsHost] = useState(() => Object.assign(document.createElement('span'), { className: 'zone-tab-actions' }));
  const setModuleCloseAction = useCallback((action?: ModuleCloseAction) => setCloseAction(entry.id, action), [entry.id, setCloseAction]);

  useLayoutEffect(() => {
    const slot = document.getElementById(zoneSlotId)!;
    if (panelHost.parentElement !== slot) {
      // Keep both zone slots connected through the commit. Removing the old panel or
      // reparenting with appendChild would discard even an unchanged iframe's document.
      if (panelHost.isConnected) slot.moveBefore(panelHost, null);
      else slot.appendChild(panelHost);
    }
    const actionsSlot = document.getElementById(`${panelId}-actions`)!;
    if (actionsHost.parentElement !== actionsSlot) actionsSlot.appendChild(actionsHost);
  });
  useEffect(() => () => {
    // React has removed the portal child on unmount, but not on Strict Mode effect replay.
    if (!panelHost.hasChildNodes()) panelHost.remove();
  }, [panelHost]);

  return createPortal(<div role="tabpanel" id={panelId} aria-labelledby={`${panelId}-tab`} hidden={!selected}
    data-workspace-module-id={entry.id} className="min-h-0 flex-1">
    <div className="zone-module-body">
      {render(entry.value, { moduleId: entry.id, tabTitle: entry.title, zoneId, selected, state: entry.state, restartRevision, actionsHost, setCloseAction: setModuleCloseAction, onAttachmentChange })}
    </div>
  </div>, panelHost);
}

export function ZoneIconButton({ label, title = label, children, onClick, onContextMenu, disabled }: {
  label: string;
  title?: string;
  children: ReactNode;
  onClick: MouseEventHandler<HTMLButtonElement>;
  onContextMenu?: MouseEventHandler<HTMLButtonElement>;
  disabled?: boolean;
}) {
  return <Button type="button" variant="compact-ghost" size="icon-xs" aria-label={label} title={title}
    className="rounded-sm border-0 focus-visible:ring-0 focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring active:not-aria-[haspopup]:translate-y-0 [&_svg:not([class*='size-'])]:size-3.5"
    onClick={onClick} onContextMenu={onContextMenu} disabled={disabled}>{children}</Button>;
}

const splitActions = [
  { direction: 'side-by-side', label: 'Split side by side', reverseSide: 'on the left', Icon: Columns2 },
  { direction: 'top-and-bottom', label: 'Split top and bottom', reverseSide: 'above', Icon: Rows2 },
] as const;

function AddModuleMenu<Module>({ choices, onAdd, extras }: { choices: readonly ModuleChoice<Module>[]; onAdd(module: Module): void; extras?(close: () => void): ReactNode }) {
  const [open, setOpen] = useState(false);
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger aria-label="Add module" title="Add module" className="zone-icon-button">
      <Plus aria-hidden />
    </PopoverTrigger>
    <PopoverContent unstyled aria-label="Add module" align="end" sideOffset={4} collisionPadding={8} className="zone-module-picker max-h-[var(--radix-popover-content-available-height)] overflow-y-auto">
      {choices.map(({ value, label }) => (
        <PopoverClose key={label} className="zone-module-option" onClick={() => onAdd(value)}>{label}</PopoverClose>
      ))}
      {open && extras?.(() => setOpen(false))}
    </PopoverContent>
  </Popover>;
}

function ZoneDivider({ direction, ratio, bounds, available, onResize }: {
  direction: SplitDirection;
  ratio: number;
  bounds: Bounds;
  available: Length;
  onResize(ratio: number): void;
}) {
  const drag = useRef<{ origin: number; ratio: number; size: number } | undefined>(undefined);
  const columns = direction === 'side-by-side';
  const axis = (event: PointerEvent) => columns ? event.clientX : event.clientY;
  return <div role="separator" aria-label="Resize zones" aria-orientation={columns ? 'vertical' : 'horizontal'}
    aria-valuemin={15} aria-valuemax={85} aria-valuenow={Math.round(ratio * 100)} tabIndex={0}
    className={`absolute resize-divider ${columns ? 'resize-divider-columns' : 'resize-divider-rows'}`}
    style={position(bounds)}
    onPointerDown={(event) => {
      if (event.button !== 0 || !event.isPrimary) return;
      const container = event.currentTarget.parentElement!.getBoundingClientRect();
      const size = (columns ? container.width : container.height) * available.fraction + available.px;
      drag.current = { origin: axis(event), ratio, size };
      event.currentTarget.setPointerCapture(event.pointerId);
      event.preventDefault();
    }}
    onPointerMove={(event) => {
      const start = drag.current;
      if (start && start.size > 0 && event.currentTarget.hasPointerCapture(event.pointerId)) {
        onResize(start.ratio + (axis(event) - start.origin) / start.size);
      }
    }}
    onLostPointerCapture={() => { drag.current = undefined; }}
    onDoubleClick={() => onResize(0.5)}
    onKeyDown={(event) => {
      const [less, more] = columns ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
      const next = event.key === less ? ratio - 0.05 : event.key === more ? ratio + 0.05
        : event.key === 'Home' ? 0.15 : event.key === 'End' ? 0.85 : undefined;
      if (next === undefined) return;
      event.preventDefault();
      onResize(next);
    }}
  />;
}

const moduleDragType = 'application/x-workspace-zone-module';
type TabDrop = { moduleId: string; axis: 'x' | 'y'; placement: SplitPlacement };
const dropZone = (target: EventTarget | null) => target instanceof Element
  ? target.closest<HTMLElement>('[data-zone-id]')?.dataset.zoneId : undefined;

export function ZoneLayout<Module>({ tree, maximizedZone, onToggleMaximize, onSplit, onResize, onCloseZone, onCloseModule,
  onActivateModule, onEnterModule, onMoveModule, onReorderModule, moduleChoices, renderModuleExtras, onAddModule, moduleTitle, showTabMenu, onOpenPiHistory, onRenameModule, onColorModule,
  renderTabIcon, moduleSignals, markAllReadFor, moduleReference, renderTabActions, moduleHandlesClose, renderModule, renderEmpty }: ZoneLayoutProps<Module>) {
  const prefix = useId();
  const { setHint, moduleId: referencedModule } = useModuleReferences();
  const panelId = (moduleId: string) => `${prefix}-module-${moduleId}`;
  const zoneSlotId = (zoneId: string) => `${prefix}-zone-${zoneId}`;
  const drag = useRef<{ zoneId: string; moduleId: string }>(undefined);
  const attachments = useRef(new Map<string, string>());
  const [restarts, setRestarts] = useState<Record<string, number>>({});
  const [target, setTarget] = useState<string>();
  const [tabDrop, setTabDrop] = useState<TabDrop>();
  const [colorEditor, setColorEditor] = useState<string>();
  const [nameEditor, setNameEditor] = useState<{ id: string; title: string; customized: boolean }>();
  const [closeActions, setCloseActions] = useState(() => new Map<string, ModuleCloseAction>());
  const renderCustomClose: RenderModuleClose = (id, title) => {
    const action = closeActions.get(id);
    return <ZoneIconButton label={`Close ${title}`} title={action?.title ?? 'Connecting…'}
      disabled={!action || action.disabled} onClick={(event) => action?.run(event)}><X /></ZoneIconButton>;
  };
  const setCloseAction: SetCloseAction = useCallback((id, action) => {
    setCloseActions((current) => {
      if (current.get(id) === action) return current;
      const next = new Map(current);
      if (action) next.set(id, action);
      else next.delete(id);
      return next;
    });
  }, []);

  async function openTabMenu(zoneId: string, module: ZoneModule<Module>, title: string, x: number, y: number) {
    const canDetach = moduleHandlesClose?.(module.value) ?? false;
    try {
      const attachment = attachments.current.get(module.id);
      const action = await showTabMenu(x, y, canDetach, attachment, module, zoneId);
      if (action === 'rename') setNameEditor({ id: module.id, title, customized: module.title !== undefined });
      else if (action === 'set-color') setColorEditor(module.id);
      else if (action === 'detach' && canDetach) onCloseModule(zoneId, module.id);
      else if (action === 'restart-pi' && attachment) {
        const current = attachments.current.get(module.id);
        if (!current || current === attachment) setRestarts(previous => ({ ...previous, [module.id]: (previous[module.id] ?? 0) + 1 }));
      }
      else if (typeof action === 'object' && action?.kind === 'open-pi-history' && action.ref.attachment === attachments.current.get(module.id)) {
        onOpenPiHistory?.(module.id, action.ref);
      }
    } catch { /* A workspace change may invalidate the menu. */ }
  }

  function saveName(title?: string) {
    if (nameEditor) onRenameModule(nameEditor.id, title);
    setNameEditor(undefined);
  }

  function dragSource(zoneId: string, moduleId: string) {
    return {
      draggable: true,
      onDragStart(event: DragEvent<HTMLButtonElement>) {
        drag.current = { zoneId, moduleId };
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData(moduleDragType, moduleId);
      },
      onDragEnd: endDrag,
    };
  }

  function endDrag() {
    drag.current = undefined;
    setTarget(undefined);
    setTabDrop(undefined);
  }

  function dropTarget(zoneId: string, moduleId: string, axis: TabDrop['axis']) {
    const matches = (current?: TabDrop) => current?.moduleId === moduleId && current.axis === axis;
    function placementAt(event: DragEvent<HTMLDivElement>): SplitPlacement {
      const { left, top, width, height } = event.currentTarget.getBoundingClientRect();
      return (axis === 'x' ? event.clientX < left + width / 2 : event.clientY < top + height / 2) ? 'before' : 'after';
    }
    function reorderSource(event: DragEvent<HTMLDivElement>) {
      const source = drag.current;
      return source?.zoneId === zoneId && source.moduleId !== moduleId && event.dataTransfer.types.includes(moduleDragType) ? source : undefined;
    }
    return {
      'data-tab-drop': matches(tabDrop) ? tabDrop?.placement : undefined,
      onDragOver(event: DragEvent<HTMLDivElement>) {
        if (!reorderSource(event)) return;
        event.stopPropagation();
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        const placement = placementAt(event);
        setTarget(undefined);
        setTabDrop((current) => matches(current) && current?.placement === placement ? current : { moduleId, axis, placement });
      },
      onDragLeave(event: DragEvent<HTMLDivElement>) {
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
        setTabDrop((current) => matches(current) ? undefined : current);
      },
      onDrop(event: DragEvent<HTMLDivElement>) {
        const source = reorderSource(event);
        if (!source) return;
        event.stopPropagation();
        event.preventDefault();
        endDrag();
        onReorderModule(zoneId, source.moduleId, moduleId, placementAt(event));
      },
    };
  }

  function destination(event: DragEvent) {
    if (!drag.current || !event.dataTransfer.types.includes(moduleDragType)) return undefined;
    const zoneId = dropZone(event.target);
    return zoneId !== drag.current.zoneId ? zoneId : undefined;
  }

  // Keep zones mounted while maximized, and keep module mounts independent of zone placement.
  const fullBounds = { x: full, y: full };
  const placements = Array.from(place(tree, fullBounds));
  return <ModuleReferenceContext.Provider value={setHint}><div className="relative min-h-0 min-w-0 flex-1"
    onDragOver={(event) => {
      const zoneId = destination(event);
      if (zoneId) {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
      }
      setTarget(zoneId);
      setTabDrop(undefined);
    }}
    onDragLeave={(event) => {
      const nextZone = dropZone(event.relatedTarget);
      setTarget((current) => nextZone === current ? current : undefined);
    }}
    onDrop={(event) => {
      const zoneId = destination(event);
      const source = drag.current;
      if (!zoneId || !source) return;
      event.preventDefault();
      endDrag();
      onMoveModule(source.zoneId, source.moduleId, zoneId);
    }}>
    {placements.map((entry) => {
      if (entry.kind === 'split') {
        if (maximizedZone !== undefined) return null;
        const { id, direction, ratio } = entry.node;
        return <ZoneDivider key={`split:${id}`} direction={direction} ratio={ratio} bounds={entry.bounds}
          available={entry.available} onResize={(next) => onResize(id, next)} />;
      }
      const { id, modules, activeId } = entry.node;
      const maximized = id === maximizedZone;
      const hidden = maximizedZone !== undefined && !maximized;
      const tabs = modules.map((module) => ({ id: module.id, module,
        title: module.title ?? moduleTitle(module.value, module.id, module.state), triggerId: `${panelId(module.id)}-tab`,
        signals: moduleSignals?.(module), customClose: moduleHandlesClose?.(module.value) ?? false }));
      const closeButton = (moduleId: string, title: string) =>
        <ZoneIconButton label={`Close ${title}`} onClick={() => onCloseModule(id, moduleId)}><X /></ZoneIconButton>;
      function enterModule(module: ZoneModule<Module>) {
        onActivateModule(id, module.id);
        onEnterModule?.(module);
      }
      const controls = <>
        {modules.length > 0 && tree.kind === 'split' && (
          <ZoneIconButton label={maximized ? 'Restore layout' : 'Maximize zone'} onClick={() => onToggleMaximize(id)}>
            {maximized ? <Minimize /> : <Maximize />}
          </ZoneIconButton>
        )}
        {splitActions.map(({ direction, label, reverseSide, Icon }) => (
          <ZoneIconButton key={direction} label={label} title={`${label} (Ctrl+click to add a zone ${reverseSide})`} disabled={maximized}
            onClick={(event) => onSplit(id, direction, event.ctrlKey ? 'before' : 'after')}
            onContextMenu={(event) => {
              // Chromium on macOS dispatches contextmenu instead of click for Ctrl+left-click.
              if (maximized || !event.ctrlKey || event.button !== 0) return;
              event.preventDefault();
              onSplit(id, direction, 'before');
            }}><Icon /></ZoneIconButton>
        ))}
        {modules.length === 0 && <ZoneIconButton label="Close zone" onClick={() => onCloseZone(id)}><X /></ZoneIconButton>}
        {moduleChoices.length > 0 && <AddModuleMenu choices={moduleChoices} extras={renderModuleExtras} onAdd={(module) => onAddModule(id, module)} />}
      </>;
      return <section key={`zone:${id}`} aria-label="Zone" inert={hidden} style={position(maximized ? fullBounds : entry.bounds)}
        data-zone-id={id} data-module-drop={target === id || undefined}
        className={`${hidden ? 'invisible ' : ''}absolute flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-border focus-within:border-primary-action`}>
        <header className="zone-header">
          {/* Zone tabs select on roving keys, enter on click, and leave selection alone when a drag starts.
              Radix Tabs select on mouse-down and only couple roving to selection via focus in automatic mode. */}
          {modules.length === 0 ? <h2 className="flex-1 font-medium">Empty zone</h2>
            : <ZoneTabStrip tabs={tabs} activeId={activeId} onMarkAllRead={markAllReadFor?.(modules)}
              dragSource={(moduleId) => dragSource(id, moduleId)} dropTarget={(moduleId) => dropTarget(id, moduleId, 'y')}
              renderClose={({ id, title, customClose }) =>
              customClose ? renderCustomClose(id, title) : closeButton(id, title)} onSelect={(moduleId) => {
              const module = modules.find((entry) => entry.id === moduleId);
              if (module) enterModule(module);
            }}>
              {tabs.map(({ module, title, triggerId, signals, customClose }, index) => {
                const icon = renderTabIcon?.(module);
                const panel = panelId(module.id);
                const selected = module.id === activeId;
                const indicatorId = signals?.length ? `${panel}-indicator` : undefined;
                const tab = <div className="zone-tab" data-active={selected} data-tab-color={module.color} {...dropTarget(id, module.id, 'x')}>
                  <ModuleReference moduleId={moduleReference?.(module.value)}>{(reference) => <button {...reference} {...dragSource(id, module.id)}
                    type="button" id={triggerId} role="tab" aria-selected={selected} aria-controls={panel}
                    aria-label={title} aria-describedby={indicatorId} aria-haspopup="menu"
                    tabIndex={selected ? 0 : -1} className="zone-tab-label" data-referenced={module.id === referencedModule || undefined} title={title}
                    onClick={() => enterModule(module)}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      void openTabMenu(id, module, title, event.clientX, event.clientY);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                        event.preventDefault();
                        const { left, bottom } = event.currentTarget.getBoundingClientRect();
                        void openTabMenu(id, module, title, left, bottom);
                        return;
                      }
                      const count = modules.length;
                      const next = event.key === 'ArrowLeft' ? (index + count - 1) % count
                        : event.key === 'ArrowRight' ? (index + 1) % count
                        : event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : undefined;
                      if (next === undefined) return;
                      event.preventDefault();
                      onActivateModule(id, modules[next].id);
                      // Keep arrow navigation in the tab list; Enter or Space enters the module.
                      document.getElementById(`${panelId(modules[next].id)}-tab`)?.focus();
                    }}>
                    {icon && <span aria-hidden="true" className="inline-flex shrink-0">{icon}</span>}
                    {indicatorId && <span id={indicatorId} className="inline-flex shrink-0"><SignalIndicators signals={signals} /></span>}
                    <span className="min-w-0 truncate">{title}</span>
                  </button>}</ModuleReference>
                  {renderTabActions?.(module, id, renderCustomClose)}
                  <span id={`${panel}-actions`} />
                  {!customClose && closeButton(module.id, title)}
                </div>;
                return <Popover key={module.id} open={!hidden && colorEditor === module.id}
                  onOpenChange={open => { if (!open) setColorEditor(undefined); }}>
                  <PopoverAnchor asChild>{tab}</PopoverAnchor>
                  <ScreenTabColorPicker title={title} color={module.color}
                    focusTab={() => document.getElementById(triggerId)?.focus()}
                    pick={color => {
                      onColorModule(module.id, color);
                      setColorEditor(undefined);
                    }} />
                </Popover>;
              })}
            </ZoneTabStrip>}
          <div role="group" aria-label="Zone layout" className="zone-controls">{controls}</div>
        </header>
        {modules.length === 0 && renderEmpty(id)}
        <div id={zoneSlotId(id)} className="contents" />
      </section>;
    })}
    {placements.flatMap(({ node }) => node.kind === 'zone' ? node.modules.map((entry) => (
      <ModuleMount key={entry.id} entry={entry} zoneId={node.id} selected={node.activeId === entry.id}
        panelId={panelId(entry.id)} zoneSlotId={zoneSlotId(node.id)} restartRevision={restarts[entry.id]} render={renderModule} setCloseAction={setCloseAction} onAttachmentChange={(attachment) => {
          if (attachment) attachments.current.set(entry.id, attachment);
          else attachments.current.delete(entry.id);
        }} />
    )) : [])}
    {nameEditor && <TabNameDialog title={nameEditor.title} onSave={saveName} onCancel={() => setNameEditor(undefined)}
      onReset={nameEditor.customized ? () => saveName() : undefined} />}
  </div></ModuleReferenceContext.Provider>;
}
