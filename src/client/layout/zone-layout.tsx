import { Columns2, Rows2, X } from 'lucide-react';
import { useRef } from 'react';
import type { PointerEvent, ReactNode } from 'react';
import type { SplitDirection, ZoneTree } from './zone-tree';

interface ZoneLayoutProps<Module> {
  tree: ZoneTree<Module>;
  onSplit(id: string, direction: SplitDirection): void;
  onResize(id: string, ratio: number): void;
  onClose(id: string): void;
  renderModule(module: Module, controls: ReactNode): ReactNode;
  renderEmpty(id: string): ReactNode;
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

export function ZoneLayout<Module>(props: ZoneLayoutProps<Module>) {
  const { tree, onSplit, onResize, onClose, renderModule, renderEmpty } = props;
  const drag = useRef<{ origin: number; ratio: number; size: number } | undefined>(undefined);
  if (tree.kind === 'split') {
    const columns = tree.direction === 'side-by-side';
    const tracks = `minmax(0, ${tree.ratio}fr) 8px minmax(0, ${1 - tree.ratio}fr)`;
    const axis = (event: PointerEvent) => columns ? event.clientX : event.clientY;
    return (
      <div className="grid min-h-0 min-w-0 flex-1" style={columns ? { gridTemplateColumns: tracks, gridTemplateRows: 'minmax(0, 1fr)' } : { gridTemplateRows: tracks, gridTemplateColumns: 'minmax(0, 1fr)' }}>
        <ZoneLayout {...props} tree={tree.first} />
        <div role="separator" aria-label="Resize zones" aria-orientation={columns ? 'vertical' : 'horizontal'}
          aria-valuemin={15} aria-valuemax={85} aria-valuenow={Math.round(tree.ratio * 100)} tabIndex={0}
          className={`zone-divider ${columns ? 'zone-divider-columns' : 'zone-divider-rows'}`}
          onPointerDown={(event) => {
            if (event.button !== 0 || !event.isPrimary) return;
            const bounds = event.currentTarget.parentElement!.getBoundingClientRect();
            drag.current = { origin: axis(event), ratio: tree.ratio, size: (columns ? bounds.width : bounds.height) - 8 };
            event.currentTarget.setPointerCapture(event.pointerId);
            event.preventDefault();
          }}
          onPointerMove={(event) => {
            const start = drag.current;
            if (start && start.size > 0 && event.currentTarget.hasPointerCapture(event.pointerId)) {
              onResize(tree.id, start.ratio + (axis(event) - start.origin) / start.size);
            }
          }}
          onLostPointerCapture={() => { drag.current = undefined; }}
          onDoubleClick={() => onResize(tree.id, 0.5)}
          onKeyDown={(event) => {
            const [less, more] = columns ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
            const ratio = event.key === less ? tree.ratio - 0.05 : event.key === more ? tree.ratio + 0.05
              : event.key === 'Home' ? 0.15 : event.key === 'End' ? 0.85 : undefined;
            if (ratio === undefined) return;
            event.preventDefault();
            onResize(tree.id, ratio);
          }}
        />
        <ZoneLayout {...props} tree={tree.second} />
      </div>
    );
  }

  const controls = <>
    <ZoneIconButton label="Split side by side" onClick={() => onSplit(tree.id, 'side-by-side')}><Columns2 /></ZoneIconButton>
    <ZoneIconButton label="Split top and bottom" onClick={() => onSplit(tree.id, 'top-and-bottom')}><Rows2 /></ZoneIconButton>
    <ZoneIconButton label="Close zone" onClick={() => onClose(tree.id)}><X /></ZoneIconButton>
  </>;
  return <section aria-label="Zone" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-border focus-within:border-ring focus-within:ring-1 focus-within:ring-ring">
    {tree.module === null ? <><ZoneHeader title="Empty zone" controls={controls} />{renderEmpty(tree.id)}</> : renderModule(tree.module, controls)}
  </section>;
}
