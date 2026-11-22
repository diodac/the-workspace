export type SplitDirection = 'side-by-side' | 'top-and-bottom';

export type ZoneTree<Module> =
  | { kind: 'zone'; id: string; module: Module | null }
  | { kind: 'split'; id: string; direction: SplitDirection; ratio: number; first: ZoneTree<Module>; second: ZoneTree<Module> };

export const clampRatio = (ratio: number) => Math.round(Math.max(0.15, Math.min(0.85, ratio)) * 1000) / 1000;

export function resizeSplit<Module>(tree: ZoneTree<Module>, id: string, ratio: number): ZoneTree<Module> {
  if (tree.kind === 'zone') return tree;
  if (tree.id === id) {
    const next = clampRatio(ratio);
    return tree.ratio === next ? tree : { ...tree, ratio: next };
  }
  const first = resizeSplit(tree.first, id, ratio);
  const second = resizeSplit(tree.second, id, ratio);
  return first === tree.first && second === tree.second ? tree : { ...tree, first, second };
}

export function closeZone<Module>(tree: ZoneTree<Module>, id: string): ZoneTree<Module> | null {
  if (tree.kind === 'zone') return tree.id === id ? null : tree;
  const first = closeZone(tree.first, id);
  const second = closeZone(tree.second, id);
  if (!first) return second;
  if (!second) return first;
  return first === tree.first && second === tree.second ? tree : { ...tree, first, second };
}

export function fillZone<Module>(tree: ZoneTree<Module>, id: string, module: Module): ZoneTree<Module> {
  if (tree.kind === 'zone') return tree.id === id && tree.module === null ? { ...tree, module } : tree;
  const first = fillZone(tree.first, id, module);
  const second = fillZone(tree.second, id, module);
  return first === tree.first && second === tree.second ? tree : { ...tree, first, second };
}

export function splitZone<Module>(tree: ZoneTree<Module>, id: string, direction: SplitDirection, newZoneId: string): ZoneTree<Module> {
  if (tree.kind === 'zone') {
    return tree.id === id
      ? { kind: 'split', id: newZoneId, direction, ratio: 0.5, first: tree, second: { kind: 'zone', id: newZoneId, module: null } }
      : tree;
  }
  const first = splitZone(tree.first, id, direction, newZoneId);
  const second = splitZone(tree.second, id, direction, newZoneId);
  return first === tree.first && second === tree.second ? tree : { ...tree, first, second };
}
