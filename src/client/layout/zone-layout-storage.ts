import { isScreenTabColor, isScreenTitle } from '../../shared/screen-tabs';
import { createZone, findZone } from './zone-tree';
import type { ModuleState, ZoneTree } from './zone-tree';
import type { ZoneLayoutState } from './use-zone-layout';

export function decodeZoneTree<Module>(value: unknown, isId: (id: unknown) => id is string,
  isModule: (value: unknown) => value is Module, retiredModule?: string,
  decodeModuleState?: (module: Module, state: unknown) => ModuleState | undefined): ZoneTree<Module> | undefined {
  const zoneIds = new Set<string>();
  const splitIds = new Set<string>();
  const moduleIds = new Set<string>();
  function decode(value: unknown, depth: number): ZoneTree<Module> | undefined {
    if (!value || typeof value !== 'object' || depth > 64) return;
    const node = value as Record<string, unknown>;
    if (!isId(node.id)) return;
    const id = node.id;
    if (node.kind === 'split') {
      const { direction, ratio } = node;
      if (splitIds.has(id) || (direction !== 'side-by-side' && direction !== 'top-and-bottom')
        || typeof ratio !== 'number' || !Number.isFinite(ratio) || ratio < 0.15 || ratio > 0.85) return;
      splitIds.add(id);
      const first = decode(node.first, depth + 1);
      const second = decode(node.second, depth + 1);
      if (first && second) return { kind: 'split', id, direction, ratio, first, second };
    } else if (node.kind === 'zone' && Array.isArray(node.modules) && !zoneIds.has(id)) {
      zoneIds.add(id);
      const modules = [];
      for (const module of node.modules) {
        if (!module || !isId(module.id) || moduleIds.has(module.id)) return;
        const { id, value, title, color } = module;
        moduleIds.add(id);
        if (retiredModule !== undefined && value === retiredModule) continue;
        if (!isModule(value)) return;
        const state = decodeModuleState?.(value, module.state);
        modules.push({ id, value, ...(isScreenTitle(title) ? { title } : {}),
          ...(isScreenTabColor(color) ? { color } : {}), ...(state && { state }) });
      }
      return { kind: 'zone', id, modules, activeId: modules.find((module) => module.id === node.activeId)?.id ?? modules[0]?.id,
        ...(node.keepWhenEmpty === true ? { keepWhenEmpty: true } : {}) };
    }
  }
  return decode(value, 0);
}

export function persistedZoneLayout<Module>({ tree, maximizedZone }: ZoneLayoutState<Module>, keep: (value: Module) => boolean): ZoneLayoutState<Module> {
  function filter(node: ZoneTree<Module>): ZoneTree<Module> | null {
    if (node.kind === 'split') {
      const first = filter(node.first);
      const second = filter(node.second);
      return first && second ? { ...node, first, second } : first ?? second;
    }
    const modules = node.modules.filter(({ value }) => keep(value));
    if (!modules.length && node.modules.length && !node.keepWhenEmpty) return null;
    return { ...node, modules, activeId: modules.find(({ id }) => id === node.activeId)?.id ?? modules[0]?.id };
  }
  const saved = filter(tree) ?? createZone<Module>(tree.id);
  return { tree: saved, maximizedZone: maximizedZone && findZone(saved, ({ id, modules }) => id === maximizedZone && modules.length > 0)?.id };
}
