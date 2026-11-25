import { Button } from '@/ui/shadcn/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/shadcn/popover';
import { RefreshCw, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { JiraSyncStatus } from '../../shared/runtime-status';
import { formatLocalDateTime } from '../../shared/local-date-time';
import { BrandMark } from '../ui/brand-marks';

function summary({ state, issuesFound }: JiraSyncStatus) {
  if (state === 'checking') return 'syncing…';
  if (state === 'not-configured') return 'not configured';
  if (state === 'error') return 'needs attention';
  return issuesFound ? undefined : 'no linked issues';
}

export function JiraSyncMonitor({ root }: { root: string }) {
  const [status, setStatus] = useState<JiraSyncStatus | null>(null);
  useEffect(() => {
    let current = true;
    let received = false;
    const unsubscribe = window.workspace.onJiraSyncUpdate((update) => {
      if (update.kind === 'status' && update.root === root) { received = true; setStatus(update.status); }
    });
    void window.workspace.getJiraSyncStatus(root).then((value) => {
      if (current && !received) setStatus(value);
    }).catch(() => {});
    return () => { current = false; unsubscribe(); };
  }, [root]);
  if (!status) return null;
  const limited = status.retryNotBefore !== null;
  const unavailable = status.state === 'not-configured';
  const label = summary(status);
  return <Popover>
    <PopoverTrigger asChild>
      <Button type="button" variant="compact-ghost" size="status" className="border-0 aria-expanded:bg-transparent aria-expanded:text-muted-foreground hover:aria-expanded:bg-accent hover:aria-expanded:text-foreground"
        aria-label="Jira synchronization" title="Jira synchronization" aria-description={label}>
        <BrandMark brand="jira" />
        <span aria-live="polite" className="empty:sr-only">{label}</span>
        {status.state === 'error' && <TriangleAlert aria-hidden="true" className="size-3.5 text-[var(--warning-indicator)]" />}
      </Button>
    </PopoverTrigger>
    <PopoverContent unstyled side="top" sideOffset={5} align="start" aria-label="Jira sync details" className="status-popover">
      <div className="flex items-center justify-between gap-2 border-b border-border pb-2">
        <h2 className="font-semibold">Jira synchronization</h2>
        <Button type="button" variant="compact-outline" size="status" className="h-[26px] rounded-md px-2.5 text-muted-foreground hover:text-accent-foreground" disabled={status.state === 'checking' || unavailable || limited}
          onClick={() => void window.workspace.refreshJiraSync(root).catch(() => {})}>
          <RefreshCw aria-hidden="true" className="size-3" />Refresh now
        </Button>
      </div>
      {unavailable ? <p className="pt-2 text-muted-foreground">Set up Jira Cloud in the application’s Settings menu to sync status tags.</p> : <>
        <dl className="space-y-1 py-2">
          <div className="flex justify-between gap-3"><dt>Issues checked</dt><dd>{status.issuesChecked} / {status.issuesFound}</dd></div>
          <div className="flex justify-between gap-3"><dt>Tasks updated</dt><dd>{status.tasksUpdated}</dd></div>
          <div className="flex justify-between gap-3"><dt>Last check</dt><dd>{formatLocalDateTime(status.lastCheck)}</dd></div>
          <div className="flex justify-between gap-3"><dt>Last successful sync</dt><dd>{formatLocalDateTime(status.lastSuccess)}</dd></div>
        </dl>
        {status.errors.length > 0 && <ul aria-label="Sync errors" className="max-h-[35vh] overflow-y-auto border-t border-border py-2 text-[var(--warning-foreground)]">
          {status.errors.map((error, index) => <li key={index}>{error}</li>)}
        </ul>}
        <p className="border-t border-border pt-2 text-muted-foreground">{status.state === 'checking' ? 'Checking Jira…' : `Next check: ${formatLocalDateTime(status.nextCheck)}`}</p>
        {limited && <p className="pt-1 text-muted-foreground">Jira requested a pause. The app will retry automatically.</p>}
      </>}
    </PopoverContent>
  </Popover>;
}
