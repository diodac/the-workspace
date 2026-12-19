import { ChevronRight } from 'lucide-react';
import { useContext, useEffect, useState } from 'react';
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/shadcn/popover';
import type { RecentPiConversation, TaskSummary } from '../../shared/desktop-api';
import { formatLocalDateTime } from '../../shared/local-date-time';
import { WorkspaceLinkNavigation } from '../workspace-link-navigation';
import { resumableTasks } from './task-tree';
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

  const options = resumableTasks(tasks, taskId, rows ?? []);
  async function open(href: string) {
    if (!navigate || opening) return;
    setOpening(href);
    setError(undefined);
    try { await navigate(href); close(); }
    catch (reason) { setError(displayError(reason)); setOpening(undefined); }
  }
  return <Popover>
    <PopoverTrigger className="zone-module-option flex items-center justify-between gap-2">
      Resume Pi <ChevronRight aria-hidden className="size-3.5" />
    </PopoverTrigger>
    <PopoverContent unstyled aria-label="Resume Pi" side="right" align="start" collisionPadding={8}
      className="zone-module-picker w-[min(23rem,var(--radix-popover-content-available-width))] max-h-[min(26rem,var(--radix-popover-content-available-height))] overflow-y-auto">
      {error && <p role="alert" className="px-2 py-1 text-destructive">{error}</p>}
      {!error && !options.length && <p className="px-2 py-1 text-muted-foreground">{rows ? 'No saved Pi sessions in this task or its subtasks' : 'Loading tasks…'}</p>}
      {options.map(({ task, session, depth }) => <button key={task.id} type="button" disabled={!!opening}
        className="zone-module-option min-w-0 disabled:opacity-60" style={{ paddingLeft: 8 + Math.min(depth, 8) * 14 }}
        title={`${task.id} · ${session.title}`} onClick={() => void open(session.href)}>
        <span className="block truncate font-medium">{task.title || task.id}</span>
        <span className="block truncate text-[11px] text-muted-foreground">
          {opening === session.href ? 'Opening…' : `${depth ? task.id : 'Current task'} · ${formatLocalDateTime(session.updatedAt)}`}
        </span>
      </button>)}
    </PopoverContent>
  </Popover>;
}
