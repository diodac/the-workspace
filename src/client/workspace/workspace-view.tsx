import * as Tabs from '@radix-ui/react-tabs';
import { useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { TaskSummary, WorkspaceCatalog } from '../../shared/desktop-api';
import { AgentIndicators, useAgentActivity } from './agent-indicators';
import { TaskScreen } from './task-screen';

const dashboard = 'dashboard';
const taskTab = (id: string) => `task:${id}`;

const inMacTitleBar = navigator.userAgent.includes('Macintosh');

export function WorkspaceView({ catalog, dashboardActions, dashboardError }: {
  catalog: WorkspaceCatalog | null;
  dashboardActions: ReactNode;
  dashboardError: string | null;
}) {
  const [opened, setOpened] = useState<TaskSummary[]>([]);
  const [selected, setSelected] = useState(dashboard);
  const tabList = useRef<HTMLDivElement>(null);
  const dashboardTab = useRef<HTMLButtonElement>(null);
  const activities = useAgentActivity(catalog?.root);

  function openTask(task: TaskSummary) {
    setOpened((current) => current.some(({ id }) => id === task.id) ? current : [...current, task]);
    setSelected(taskTab(task.id));
  }

  function closeTask(id: string) {
    if (selected === taskTab(id)) {
      setSelected(dashboard);
      dashboardTab.current?.focus();
    } else {
      tabList.current?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')?.focus();
    }
    setOpened((current) => current.filter((task) => task.id !== id));
  }

  return (
    <main className="flex min-h-0 flex-1 flex-col">
      <Tabs.Root value={selected} onValueChange={setSelected} activationMode="manual" className="flex min-h-0 flex-1 flex-col">
        <header className={`window-titlebar ${inMacTitleBar ? 'window-titlebar-mac' : ''}`}>
          <Tabs.List ref={tabList} aria-label="Workspace screens" className="screen-tabs">
            <Tabs.Trigger ref={dashboardTab} value={dashboard} className="screen-tab">The Workspace</Tabs.Trigger>
            {opened.map((task) => (
              <div key={task.id} role="presentation" className="task-tab">
                <Tabs.Trigger value={taskTab(task.id)} title={task.id} className="screen-tab flex w-full items-center gap-2 pr-8" onKeyDown={(event) => {
                  if (event.key === 'Delete') {
                    event.preventDefault();
                    closeTask(task.id);
                  }
                }}>
                  <span className="min-w-0 truncate">{task.title || task.id}</span>
                  {activities.has(task.id) && <AgentIndicators activity={activities.get(task.id)!} compact />}
                </Tabs.Trigger>
                <button type="button" className="close-task-tab" aria-label={`Close tab: ${task.title || task.id}`} onClick={() => closeTask(task.id)}>
                  <span aria-hidden="true">×</span>
                </button>
              </div>
            ))}
          </Tabs.List>
        </header>
        <Tabs.Content value={dashboard} className="min-h-0 flex-1 overflow-y-auto px-5 py-6 sm:px-7">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="min-w-0">
              {catalog && <p className="mb-1 font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{catalog.root}</p>}
              <h1 className="dashboard-heading">{catalog ? 'Tasks' : 'Open an existing workspace'}</h1>
            </div>
            {dashboardActions}
          </div>
          {dashboardError && <p role="alert" className="mt-3 text-sm">{dashboardError}</p>}
          {!catalog ? (
            <p className="mt-2 text-sm text-muted-foreground">Select a trusted The Workspace folder to browse its tasks.</p>
          ) : (
            <>
              {catalog.tasks.length === 0 ? <p className="mt-5 text-sm text-muted-foreground">No tasks found.</p> : (
                <ul aria-label="Workspace tasks" className="mt-6 grid grid-cols-[repeat(auto-fill,minmax(min(16rem,100%),1fr))] gap-x-3 gap-y-4">
                  {catalog.tasks.map((task) => (
                    <li key={task.id} className="min-w-0">
                      <button type="button" title={task.id} onClick={() => openTask(task)} className="task-card h-full">
                        <span className="block px-3 py-2.5 font-semibold [overflow-wrap:anywhere]">{task.title || task.id}</span>
                        {(task.tags.length > 0 || task.archived || activities.has(task.id)) && <span className="task-card-tags">
                          {task.archived && <span className="task-tag">Archived</span>}
                          {task.tags.map((tag) => <span key={tag} className="task-tag">{tag}</span>)}
                          {activities.has(task.id) && <AgentIndicators activity={activities.get(task.id)!} />}
                        </span>}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </Tabs.Content>
        {catalog && opened.map((task) => (
          <Tabs.Content key={task.id} value={taskTab(task.id)} forceMount className="flex min-h-0 flex-1 p-2 data-[state=inactive]:hidden">
            <TaskScreen root={catalog.root} task={task} active={selected === taskTab(task.id)} />
          </Tabs.Content>
        ))}
      </Tabs.Root>
    </main>
  );
}
