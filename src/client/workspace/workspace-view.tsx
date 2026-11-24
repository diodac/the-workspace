import * as Tabs from '@radix-ui/react-tabs';
import { LayoutDashboard, Plus, Search } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import type { OpenedWorkspace, SessionActivity, TaskSummary } from '../../shared/desktop-api';
import { useSeenActivity } from './seen-activity';
import { AgentIndicators, useAgentActivity } from './agent-indicators';
import { JiraToolbar, TagEditor } from './task-metadata';
import { TaskScreen } from './task-screen';
import { DashboardCard } from './dashboard-card';
import { useWorkspaceSettings } from './use-workspace-settings';
import { ScreenTabs } from '../layout/screen-tabs';
import { screenTabKey } from '../../shared/screen-tabs';
import type { OpenTab } from '../../shared/screen-tabs';
import { GeneralScreen, forgetGeneralLayout } from './general-screen';
import { TabNameDialog } from '../ui/tab-name-dialog';

const dashboard = 'dashboard';
type NameEditor = { kind: 'create' } | Extract<OpenTab, { kind: 'general' }>;

const pinsKey = (root: string) => `workspace-pins:${root}`;

function readPins(root: string | undefined): string[] {
  if (!root) return [];
  try {
    const pins: unknown = JSON.parse(localStorage.getItem(pinsKey(root)) ?? '[]');
    return Array.isArray(pins) ? pins.filter((id): id is string => typeof id === 'string') : [];
  } catch { return []; }
}

function ScreenActivityIndicators({ agents }: { agents?: readonly SessionActivity[] }) {
  if (!agents?.length) return null;
  const activities = agents.map(({ activity }) => activity);
  const live = activities.filter(({ state }) => state !== 'exited');
  return <AgentIndicators activities={live.length ? live : activities} hideRedundantIdle />;
}

export function WorkspaceView({ catalog, dashboardActions, dashboardError, onTagsChanged }: {
  catalog: OpenedWorkspace | null;
  onTagsChanged(root: string, id: string, tags: string[]): void;
  dashboardActions: ReactNode;
  dashboardError: string | null;
}) {
  const tasks = useMemo(() => new Map(catalog?.tasks.map((task) => [task.id, task])), [catalog?.tasks]);
  const [opened, setOpened] = useState<OpenTab[]>(() => (catalog?.openTabs ?? []).filter((tab) => tab.kind === 'general' || tasks.has(tab.id)));
  const dashboardTasks = useMemo(() => catalog?.tasks.filter(task => !task.archived) ?? [], [catalog?.tasks]);
  const [selected, setSelected] = useState(() => {
    const key = catalog?.selectedTab;
    return key && opened.some((tab) => screenTabKey(tab) === key) ? key : dashboard;
  });
  const [visited, setVisited] = useState<ReadonlySet<string>>(() => new Set(selected === dashboard ? [] : [selected]));
  const selectedTab = opened.find((tab) => screenTabKey(tab) === selected);
  const selectedKey = selectedTab ? selected : null;
  const lastWrite = useRef({ opened, selectedKey });
  const [tabsWarning, setTabsWarning] = useState(catalog?.tabsWarning);
  const [nameEditor, setNameEditor] = useState<NameEditor>();
  useLayoutEffect(() => {
    if (!catalog?.root || (lastWrite.current.opened === opened && lastWrite.current.selectedKey === selectedKey)) return;
    lastWrite.current = { opened, selectedKey };
    let current = true;
    void window.workspace.saveOpenTabs(catalog.root, opened, selectedKey).then(() => {
      if (current) setTabsWarning(undefined);
    }, () => {
      if (current) setTabsWarning('Could not save open tabs in this workspace.');
    });
    return () => { current = false; };
  }, [catalog?.root, opened, selectedKey]);
  const [pins, setPins] = useState(() => readPins(catalog?.root));
  const pinned = new Set(pins);
  useEffect(() => {
    if (!catalog?.root) return;
    try { localStorage.setItem(pinsKey(catalog.root), JSON.stringify(pins)); } catch { /* Pins remain usable in this window. */ }
  }, [catalog?.root, pins]);
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = dashboardTasks.filter((task) => {
    const text = [task.title, task.id, ...task.tags].join(' ').toLowerCase();
    return terms.every((term) => text.includes(term));
  });
  useEffect(() => {
    if (selected !== dashboard || !dashboardTasks.length) return;
    function focusSearch(event: KeyboardEvent) {
      if (event.defaultPrevented || event.key.toLowerCase() !== 'f' || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      event.preventDefault();
      search.current?.select();
      search.current?.focus();
    }
    window.addEventListener('keydown', focusSearch);
    return () => window.removeEventListener('keydown', focusSearch);
  }, [selected, dashboardTasks.length]);
  const reported = useAgentActivity(catalog?.root);
  const { activity, acknowledge } = useSeenActivity(catalog?.root, reported);
  const settings = useWorkspaceSettings(catalog?.root);

  function selectTab(tab: string) {
    setSelected(tab);
    if (tab !== dashboard) setVisited((current) => current.has(tab) ? current : new Set([...current, tab]));
  }

  function openTab(tab: OpenTab) {
    const key = screenTabKey(tab);
    setOpened((current) => current.some((entry) => screenTabKey(entry) === key) ? current : [...current, tab]);
    selectTab(key);
  }

  function openTask(task: TaskSummary) { openTab({ kind: 'task', id: task.id }); }

  function moveTab(key: string, target: string, after: boolean) {
    if (key === target) return;
    setOpened((current) => {
      const moved = current.find((tab) => screenTabKey(tab) === key);
      const rest = current.filter((tab) => screenTabKey(tab) !== key);
      const index = rest.findIndex((tab) => screenTabKey(tab) === target);
      if (!moved || index < 0) return current;
      const position = index + Number(after);
      return [...rest.slice(0, position), moved, ...rest.slice(position)];
    });
  }

  function closeTab(key: string) {
    const tab = opened.find((entry) => screenTabKey(entry) === key);
    if (tab?.kind === 'general' && catalog?.root) forgetGeneralLayout(catalog.root, tab.id);
    if (selected === key) setSelected(dashboard);
    setOpened((current) => current.filter((tab) => screenTabKey(tab) !== key));
    setVisited((current) => new Set([...current].filter((tab) => tab !== key)));
  }

  async function showGeneralTabMenu(tab: Extract<OpenTab, { kind: 'general' }>, x: number, y: number) {
    if (!catalog) return;
    try {
      if (await window.workspace.showTabMenu(catalog.root, x, y) === 'rename') setNameEditor(tab);
    } catch { /* A workspace change may invalidate the menu. */ }
  }

  function saveName(title: string) {
    if (nameEditor?.kind === 'create') openTab({ kind: 'general', id: crypto.randomUUID(), title });
    else if (nameEditor) setOpened((current) => current.map((tab) => tab.kind === 'general' && tab.id === nameEditor.id ? { ...tab, title } : tab));
    setNameEditor(undefined);
  }

  return (
    <main className="flex min-h-0 flex-1 flex-col" style={{ '--markdown-text-width': `${settings.markdownTextWidthCh}ch` } as CSSProperties}>
      <ScreenTabs home={{ key: dashboard, label: 'The Workspace', tooltip: 'Dashboard', icon: <LayoutDashboard aria-hidden="true" className="size-4" /> }}
        selected={selected} select={selectTab} close={closeTab} move={moveTab}
        tabs={opened.map((tab) => {
          const key = screenTabKey(tab);
          const indicator = <ScreenActivityIndicators agents={activity.get(key)} />;
          return tab.kind === 'general'
            ? { key, indicator, title: tab.title, onContextMenu: (x, y) => void showGeneralTabMenu(tab, x, y) }
            : { key, indicator, title: tasks.get(tab.id)?.title || tab.id, tooltip: tab.id };
        })}
        actions={catalog && <button type="button" className="screen-tab inline-flex items-center px-3" title="New general tab" aria-label="New general tab"
          onClick={() => setNameEditor({ kind: 'create' })}><Plus aria-hidden="true" className="size-4" /></button>}>
        <Tabs.Content value={dashboard} className="min-h-0 flex-1 overflow-y-auto px-5 py-6 sm:px-7">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="min-w-0">
              {catalog && <p className="mb-1 font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{catalog.root}</p>}
              <h1 className="dashboard-heading">{catalog ? 'Tasks' : 'Open an existing workspace'}</h1>
            </div>
            {dashboardActions}
          </div>
          {settings.fileError && <p role="status" className="mt-3 text-xs text-muted-foreground">Could not load workspace settings: {settings.fileError}</p>}
          {settings.tagError && <p role="status" className="mt-3 text-xs text-muted-foreground">Could not load tag styles: {settings.tagError}</p>}
          {settings.appErrors?.map((error) => <p key={error} role="status" className="mt-3 text-xs text-muted-foreground">{error}</p>)}
          {tabsWarning && <p role="status" className="mt-3 text-xs text-muted-foreground">{tabsWarning}</p>}
          {dashboardError && <p role="alert" className="mt-3 text-sm">{dashboardError}</p>}
          {!catalog ? (
            <p className="mt-2 text-sm text-muted-foreground">Select a trusted The Workspace folder to browse its tasks.</p>
          ) : (
            <>
              {dashboardTasks.length > 0 && <div className="mt-5 flex flex-wrap items-center gap-3">
                <label className="flex w-full max-w-sm items-center gap-2 rounded-md border border-border px-2.5 focus-within:border-ring">
                  <Search aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                  <input type="search" aria-label="Find tasks" placeholder="Find by name, ID or tag" ref={search} value={query}
                    className="w-full min-w-0 py-1.5 text-sm outline-none"
                    onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => {
                      if (event.key === 'Escape') { event.preventDefault(); setQuery(''); }
                      if (event.key === 'Enter' && matches.length === 1) { event.preventDefault(); openTask(matches[0]); }
                    }} />
                </label>
                {terms.length > 0 && <span role="status" className="text-xs text-muted-foreground">{matches.length} of {dashboardTasks.length} tasks</span>}
              </div>}
              {matches.length === 0 ? <p className="mt-5 text-sm text-muted-foreground">{terms.length ? 'No matching tasks.' : 'No active tasks.'}</p> : (
                <ul aria-label="Workspace tasks" className="mt-6 grid grid-cols-[repeat(auto-fill,minmax(min(21rem,100%),1fr))] gap-4">
                  {matches.sort((a, b) => Number(pinned.has(b.id)) - Number(pinned.has(a.id))).map(task => <DashboardCard
                    key={task.id} task={task} rules={settings.tagRules} agents={activity.get(screenTabKey({ kind: 'task', id: task.id }))}
                    pinned={pinned.has(task.id)} open={() => openTask(task)}
                    togglePin={() => setPins(current => current.includes(task.id) ? current.filter(id => id !== task.id) : [...current, task.id])} />)}
                </ul>
              )}
            </>
          )}
        </Tabs.Content>
        {catalog && opened.map((tab) => {
          const key = screenTabKey(tab);
          const active = selected === key;
          const task = tab.kind === 'task' ? tasks.get(tab.id) : undefined;
          return <Tabs.Content key={key} value={key} forceMount className="flex min-h-0 flex-1 flex-col gap-2 p-2 data-[state=inactive]:hidden">
            {task && <div className="flex items-center gap-1 px-1">
              <TagEditor task={task} rules={settings.tagRules} update={async (action, tag) => {
                const tags = await window.workspace.updateTag(catalog.root, task.id, action, tag);
                onTagsChanged(catalog.root, task.id, tags);
              }} />
              <JiraToolbar links={task.jiraLinks ?? []} />
            </div>}
            {visited.has(key) && (task ? <TaskScreen key={String(task.archived)} root={catalog.root} task={task} active={active}
              agents={activity.get(key)} onCompletionsSeen={acknowledge} piScrollSensitivity={settings.piScrollSensitivity} />
              : tab.kind === 'general' ? <GeneralScreen root={catalog.root} id={tab.id} active={active}
                agents={activity.get(key)} onCompletionsSeen={acknowledge} piScrollSensitivity={settings.piScrollSensitivity} />
                : <p role="status" className="p-4 text-sm text-muted-foreground">This task no longer exists in the workspace.</p>)}
          </Tabs.Content>;
        })}
      </ScreenTabs>
      {nameEditor && <TabNameDialog title={nameEditor.kind === 'general' ? nameEditor.title : undefined}
        onSave={saveName} onCancel={() => setNameEditor(undefined)} />}
    </main>
  );
}
