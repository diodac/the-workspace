import { CornerUpLeft, GitBranch } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Subagent, SubagentReply } from '../../shared/desktop-api';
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

function DelegationToggle({ root, taskId, child }: { root: string; taskId: string; child: Subagent }) {
  const [access, setAccess] = useState<'enabled' | 'disabled' | 'limit'>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    void window.workspace.subagentDelegation(root, taskId, child.id).then(value => {
      if (live) setAccess(value);
    }, reason => { if (live) setError(displayError(reason)); });
    return () => { live = false; };
  }, [root, taskId, child.id]);
  async function toggle() {
    setBusy(true);
    setError('');
    try { setAccess(await window.workspace.subagentDelegation(root, taskId, child.id, access !== 'enabled')); }
    catch (reason) { setError(displayError(reason)); }
    finally { setBusy(false); }
  }
  const label = access === 'limit' ? 'Depth limit' : access === 'enabled' ? 'Delegation on' : access === 'disabled' ? 'Delegation off' : error ? 'Unavailable' : 'Checking…';
  return <button type="button" className="zone-module-option shrink-0 text-muted-foreground disabled:cursor-default"
    aria-label={`Allow delegation for ${child.name}`} aria-pressed={access === 'enabled'} disabled={!access || access === 'limit' || busy}
    title={error || (access === 'limit' ? 'Inherited delegation depth limit reached' : 'Allow this agent to delegate work to its own subagents')}
    onClick={() => void toggle()}>{error ? 'Unavailable' : label}</button>;
}

export function SubagentMenu({ root, taskId, children, signalsFor, moduleIdFor, onSelect }: {
  root: string; taskId: string; children: Subagent[];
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
        return <div key={child.id} className="flex min-w-0 items-center">
          <ModuleReference moduleId={moduleIdFor(child)}>
          {(events) => <PopoverClose {...events} title={child.name} aria-label={child.name} aria-description={describeSignals(signals)}
            className="zone-module-option flex min-w-0 flex-1 items-center gap-2" onClick={() => {
              navigated.current = true;
              onSelect(child);
            }}>
            <SignalIndicators signals={signals} />
            <span className="min-w-0 truncate">{child.name}</span>
          </PopoverClose>}
          </ModuleReference>
          <DelegationToggle root={root} taskId={taskId} child={child} />
        </div>;
      })}
    </PopoverContent>
  </Popover>;
}

function ParentReplyPicker({ root, taskId, childId }: { root: string; taskId: string; childId: string }) {
  const [comment, setComment] = useState('');
  const [choices, setChoices] = useState<SubagentReply[]>();
  const [choice, setChoice] = useState<SubagentReply>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  async function request(selected?: SubagentReply) {
    if (busy) return;
    setBusy(true);
    setStatus('');
    try {
      const replies = await window.workspace.subagentReplies(root, taskId, childId,
        selected && { sessionId: selected.sessionId, entryId: selected.entryId, ...(comment.trim() && { comment: comment.trim() }) });
      setComment('');
      setChoices(selected ? undefined : replies);
      setChoice(undefined);
      if (selected) setStatus('Sent to parent.');
      else if (!replies.length) setStatus('No completed replies yet.');
    } catch (error) { setStatus(displayError(error)); }
    finally { setBusy(false); }
  }
  return <>
    {!choices?.length ? <button type="button" className="zone-module-option" disabled={busy} onClick={() => void request()}>Send to parent…</button>
      : <div className="flex w-64 max-w-full flex-col gap-2 p-2">
        <label>Choose a reply (newest first)
          <select className="mt-1 w-full bg-background" value={choice?.entryId ?? ''} disabled={busy}
            onChange={event => setChoice(choices.find(item => item.entryId === event.target.value))}>
            <option value="">Select a reply…</option>
            {choices.map((item, index) => <option key={item.entryId} value={item.entryId}>{index + 1}. {item.label}</option>)}
          </select>
        </label>
        {choice && <p className="break-words text-muted-foreground">{choice.label}{choice.label.length === 160 && '…'}
          {choice.truncated && <strong className="block">Only the first 24k characters will be sent.</strong>}</p>}
        <label>Comment for parent (optional)
          <textarea className="mt-1 w-full resize-none bg-background" rows={3} maxLength={2000} disabled={busy}
            value={comment} onChange={event => setComment(event.target.value)} />
        </label>
        <button type="button" className="action" disabled={!choice || busy} onClick={() => void request(choice)}>Send selected reply once</button>
      </div>}
    {status && <p role="status" className="max-w-64 px-2 py-1 text-muted-foreground">{status}</p>}
  </>;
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
      <ParentReplyPicker root={root} taskId={taskId} childId={childId} />
      {error && <p role="status" className="max-w-52 px-2 py-1 text-muted-foreground">{error}</p>}
    </PopoverContent>
  </Popover>;
}
