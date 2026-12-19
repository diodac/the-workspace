import { useContext, useEffect, useState } from 'react';
import type { RecentPiConversation, TaskSummary } from '../../shared/desktop-api';
import { formatLocalDateTime } from '../../shared/local-date-time';
import { WorkspaceLinkNavigation } from '../workspace-link-navigation';
import { taskConversations } from './task-tree';
import { displayError } from './display-error';

export function RecentPiMenu({ root, taskId, tasks, close }: {
  root: string; taskId: string; tasks: ReadonlyMap<string, TaskSummary>; close(): void;
}) {
  const navigate = useContext(WorkspaceLinkNavigation);
  const [rows, setRows] = useState<RecentPiConversation[]>();
  const [error, setError] = useState<string>();
  const [opening, setOpening] = useState<string>();
  useEffect(() => {
    let active = true;
    void window.workspace.recentPiConversations(root).then(entries => {
      if (active) setRows(entries);
    }, reason => { if (active) setError(displayError(reason)); });
    return () => { active = false; };
  }, [root]);

  const { latest, recent } = taskConversations(tasks, taskId, rows ?? []);
  async function open(href: string) {
    if (!navigate || opening) return;
    setOpening(href);
    setError(undefined);
    try { await navigate(href); close(); }
    catch (reason) { setError(displayError(reason)); setOpening(undefined); }
  }
  function entry(row: RecentPiConversation) {
    const task = tasks.get(row.taskId);
    return <button type="button" className="zone-module-option block w-full min-w-0 disabled:opacity-60" key={row.href}
      disabled={!!opening} title={`${row.taskId} · ${row.title}`} onClick={() => void open(row.href)}>
      <span className="flex items-baseline gap-2">
        <span className="truncate font-medium">{opening === row.href ? 'Opening…' : row === latest ? 'Resume last Pi session' : task?.title || row.taskId}</span>
        <time className="ml-auto shrink-0 text-[11px] text-muted-foreground">{formatLocalDateTime(row.updatedAt)}</time>
      </span>
      <span className="block truncate text-muted-foreground">{row.title}</span>
    </button>;
  }
  return <section aria-label="Recent Pi sessions" className="mt-1 w-[min(22rem,var(--radix-popover-content-available-width))] border-t border-border pt-1">
    {error && <p role="alert" className="px-2 py-1 text-destructive">{error}</p>}
    {latest && entry(latest)}
    {!!recent.length && <>
      <h3 className="px-2 py-1 text-xs text-muted-foreground">Recent Pi sessions · task and subtasks</h3>
      <div className="max-h-48 overflow-y-auto">{recent.map(entry)}</div>
    </>}
    {!error && !latest && !recent.length && <p className="px-2 py-1 text-muted-foreground">{rows ? 'No recent Pi sessions' : 'Loading Pi sessions…'}</p>}
  </section>;
}
