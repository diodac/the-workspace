import { ArrowLeftRight, CornerUpLeft, GitBranch, Send } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Subagent } from '../../shared/desktop-api';
import { ParentReplyDialog } from './parent-reply-dialog';
import type { RenderModuleClose } from '../layout/zone-layout';
import { ModuleReference } from '../layout/module-reference';
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from '../ui/shadcn/popover';
import { describeSignals, SignalIndicators, type ViewSignal } from '../ui/signal-indicators';
import { displayError } from './display-error';

function DelegationToggle({ root, taskId, childId, name, onReconnect }: {
  root: string; taskId: string; childId: string; name?: string; onReconnect?(): void;
}) {
  const [access, setAccess] = useState<'enabled' | 'disabled' | 'limit'>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    void window.workspace.subagentDelegation(root, taskId, childId).then(value => {
      if (live) setAccess(value);
    }, reason => { if (live) setError(displayError(reason)); });
    return () => { live = false; };
  }, [root, taskId, childId]);
  const [failed, setFailed] = useState(false);
  async function toggle() {
    setBusy(true);
    setFailed(false);
    try {
      setAccess(await window.workspace.subagentDelegation(root, taskId, childId, error ? 'reconnect' : access !== 'enabled'));
      if (error) onReconnect?.();
      setError('');
    } catch (reason) { setFailed(true); setError(displayError(reason)); }
    finally { setBusy(false); }
  }
  if (error) return <div className="flex shrink-0 flex-col items-end gap-1">
    <button type="button" className="zone-module-option text-[var(--warning-indicator)]" disabled={busy}
      aria-label={name ? `Reconnect ${name}` : 'Reconnect to parent'} title={error} onClick={() => void toggle()}>{busy ? 'Connecting…' : 'Reconnect'}</button>
    {failed && <span role="alert" className="max-w-48 whitespace-normal text-xs text-[var(--warning-indicator)]">{error}</span>}
  </div>;
  const state = access === 'enabled' ? 'On' : access === 'disabled' ? 'Off' : undefined;
  const label = state ? (name ? `Delegation ${state.toLowerCase()}` : state) : access === 'limit' ? 'Depth limit' : 'Checking…';
  return <button type="button" className={name ? 'zone-module-option shrink-0 text-muted-foreground disabled:cursor-default' : 'zone-module-option flex items-center justify-between gap-3 disabled:opacity-60'}
    aria-label={name ? `Allow delegation for ${name}` : 'Allow creating subagents'} aria-pressed={access === 'enabled'} disabled={!state || busy}
    title={access === 'limit' ? 'Inherited delegation depth limit reached' : 'Allow this agent to create subagents from its next turn'}
    onClick={() => void toggle()}>
    {!name && <span className="flex items-center gap-2"><GitBranch aria-hidden className="size-3.5 text-muted-foreground" />Allow creating subagents</span>}
    <span className="text-muted-foreground">{label}</span>
  </button>;
}

export function SubagentMenu({ root, taskId, children, signalsFor, moduleIdFor, renderClose, onSelect }: {
  root: string; taskId: string; children: Subagent[];
  signalsFor(child: Subagent): readonly ViewSignal[];
  moduleIdFor(child: Subagent): string | undefined;
  renderClose: RenderModuleClose;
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
        const moduleId = moduleIdFor(child);
        return <div key={child.id} className="flex min-w-0 items-center gap-1">
          <ModuleReference moduleId={moduleId}>
          {(events) => <PopoverClose {...events} title={child.name} aria-label={child.name} aria-description={describeSignals(signals)}
            className="zone-module-option flex min-w-0 flex-1 items-center gap-2" onClick={() => {
              navigated.current = true;
              onSelect(child);
            }}>
            <SignalIndicators signals={signals} />
            <span className="min-w-0 truncate">{child.name}</span>
          </PopoverClose>}
          </ModuleReference>
          <DelegationToggle root={root} taskId={taskId} childId={child.id} name={child.name} />
          {moduleId && renderClose(moduleId, child.name)}
        </div>;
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
  const trigger = useRef<HTMLButtonElement>(null);
  const [showReplies, setShowReplies] = useState(false);
  const [forwarding, setForwarding] = useState<boolean | null>();
  const [revision, setRevision] = useState(0);
  function refreshForwarding() {
    setError(undefined);
    setRevision(value => value + 1);
  }
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let current = true;
    void window.workspace.subagentForwarding(root, taskId, childId).then(
      (enabled) => { if (current) setForwarding(enabled); },
      (error: unknown) => { if (current) setError(displayError(error)); },
    );
    return () => { current = false; };
  }, [root, taskId, childId, revision]);

  async function toggleForwarding() {
    if (forwarding == null || saving) return;
    setSaving(true);
    setError(undefined);
    try { setForwarding(await window.workspace.subagentForwarding(root, taskId, childId, !forwarding)); }
    catch (error) { setError(displayError(error)); }
    finally { setSaving(false); }
  }

  return <><Popover onOpenChange={(open) => {
    if (!open) return;
    navigated.current = false;
    if (forwarding === null || error) refreshForwarding();
  }}>
    <PopoverTrigger ref={trigger} aria-label="Parent agent" title={forwarding === false ? 'Parent agent · forwarding off' : 'Parent agent'} className="zone-icon-button">
      {forwarding === false ? <ParentAgentOff /> : <CornerUpLeft aria-hidden />}
    </PopoverTrigger>
    <PopoverContent unstyled aria-label="Parent agent" align="start" sideOffset={4} collisionPadding={8} className="zone-module-picker"
      onCloseAutoFocus={(event) => { if (navigated.current) event.preventDefault(); }}>
      <ModuleReference moduleId={parentModuleId}>
        {(events) => <PopoverClose {...events} className="zone-module-option flex items-center gap-2" onClick={() => {
          navigated.current = true;
          onNavigate();
        }}><CornerUpLeft aria-hidden className="size-3.5 text-muted-foreground" />Go to parent agent</PopoverClose>}
      </ModuleReference>
      <button type="button" className="zone-module-option flex items-center justify-between gap-3 aria-disabled:opacity-50" aria-pressed={forwarding ?? undefined}
        aria-disabled={forwarding == null || saving} onClick={() => void toggleForwarding()}>
        <span className="flex items-center gap-2"><ArrowLeftRight aria-hidden className="size-3.5 text-muted-foreground" />Forward manual exchanges</span>
        <span aria-hidden={forwarding !== null} className="text-muted-foreground">{forwarding === null ? 'Unavailable' : forwarding === undefined ? '—' : forwarding ? 'On' : 'Off'}</span>
      </button>
      <DelegationToggle root={root} taskId={taskId} childId={childId} onReconnect={refreshForwarding} />
      <div className="my-1 border-t border-border" />
      <PopoverClose className="zone-module-option flex items-center gap-2" onClick={() => { navigated.current = true; setShowReplies(true); }}>
        <Send aria-hidden className="size-3.5 text-muted-foreground" />Send to parent…
      </PopoverClose>
      {error && <p role="status" className="max-w-52 px-2 py-1 text-muted-foreground">{error}</p>}
    </PopoverContent>
  </Popover>
  {showReplies && <ParentReplyDialog root={root} taskId={taskId} childId={childId} opener={trigger.current} onClose={() => setShowReplies(false)} />}
  </>;
}
