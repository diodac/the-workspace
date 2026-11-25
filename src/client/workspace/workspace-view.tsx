import { Inbox, LayoutDashboard, Plus } from 'lucide-react';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type { OpenedWorkspace, SessionActivity, WorkspaceCatalog } from '../../shared/desktop-api';
import { TaskLinkNavigation } from '../task-link-navigation';
import { useSeenActivity } from './seen-activity';
import { AgentIndicators, useAgentActivity } from './agent-indicators';
import { JiraToolbar, TagEditor } from './task-metadata';
import { TaskScreen } from './task-screen';
import { DashboardScreen } from './dashboard-screen';
import { useWorkspaceSettings } from './use-workspace-settings';
import { ScreenTabs } from '../layout/screen-tabs';
import { screenTabKey } from '../../shared/screen-tabs';
import type { OpenTab } from '../../shared/screen-tabs';
import { GeneralScreen, forgetGeneralLayout } from './general-screen';
import { Button } from '../ui/shadcn/button';
import { TabsContent } from '../ui/shadcn/tabs';
import { TabNameDialog } from '../ui/tab-name-dialog';
import { TitlebarShortcut } from '../ui/titlebar-shortcut';
import { usePiAlerts } from './pi-alerts';
import type { PiSourceNavigation } from './pi-source';
import type { InboxRef } from '../../shared/inbox';
import { InboxContext, useInboxSnapshot } from './inbox';

function InboxWithDocuments() {
  return <svg data-inbox-documents width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M5.5 5 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-2-4" />
    <path d="M10.5 2.5h6a1.5 1.5 0 0 1 1.5 1.5v6M7.5 12V6a1 1 0 0 1 1-1h5l2 2v5" />
    <path d="M22 12h-6l-2 3h-4l-2-3H2" />
  </svg>;
}

const dashboardId = 'dashboard';
const dashboardTab = { kind: 'dashboard', id: dashboardId } as const;
type NameEditor = { kind: 'create' } | Extract<OpenTab, { kind: 'general' }>;

function ScreenActivityIndicators({ agents }: { agents?: readonly SessionActivity[] }) {
  if (!agents?.length) return null;
  const activities = agents.map(({ activity }) => activity);
  const live = activities.filter(({ state }) => state !== 'exited');
  return <AgentIndicators activities={live.length ? live : activities} hideRedundantIdle />;
}

export function WorkspaceView({ catalog, dashboardError, onTagsChanged, refreshCatalog }: {
  catalog: OpenedWorkspace | null;
  refreshCatalog(): Promise<WorkspaceCatalog | undefined>;
  onTagsChanged(root: string, id: string, tags: string[]): void;
  dashboardError: string | null;
}) {
  const tasks = useMemo(() => new Map(catalog?.tasks.map((task) => [task.id, task])), [catalog?.tasks]);
  const [opened, setOpened] = useState<OpenTab[]>(() => (catalog?.openTabs ?? []).filter((tab) => tab.kind === 'general' || tasks.has(tab.id)));
  const [selected, setSelected] = useState(() => {
    const key = catalog?.selectedTab;
    return key && opened.some((tab) => screenTabKey(tab) === key) ? key : dashboardId;
  });
  const [visited, setVisited] = useState<ReadonlySet<string>>(() => new Set([selected]));
  const screens = [dashboardTab, ...opened].map((tab) => ({ tab, key: tab.kind === 'dashboard' ? tab.id : screenTabKey(tab) }));
  const selectedKey = selected === dashboardId ? null : selected;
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
  const reported = useAgentActivity(catalog?.root);
  const { activity, acknowledge } = useSeenActivity(catalog?.root, reported);
  const settings = useWorkspaceSettings(catalog?.root);

  const navigation = useRef(0);
  const [piDestination, setPiDestination] = useState<PiSourceNavigation>();
  const [inboxRequest, setInboxRequest] = useState(0);
  // Keep the navigation context stable when the catalog changes, so Markdown views keep their state.
  const currentTasks = useRef(tasks);
  useLayoutEffect(() => { currentTasks.current = tasks; }, [tasks]);
  const selectTab = useCallback((tab: string) => {
    navigation.current++;
    setSelected(tab);
    setVisited((current) => current.has(tab) ? current : new Set([...current, tab]));
  }, []);

  const openTab = useCallback((tab: OpenTab) => {
    const key = screenTabKey(tab);
    setOpened((current) => current.some((entry) => screenTabKey(entry) === key) ? current : [...current, tab]);
    selectTab(key);
  }, [selectTab]);

  function openTask(id: string) { openTab({ kind: 'task', id }); }

  const root = catalog?.root;
  const inboxState = useInboxSnapshot(root);
  const needsAttention = inboxState.snapshot?.items.filter(item => item.disposition.kind === 'active').length ?? 0;
  const openLinkedTask = useCallback(async (id: string, signal?: AbortSignal) => {
    const request = ++navigation.current;
    const cancelled = () => signal?.aborted || request !== navigation.current;
    if (!root || cancelled()) return;
    if (!currentTasks.current.has(id)) {
      const refreshed = await refreshCatalog();
      if (cancelled() || !refreshed || refreshed.root !== root) return;
      if (!refreshed.tasks.some((task) => task.id === id)) throw new Error(`Task “${id}” was not found in this workspace.`);
    }
    openTab({ kind: 'task', id });
  }, [openTab, refreshCatalog, root]);

  const alerts = usePiAlerts(root, async (id) => {
    if (!root) return;
    const request = ++navigation.current;
    const result = await window.workspace.openPiAlert(root, id);
    if (request !== navigation.current) return;
    const { context } = result.alert.source;
    if (context.kind === 'workspace') {
      if (!result.live) return 'The Pi session that sent this alert is no longer available.';
      const tab = opened.find(entry => entry.kind === 'general' && entry.id === context.id);
      setPiDestination({ source: result.alert.source, target: { kind: 'alert-source', key: id }, live: true });
      openTab(tab ?? { kind: 'general', id: context.id, title: 'Recovered Pi' });
      return;
    }
    const task = currentTasks.current.get(context.id) ?? (await refreshCatalog())?.tasks.find(task => task.id === context.id);
    if (request !== navigation.current) return;
    if (!task) return `The task “${context.id}” is no longer available.`;
    const live = result.live && !task.archived && !task.error;
    setPiDestination({ source: result.alert.source, target: { kind: 'alert-source', key: id }, live });
    openTask(task.id);
    if (!live) return 'The Pi session that sent this alert is no longer available. Opened its task instead.';
  });
  const piFor = (kind: 'task' | 'workspace', id: string) => {
    const context = piDestination?.source.context;
    return context?.kind === kind && context.id === id ? piDestination : undefined;
  };

  async function openCase(ref: InboxRef) {
    if (!root) return;
    const request = ++navigation.current;
    const result = await window.workspace.openInboxItem(root, ref);
    if (request !== navigation.current) return;
    if (result.kind === 'web') return window.workspace.openWebLink(result.url);
    const { source } = result;
    const { context } = source;
    if (context.kind === 'workspace') {
      const tab = opened.find(entry => entry.kind === 'general' && entry.id === context.id);
      setPiDestination({ source, target: { kind: 'inbox-source', ...ref }, live: true });
      openTab(tab ?? { kind: 'general', id: context.id, title: 'Recovered Pi' });
      return;
    }
    const task = currentTasks.current.get(context.id) ?? (await refreshCatalog())?.tasks.find(task => task.id === context.id);
    if (request !== navigation.current) return;
    if (!task || task.archived || task.error) throw new Error('The task for this Pi session is no longer available.');
    setPiDestination({ source, target: { kind: 'inbox-source', ...ref }, live: true });
    openTask(task.id);
  }

  function openInbox() {
    setInboxRequest(current => current + 1);
    selectTab(dashboardId);
  }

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
    if (!tab) return;
    if (piFor(tab.kind === 'general' ? 'workspace' : 'task', tab.id)) setPiDestination(undefined);
    if (tab.kind === 'general' && catalog?.root) forgetGeneralLayout(catalog.root, tab.id);
    if (selected === key) selectTab(dashboardId);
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

  const inboxCountLabel = needsAttention === 1 ? '1 case needs attention' : `${needsAttention} cases need attention`;
  return <TaskLinkNavigation value={root ? openLinkedTask : null}>
    <InboxContext value={{ root, ...inboxState, taskTitles: tasks, open: openCase }}><main className="flex min-h-0 flex-1 flex-col" style={{ '--markdown-text-width': `${settings.markdownTextWidthCh}ch` } as CSSProperties}>
      <ScreenTabs selected={selected} select={selectTab} close={closeTab} move={moveTab} toolbar={<div className="mb-1 ml-auto flex shrink-0 items-center gap-1">
        {root && <TitlebarShortcut count={needsAttention} aria-label="Open Inbox" aria-description={inboxCountLabel} title={needsAttention ? `Open Inbox · ${inboxCountLabel}` : 'Open Inbox'} onClick={openInbox}>
          {needsAttention > 0 ? <InboxWithDocuments /> : <Inbox size={16} strokeWidth={1.8} aria-hidden="true" />}
        </TitlebarShortcut>}
        {alerts.bell}
      </div>} afterHeader={alerts.content}
        tabs={screens.map(({ tab, key }) => {
          if (tab.kind === 'dashboard') return { key, title: 'The Workspace', tooltip: 'Dashboard', pinned: true,
            icon: <LayoutDashboard aria-hidden="true" className="size-4" /> };
          const indicator = <ScreenActivityIndicators agents={activity.get(key)} />;
          return tab.kind === 'general'
            ? { key, indicator, title: tab.title, onContextMenu: (x, y) => void showGeneralTabMenu(tab, x, y) }
            : { key, indicator, title: tasks.get(tab.id)?.title || tab.id, tooltip: tab.id };
        })}
        actions={catalog && <Button type="button" variant="compact-ghost" size="icon-sm" title="New general tab" aria-label="New general tab"
          className="screen-tab h-auto w-auto rounded-none rounded-t-md px-3 pt-[9px] pb-1.5 text-xs hover:text-accent-foreground focus-visible:border-transparent focus-visible:ring-0 focus-visible:outline-2 focus-visible:outline-solid active:not-aria-[haspopup]:translate-y-0"
          onClick={() => setNameEditor({ kind: 'create' })}><Plus aria-hidden="true" className="size-4" /></Button>}>
        {screens.map(({ tab, key }) => {
          const active = selected === key;
          const task = tab.kind === 'task' ? tasks.get(tab.id) : undefined;
          return <TabsContent unstyled key={key} value={key} forceMount className="flex min-h-0 flex-1 flex-col gap-2 p-2 data-[state=inactive]:hidden">
            {tab.kind === 'dashboard' ? <>
              {settings.fileError && <p role="status" className="px-2 text-xs text-muted-foreground">Could not load workspace settings: {settings.fileError}</p>}
              {settings.tagError && <p role="status" className="px-2 text-xs text-muted-foreground">Could not load tag styles: {settings.tagError}</p>}
              {settings.appErrors?.map((error) => <p key={error} role="status" className="px-2 text-xs text-muted-foreground">{error}</p>)}
              {tabsWarning && <p role="status" className="px-2 text-xs text-muted-foreground">{tabsWarning}</p>}
              {dashboardError && <p role="alert" className="px-2 text-sm">{dashboardError}</p>}
              {!catalog && <div className="p-4">
                <h1 className="dashboard-heading">Open an existing workspace</h1>
                <p className="mt-2 text-sm text-muted-foreground">Choose <strong>File → Open Workspace…</strong> and select a trusted The Workspace folder.</p>
              </div>}
              {catalog && visited.has(key) && <DashboardScreen root={catalog.root} tasks={catalog.tasks} rules={settings.tagRules}
                activity={activity} openTask={openTask} active={active} inboxRequest={inboxRequest} />}
            </> : catalog && <>
              {task && <div className="flex items-center gap-1 px-1">
                <TagEditor task={task} rules={settings.tagRules} update={async (action, tag) => {
                  const tags = await window.workspace.updateTag(catalog.root, task.id, action, tag);
                  onTagsChanged(catalog.root, task.id, tags);
                }} />
                <JiraToolbar links={task.jiraLinks ?? []} />
              </div>}
              {visited.has(key) && (task ? <TaskScreen key={String(task.archived)} root={catalog.root} task={task} active={active} piNavigation={piFor('task', task.id)}
                agents={activity.get(key)} onCompletionsSeen={acknowledge} piScrollSensitivity={settings.piScrollSensitivity} />
                : tab.kind === 'general' ? <GeneralScreen root={catalog.root} id={tab.id} active={active} piNavigation={piFor('workspace', tab.id)}
                  agents={activity.get(key)} onCompletionsSeen={acknowledge} piScrollSensitivity={settings.piScrollSensitivity} />
                  : <p role="status" className="p-4 text-sm text-muted-foreground">This task no longer exists in the workspace.</p>)}
            </>}
          </TabsContent>;
        })}
      </ScreenTabs>
      {nameEditor && <TabNameDialog title={nameEditor.kind === 'general' ? nameEditor.title : undefined}
        onSave={saveName} onCancel={() => setNameEditor(undefined)} />}
    </main></InboxContext>
  </TaskLinkNavigation>;
}
