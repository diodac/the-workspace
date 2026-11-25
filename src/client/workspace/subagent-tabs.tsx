import * as Popover from '@radix-ui/react-popover';
import { CornerUpLeft, GitBranch } from 'lucide-react';
import { useRef } from 'react';
import type { Subagent } from '../../shared/desktop-api';
import { ModuleReference } from '../layout/module-reference';
import { ZoneIconButton } from '../layout/zone-layout';
import { addModule, findZone } from '../layout/zone-tree';
import type { ZoneModule, ZoneTree } from '../layout/zone-tree';
import type { TaskModule } from './task-layout';

export const childValue = (id: string) => `subagent:${id}` as const;
export const parentValue = (key: string) => `parent:${key}` as const;

export function isParentOf({ id, value }: ZoneModule<TaskModule>, child: Subagent) {
  return (value === 'pi' && id === child.parentTerminalKey) || (child.parentKey !== undefined && value === parentValue(child.parentKey));
}

export function discoverSubagentTabs(layout: { tree: ZoneTree<TaskModule>; seenSubagents: string[] }, children: Subagent[]) {
  let { tree } = layout;
  const seen = new Set(layout.seenSubagents);
  const live = new Set(children.map(({ id }) => id));
  for (const id of seen) if (!live.has(id)) seen.delete(id);
  for (const child of children) {
    if (seen.has(child.id)) continue;
    if (!findZone(tree, ({ modules }) => modules.some(({ value }) => value === childValue(child.id)))) {
      const zone = findZone(tree, ({ modules }) => modules.some((module) => isParentOf(module, child)));
      if (!zone) continue;
      tree = addModule<TaskModule>(tree, zone.id, { id: child.id, value: childValue(child.id) }, false);
    }
    seen.add(child.id);
  }
  return tree === layout.tree && seen.size === layout.seenSubagents.length && layout.seenSubagents.every((id) => seen.has(id))
    ? layout : { tree, seenSubagents: [...seen] };
}

export function SubagentMenu({ children, moduleIdFor, onSelect }: { children: Subagent[]; moduleIdFor(child: Subagent): string | undefined; onSelect(child: Subagent): void }) {
  const navigated = useRef(false);
  return <Popover.Root onOpenChange={(open) => { if (open) navigated.current = false; }}>
    <Popover.Trigger aria-label="Subagents" title="Subagents" className="zone-icon-button">
      <GitBranch aria-hidden />
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content aria-label="Subagents" align="start" sideOffset={4} collisionPadding={8} className="zone-module-picker"
        onCloseAutoFocus={(event) => { if (navigated.current) event.preventDefault(); }}>
        {children.map((child) => <ModuleReference key={child.id} moduleId={moduleIdFor(child)}>
          {(events) => <Popover.Close {...events} className="zone-module-option" onClick={() => {
            navigated.current = true;
            onSelect(child);
          }}>
            {child.name} <span className="text-xs text-muted-foreground">· {child.activity.state === 'unknown' ? 'starting' : child.activity.state}</span>
          </Popover.Close>}
        </ModuleReference>)}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}

export function ParentAgentButton({ onClick }: { onClick(): void }) {
  return <ZoneIconButton label="Go to parent agent" onClick={onClick}><CornerUpLeft aria-hidden /></ZoneIconButton>;
}
