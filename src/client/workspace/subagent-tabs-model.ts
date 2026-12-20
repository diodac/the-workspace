import type { Subagent } from '../../shared/desktop-api';
import { addModule, findZone, type ZoneModule, type ZoneTree } from '../layout/zone-tree';
import type { TaskModule } from './task-layout';

export const childValue = (id: string) => `subagent:${id}` as const;
export const parentValue = (key: string) => `parent:${key}` as const;

export function isParentOf({ id, value }: ZoneModule<TaskModule>, child: Subagent) {
  if (child.parentSubagentId) return value === childValue(child.parentSubagentId);
  return (value === 'pi' && id === child.parentTerminalKey) || (child.parentKey !== undefined && value === parentValue(child.parentKey));
}

export function discoverSubagentTabs(layout: { tree: ZoneTree<TaskModule>; seenSubagents: string[] }, children: Subagent[]) {
  let { tree } = layout;
  const seen = new Set(layout.seenSubagents);
  const live = new Set(children.map(({ id }) => id));
  for (const id of seen) if (!live.has(id)) seen.delete(id);
  // Herdr does not guarantee parent-before-child ordering.
  const byId = new Map(children.map(child => [child.id, child]));
  const visited = new Set<string>();
  function discover(child: Subagent) {
    if (visited.has(child.id)) return;
    visited.add(child.id);
    const parent = child.parentSubagentId && byId.get(child.parentSubagentId);
    if (parent) discover(parent);
    if (seen.has(child.id)) return;
    if (!findZone(tree, ({ modules }) => modules.some(({ value }) => value === childValue(child.id)))) {
      const zone = findZone(tree, ({ modules }) => modules.some((module) => isParentOf(module, child)));
      if (!zone) return;
      tree = addModule<TaskModule>(tree, zone.id, { id: child.id, value: childValue(child.id) }, false);
    }
    seen.add(child.id);
  }
  children.forEach(discover);
  return tree === layout.tree && seen.size === layout.seenSubagents.length && layout.seenSubagents.every((id) => seen.has(id))
    ? layout : { tree, seenSubagents: [...seen] };
}
