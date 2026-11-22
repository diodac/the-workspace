import { Columns2, Maximize, Minimize, Rows2, X } from 'lucide-react';
import { useRef } from 'react';
import type { CSSProperties, PointerEvent, ReactNode } from 'react';
import type { SplitDirection, ZoneTree } from './zone-tree';

interface ZoneLayoutProps<Module> {
  tree: ZoneTree<Module>;
  maximizedZone: string | undefined;
  onToggleMaximize(id: string): void;
  onSplit(id: string, direction: SplitDirection): void;
  onResize(id: string, ratio: number): void;
  onClose(id: string): void;
  renderModule(module: Module, controls: ReactNode, id: string): ReactNode;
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

export function ZoneHeader({ title, detail, actions, controls }: { title: string; detail?: ReactNode; actions?: ReactNode; controls: ReactNode }) {
  return <header className="zone-header group">
    <h2 className="shrink-0 font-medium">{title}</h2>
    <div className="flex min-w-0 flex-1 items-center gap-2 text-muted-foreground">{detail}</div>
    <div role="group" aria-label="Zone layout" className="zone-controls">
      {actions}{controls}
    </div>
  </header>;
}

export function ZoneIconButton({ label, children, onClick, disabled }: { label: string; children: ReactNode; onClick(): void; disabled?: boolean }) {
  return <button type="button" aria-label={label} title={label} className="zone-icon-button" onClick={onClick} disabled={disabled}>{children}</button>;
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
    className={`absolute zone-divider ${columns ? 'zone-divider-columns' : 'zone-divider-rows'}`}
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

export function ZoneLayout<Module>({ tree, maximizedZone, onToggleMaximize, onSplit, onResize, onClose, renderModule, renderEmpty }: ZoneLayoutProps<Module>) {
  // Keep each zone mounted under the same React parent, even while hidden.
  const fullBounds = { x: full, y: full };
  return <div className="relative min-h-0 min-w-0 flex-1">
    {Array.from(place(tree, fullBounds), (entry) => {
      if (entry.kind === 'split') {
        if (maximizedZone !== undefined) return null;
        const { id, direction, ratio } = entry.node;
        return <ZoneDivider key={`split:${id}`} direction={direction} ratio={ratio} bounds={entry.bounds}
          available={entry.available} onResize={(next) => onResize(id, next)} />;
      }
      const { id, module } = entry.node;
      const maximized = id === maximizedZone;
      const hidden = maximizedZone !== undefined && !maximized;
      const controls = <>
        {module !== null && tree.kind === 'split' && (
          <ZoneIconButton label={maximized ? 'Restore layout' : 'Maximize zone'} onClick={() => onToggleMaximize(id)}>
            {maximized ? <Minimize /> : <Maximize />}
          </ZoneIconButton>
        )}
        <ZoneIconButton label="Split side by side" disabled={maximized} onClick={() => onSplit(id, 'side-by-side')}><Columns2 /></ZoneIconButton>
        <ZoneIconButton label="Split top and bottom" disabled={maximized} onClick={() => onSplit(id, 'top-and-bottom')}><Rows2 /></ZoneIconButton>
        <ZoneIconButton label="Close zone" onClick={() => onClose(id)}><X /></ZoneIconButton>
      </>;
      return <section key={`zone:${id}`} aria-label="Zone" inert={hidden} style={position(maximized ? fullBounds : entry.bounds)}
        className={`${hidden ? 'invisible ' : ''}absolute flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-border focus-within:border-ring focus-within:ring-1 focus-within:ring-ring`}>
        {module === null ? <><ZoneHeader title="Empty zone" controls={controls} />{renderEmpty(id)}</> : renderModule(module, controls, id)}
      </section>;
    })}
  </div>;
}
