import type { ScreenTabColor } from '../../shared/screen-tabs';

export type SplitDirection = 'side-by-side' | 'top-and-bottom';
export type SplitPlacement = 'before' | 'after';

type JsonValue = null | boolean | number | string | readonly JsonValue[] | ModuleState;
export type ModuleState = { readonly [key: string]: JsonValue };
export type ZoneModule<Module> = { id: string; value: Module; title?: string; color?: ScreenTabColor; state?: ModuleState };
export type Zone<Module> = { kind: 'zone'; id: string; modules: ZoneModule<Module>[]; activeId: string | undefined; keepWhenEmpty?: true };
export type ZoneTree<Module> =
  | Zone<Module>
  | { kind: 'split'; id: string; direction: SplitDirection; ratio: number; first: ZoneTree<Module>; second: ZoneTree<Module> };

export function createZone<Module>(id: string, module?: ZoneModule<Module>): Zone<Module> {
  return { kind: 'zone', id, modules: module ? [module] : [], activeId: module?.id };
}

export function findZone<Module>(tree: ZoneTree<Module>, matches: (zone: Zone<Module>) => boolean): Zone<Module> | undefined {
  return tree.kind === 'zone' ? (matches(tree) ? tree : undefined)
    : findZone(tree.first, matches) ?? findZone(tree.second, matches);
}

function updateZones<Module>(tree: ZoneTree<Module>, update: (zone: Zone<Module>) => Zone<Module>): ZoneTree<Module> {
  if (tree.kind === 'zone') return update(tree);
  const first = updateZones(tree.first, update);
  const second = updateZones(tree.second, update);
  return first === tree.first && second === tree.second ? tree : { ...tree, first, second };
}

function removeModule<Module>(zone: Zone<Module>, moduleId: string): Zone<Module> {
  const index = zone.modules.findIndex((module) => module.id === moduleId);
  if (index === -1) return zone;
  const modules = zone.modules.filter((module) => module.id !== moduleId);
  const activeId = zone.activeId === moduleId ? (modules[index] ?? modules[index - 1])?.id : zone.activeId;
  return { ...zone, modules, activeId };
}

function appendModule<Module>(zone: Zone<Module>, module: ZoneModule<Module>): Zone<Module> {
  return { ...zone, modules: [...zone.modules, module], activeId: module.id };
}

export function activateModule<Module>(tree: ZoneTree<Module>, zoneId: string, moduleId: string): ZoneTree<Module> {
  return updateZones(tree, (zone) => zone.id === zoneId && zone.activeId !== moduleId && zone.modules.some(({ id }) => id === moduleId)
    ? { ...zone, activeId: moduleId } : zone);
}

export function renameModule<Module>(tree: ZoneTree<Module>, moduleId: string, title?: string): ZoneTree<Module> {
  return updateZones(tree, (zone) => {
    const module = zone.modules.find(({ id }) => id === moduleId);
    if (!module || module.title === title) return zone;
    return { ...zone, modules: zone.modules.map((entry) => entry === module ? { ...entry, title } : entry) };
  });
}

export function colorModule<Module>(tree: ZoneTree<Module>, moduleId: string, color?: ScreenTabColor): ZoneTree<Module> {
  return updateZones(tree, (zone) => {
    const module = zone.modules.find(({ id }) => id === moduleId);
    if (!module || module.color === color) return zone;
    return { ...zone, modules: zone.modules.map((entry) => entry === module ? { ...entry, color } : entry) };
  });
}

export function setModuleState<Module>(tree: ZoneTree<Module>, moduleId: string, state?: ModuleState): ZoneTree<Module> {
  return updateZones(tree, (zone) => {
    const module = zone.modules.find(({ id }) => id === moduleId);
    if (!module || module.state === state) return zone;
    return { ...zone, modules: zone.modules.map((entry) => entry === module ? { ...entry, state } : entry) };
  });
}

export function closeModule<Module>(tree: ZoneTree<Module>, zoneId: string, moduleId: string): ZoneTree<Module> {
  const zone = findZone(tree, ({ id }) => id === zoneId);
  if (!zone) return tree;
  const next = removeModule(zone, moduleId);
  if (next === zone) return tree;
  if (!next.modules.length && !next.keepWhenEmpty) return closeZone(tree, zoneId) ?? next;
  return updateZones(tree, (entry) => entry === zone ? next : entry);
}

export function moveModule<Module>(tree: ZoneTree<Module>, sourceId: string, moduleId: string, destinationId: string): ZoneTree<Module> {
  if (sourceId === destinationId) return tree;
  const module = findZone(tree, ({ id }) => id === sourceId)?.modules.find(({ id }) => id === moduleId);
  if (!module || !findZone(tree, ({ id }) => id === destinationId)) return tree;
  return updateZones(tree, (zone) => zone.id === sourceId ? removeModule(zone, moduleId)
    : zone.id === destinationId ? appendModule(zone, module) : zone);
}

export function reorderModule<Module>(tree: ZoneTree<Module>, zoneId: string, moduleId: string, targetId: string, placement: SplitPlacement): ZoneTree<Module> {
  if (moduleId === targetId) return tree;
  return updateZones(tree, (zone) => {
    if (zone.id !== zoneId) return zone;
    const from = zone.modules.findIndex(({ id }) => id === moduleId);
    const target = zone.modules.findIndex(({ id }) => id === targetId);
    if (from < 0 || target < 0) return zone;
    const to = target + (placement === 'after' ? 1 : 0) - (from < target ? 1 : 0);
    if (from === to) return zone;
    const modules = zone.modules.slice();
    const [module] = modules.splice(from, 1);
    modules.splice(to, 0, module);
    return { ...zone, modules };
  });
}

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

export function addModule<Module>(tree: ZoneTree<Module>, zoneId: string, module: ZoneModule<Module>, select = true): ZoneTree<Module> {
  return updateZones(tree, (zone) => zone.id !== zoneId ? zone : select || !zone.activeId
    ? appendModule(zone, module) : { ...zone, modules: [...zone.modules, module] });
}

export function splitZone<Module>(tree: ZoneTree<Module>, id: string, direction: SplitDirection, newZoneId: string,
  options: { placement?: SplitPlacement; keepWhenEmpty?: true } = {}): ZoneTree<Module> {
  if (tree.kind === 'zone') {
    if (tree.id !== id) return tree;
    const { placement, keepWhenEmpty } = options;
    const newZone = { ...createZone<Module>(newZoneId), ...(keepWhenEmpty && { keepWhenEmpty }) };
    const [first, second] = placement === 'before' ? [newZone, tree] : [tree, newZone];
    return { kind: 'split', id: newZoneId, direction, ratio: 0.5, first, second };
  }
  const first = splitZone(tree.first, id, direction, newZoneId, options);
  const second = splitZone(tree.second, id, direction, newZoneId, options);
  return first === tree.first && second === tree.second ? tree : { ...tree, first, second };
}
