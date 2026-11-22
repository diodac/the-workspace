import * as Tabs from '@radix-ui/react-tabs';
import { Pin, PinOff } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { DragEvent, ReactNode } from 'react';
import type { OpenedWorkspace, TaskSummary } from '../../shared/desktop-api';
import { AgentIndicators, useAgentActivity } from './agent-indicators';
import { useSeenActivity } from './seen-activity';
import { TaskScreen } from './task-screen';
import { TaskTags, useTagRules } from './task-tags';

const dashboard = 'dashboard';
const taskTab = (id: string) => `task:${id}`;

const inMacTitleBar = navigator.userAgent.includes('Macintosh');
const pinsKey = (root: string) => `workspace-pins:${root}`;

function readPins(root: string | undefined): string[] {
  if (!root) return [];
  try {
    const pins: unknown = JSON.parse(localStorage.getItem(pinsKey(root)) ?? '[]');
    return Array.isArray(pins) ? pins.filter((id): id is string => typeof id === 'string') : [];
  } catch { return []; }
}

export function WorkspaceView({ catalog, dashboardActions, dashboardError }: {
  catalog: OpenedWorkspace | null;
  dashboardActions: ReactNode;
  dashboardError: string | null;
}) {
  const [opened, setOpened] = useState<TaskSummary[]>(() => {
    const byId = new Map(catalog?.tasks.map((task) => [task.id, task]));
    return (catalog?.openTabs ?? []).flatMap((id) => byId.get(id) ?? []);
  });
  const [visited, setVisited] = useState<ReadonlySet<string>>(() => new Set());
  const lastWrite = useRef(opened);
  const [tabsWarning, setTabsWarning] = useState(catalog?.tabsWarning);
  useLayoutEffect(() => {
    if (!catalog?.root || lastWrite.current === opened) return;
    lastWrite.current = opened;
    let current = true;
    void window.workspace.saveOpenTabs(catalog.root, opened.map(({ id }) => id)).then(() => {
      if (current) setTabsWarning(undefined);
    }, () => {
      if (current) setTabsWarning('Could not save open task tabs in this workspace.');
    });
    return () => { current = false; };
  }, [catalog?.root, opened]);
  const [pins, setPins] = useState(() => readPins(catalog?.root));
  const pinned = new Set(pins);
  useEffect(() => {
    if (!catalog?.root) return;
    try { localStorage.setItem(pinsKey(catalog.root), JSON.stringify(pins)); } catch { /* Pins remain usable in this window. */ }
  }, [catalog?.root, pins]);
  const [selected, setSelected] = useState(dashboard);
  const [dragged, setDragged] = useState<string>();
  const [drop, setDrop] = useState<{ id: string; after: boolean }>();
  const tabList = useRef<HTMLDivElement>(null);
  const dashboardTab = useRef<HTMLButtonElement>(null);
  const reportedActivity = useAgentActivity(catalog?.root);
  const activities = useSeenActivity(reportedActivity, opened.find((task) => taskTab(task.id) === selected)?.id);
  const tagSettings = useTagRules(catalog?.root);

  function selectTab(tab: string) {
    setSelected(tab);
    if (tab !== dashboard) setVisited((current) => current.has(tab) ? current : new Set([...current, tab]));
  }

  function openTask(task: TaskSummary) {
    setOpened((current) => current.some(({ id }) => id === task.id) ? current : [...current, task]);
    selectTab(taskTab(task.id));
  }

  function moveTab(id: string, target: string, after: boolean) {
    if (id === target) return;
    setOpened((current) => {
      const moved = current.find((task) => task.id === id);
      const rest = current.filter((task) => task.id !== id);
      const index = rest.findIndex((task) => task.id === target);
      if (!moved || index < 0) return current;
      const position = index + Number(after);
      return [...rest.slice(0, position), moved, ...rest.slice(position)];
    });
  }

  function dropAfter(event: DragEvent<HTMLElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    return event.clientX >= bounds.left + bounds.width / 2;
  }

  function clearDrag() { setDragged(undefined); setDrop(undefined); }

  function closeTask(id: string) {
    if (selected === taskTab(id)) {
      setSelected(dashboard);
      dashboardTab.current?.focus();
    } else {
      tabList.current?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')?.focus();
    }
    setOpened((current) => current.filter((task) => task.id !== id));
    setVisited((current) => new Set([...current].filter((tab) => tab !== taskTab(id))));
  }

  return (
    <main className="flex min-h-0 flex-1 flex-col">
      <Tabs.Root value={selected} onValueChange={selectTab} activationMode="manual" className="flex min-h-0 flex-1 flex-col">
        <header className={`window-titlebar ${inMacTitleBar ? 'window-titlebar-mac' : ''}`}>
          <Tabs.List ref={tabList} aria-label="Workspace screens" className="screen-tabs">
            <Tabs.Trigger ref={dashboardTab} value={dashboard} className="screen-tab">The Workspace</Tabs.Trigger>
            {opened.map((task, index) => (
              <div key={task.id} role="presentation" className="task-tab" data-drop={drop?.id === task.id ? (drop.after ? 'after' : 'before') : undefined}
                onDragOver={(event) => {
                  if (!dragged || dragged === task.id) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = 'move';
                  setDrop({ id: task.id, after: dropAfter(event) });
                }} onDragLeave={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDrop((current) => current?.id === task.id ? undefined : current);
                }} onDrop={(event) => {
                  if (!dragged) return;
                  event.preventDefault();
                  moveTab(dragged, task.id, dropAfter(event));
                  clearDrag();
                }}>
                <Tabs.Trigger value={taskTab(task.id)} title={task.id} draggable className="screen-tab flex w-full items-center gap-2 pr-8"
                  onDragStart={(event) => {
                    event.dataTransfer.effectAllowed = 'move';
                    event.dataTransfer.setData('application/x-workspace-tab', task.id);
                    setDragged(task.id);
                  }} onDragEnd={clearDrag} onKeyDown={(event) => {
                  if (event.key === 'Delete') {
                    event.preventDefault();
                    closeTask(task.id);
                  } else if (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
                    event.preventDefault();
                    const after = event.key === 'ArrowRight';
                    const neighbor = opened[index + (after ? 1 : -1)];
                    if (neighbor) moveTab(task.id, neighbor.id, after);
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
          {tagSettings.error && <p role="status" className="mt-3 text-xs text-muted-foreground">Could not load tag styles: {tagSettings.error}</p>}
          {tabsWarning && <p role="status" className="mt-3 text-xs text-muted-foreground">{tabsWarning}</p>}
          {dashboardError && <p role="alert" className="mt-3 text-sm">{dashboardError}</p>}
          {!catalog ? (
            <p className="mt-2 text-sm text-muted-foreground">Select a trusted The Workspace folder to browse its tasks.</p>
          ) : (
            <>
              {catalog.tasks.length === 0 ? <p className="mt-5 text-sm text-muted-foreground">No tasks found.</p> : (
                <ul aria-label="Workspace tasks" className="mt-6 grid grid-cols-[repeat(auto-fill,minmax(min(16rem,100%),1fr))] gap-x-3 gap-y-4">
                  {[...catalog.tasks.filter((task) => pinned.has(task.id)), ...catalog.tasks.filter((task) => !pinned.has(task.id))].map((task) => (
                    <li key={task.id} className="task-card-slot relative min-w-0">
                      <button type="button" title={task.id} onClick={() => openTask(task)} className="task-card h-full">
                        <span className="block px-3 py-2.5 pr-10 font-semibold [overflow-wrap:anywhere]">{task.title || task.id}</span>
                        {(task.tags.length > 0 || task.archived || activities.has(task.id)) && <span className="task-card-tags">
                          {task.archived && <span className="task-tag">Archived</span>}
                          <TaskTags tags={task.tags} rules={tagSettings.rules} />
                          {activities.has(task.id) && <AgentIndicators activity={activities.get(task.id)!} />}
                        </span>}
                      </button>
                      <button type="button" className="pin-task" data-pinned={pinned.has(task.id)}
                        aria-label={`${pinned.has(task.id) ? 'Unpin' : 'Pin'} task: ${task.title || task.id}`}
                        title={pinned.has(task.id) ? 'Unpin task' : 'Pin task'}
                        onClick={() => setPins((current) => current.includes(task.id) ? current.filter((id) => id !== task.id) : [...current, task.id])}>
                        {pinned.has(task.id) ? <PinOff aria-hidden="true" className="size-3.5" /> : <Pin aria-hidden="true" className="size-3.5" />}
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
            {visited.has(taskTab(task.id)) && <TaskScreen root={catalog.root} task={task} active={selected === taskTab(task.id)} />}
          </Tabs.Content>
        ))}
      </Tabs.Root>
    </main>
  );
}
