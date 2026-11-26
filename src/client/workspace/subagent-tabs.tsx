import { CornerUpLeft, GitBranch } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Subagent } from '../../shared/desktop-api';
import { ModuleReference } from '../layout/module-reference';
import { addModule, findZone } from '../layout/zone-tree';
import type { ZoneModule, ZoneTree } from '../layout/zone-tree';
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from '../ui/shadcn/popover';
import { describeSignals, SignalIndicators, type ViewSignal } from '../ui/signal-indicators';
import { displayError } from './display-error';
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

export function SubagentMenu({ children, signalsFor, moduleIdFor, onSelect }: {
  children: Subagent[];
  signalsFor(child: Subagent): readonly ViewSignal[];
  moduleIdFor(child: Subagent): string | undefined;
  onSelect(child: Subagent): void;
}) {
  const navigated = useRef(false);
  return <Popover onOpenChange={(open) => { if (open) navigated.current = false; }}>
    <PopoverTrigger aria-label="Subagents" title="Subagents" className="zone-icon-button">
      <GitBranch aria-hidden />
    </PopoverTrigger>
    <PopoverContent unstyled aria-label="Subagents" align="start" sideOffset={4} collisionPadding={8}
      className="zone-module-picker max-w-[var(--radix-popover-content-available-width)]"
      onCloseAutoFocus={(event) => { if (navigated.current) event.preventDefault(); }}>
      {children.map((child) => {
        const signals = signalsFor(child);
        return <ModuleReference key={child.id} moduleId={moduleIdFor(child)}>
          {(events) => <PopoverClose {...events} title={child.name} aria-label={child.name} aria-description={describeSignals(signals)}
            className="zone-module-option flex items-center gap-2" onClick={() => {
              navigated.current = true;
              onSelect(child);
            }}>
            <SignalIndicators signals={signals} />
            <span className="min-w-0 truncate">{child.name}</span>
          </PopoverClose>}
        </ModuleReference>;
      })}
    </PopoverContent>
  </Popover>;
}

function ParentAgentOff() {
  return <svg aria-hidden="true" data-slot="parent-agent-off" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <path d="M20 16v-3a4 4 0 0 0-4-4h-4M6 9H4m5 5-5-5 1-1m3-3 1-1M2 2l20 20" />
  </svg>;
}

export function ParentAgentMenu({ root, taskId, childId, parentModuleId, onNavigate }: {
  root: string; taskId: string; childId: string; parentModuleId?: string; onNavigate(): void;
}) {
  const navigated = useRef(false);
  const [forwarding, setForwarding] = useState<boolean>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let current = true;
    void window.workspace.subagentForwarding(root, taskId, childId).then(
      (enabled) => { if (current) setForwarding(enabled); },
      (error: unknown) => { if (current) setError(displayError(error)); },
    );
    return () => { current = false; };
  }, [root, taskId, childId]);

  async function toggleForwarding() {
    if (forwarding === undefined || saving) return;
    setSaving(true);
    setError(undefined);
    try { setForwarding(await window.workspace.subagentForwarding(root, taskId, childId, !forwarding)); }
    catch (error) { setError(displayError(error)); }
    finally { setSaving(false); }
  }

  return <Popover onOpenChange={(open) => {
    if (!open) return;
    navigated.current = false;
    if (forwarding === undefined && error) {
      setError(undefined);
      void window.workspace.subagentForwarding(root, taskId, childId).then(setForwarding, (error: unknown) => setError(displayError(error)));
    }
  }}>
    <PopoverTrigger aria-label="Parent agent" title={forwarding === false ? 'Parent agent · forwarding off' : 'Parent agent'} className="zone-icon-button">
      {forwarding === false ? <ParentAgentOff /> : <CornerUpLeft aria-hidden />}
    </PopoverTrigger>
    <PopoverContent unstyled aria-label="Parent agent" align="start" sideOffset={4} collisionPadding={8} className="zone-module-picker"
      onCloseAutoFocus={(event) => { if (navigated.current) event.preventDefault(); }}>
      <ModuleReference moduleId={parentModuleId}>
        {(events) => <PopoverClose {...events} className="zone-module-option" onClick={() => {
          navigated.current = true;
          onNavigate();
        }}>Go to parent agent</PopoverClose>}
      </ModuleReference>
      <button type="button" className="zone-module-option flex items-center justify-between gap-3 aria-disabled:opacity-50" aria-pressed={forwarding}
        aria-disabled={forwarding === undefined || saving} onClick={() => void toggleForwarding()}>
        Forward manual exchanges
        <span aria-hidden="true" className="text-muted-foreground">{forwarding === undefined ? '—' : forwarding ? 'On' : 'Off'}</span>
      </button>
      {error && <p role="status" className="max-w-52 px-2 py-1 text-muted-foreground">{error}</p>}
    </PopoverContent>
  </Popover>;
}
