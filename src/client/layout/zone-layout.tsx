import type { ReactNode } from 'react';
import type { SplitDirection, ZoneTree } from './zone-tree';

interface ZoneLayoutProps<Module> {
  tree: ZoneTree<Module>;
  onSplit(id: string, direction: SplitDirection): void;
  onClose(id: string): void;
  renderModule(module: Module): ReactNode;
  renderEmpty(id: string): ReactNode;
}

export function ZoneLayout<Module>({ tree, onSplit, onClose, renderModule, renderEmpty }: ZoneLayoutProps<Module>) {
  if (tree.kind === 'split') {
    const columns = tree.direction === 'side-by-side' ? 'grid-cols-2 grid-rows-1' : 'grid-cols-1 grid-rows-2';
    return (
      <div className={`grid min-h-0 min-w-0 flex-1 gap-2 ${columns}`}>
        <ZoneLayout tree={tree.first} onSplit={onSplit} onClose={onClose} renderModule={renderModule} renderEmpty={renderEmpty} />
        <ZoneLayout tree={tree.second} onSplit={onSplit} onClose={onClose} renderModule={renderModule} renderEmpty={renderEmpty} />
      </div>
    );
  }

  return (
    <section aria-label="Zone" className="flex min-h-0 min-w-0 flex-1 flex-col rounded-lg border border-border focus-within:border-ring focus-within:ring-1 focus-within:ring-ring">
      <div role="group" aria-label="Zone layout" className="flex shrink-0 flex-wrap gap-1 border-b border-border p-1.5">
        <button type="button" className="action" onClick={() => onSplit(tree.id, 'side-by-side')}>Split side by side</button>
        <button type="button" className="action" onClick={() => onSplit(tree.id, 'top-and-bottom')}>Split top and bottom</button>
        <button type="button" className="action ml-auto" onClick={() => onClose(tree.id)}>Close zone</button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {tree.module === null ? renderEmpty(tree.id) : renderModule(tree.module)}
      </div>
    </section>
  );
}
