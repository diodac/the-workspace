import { LayoutDashboard, Plus } from 'lucide-react';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type { OpenedWorkspace, WorkspaceCatalog } from '../../shared/desktop-api';
import type { BrowserPlacementRequest } from '../../shared/browser';
import type { CanvasOpenRequest } from '../../shared/canvas-inspection';
import { WorkspaceLinkNavigation } from '../workspace-link-navigation';
import { parseWorkspaceNavigationLink } from '../../shared/workspace-links';
import { useSeenActivity } from './seen-activity';
import { screenAgentSignals, useAgentActivity } from './agent-activity';
import { JiraToolbar, TagEditor } from './task-metadata';
import { TaskScreen } from './task-screen';
import { piHostTask, type StartedPi } from './task-layout';
import { CanvasFileNavigation, canvasFileTarget } from './canvas-file-navigation';
import { DashboardScreen } from './dashboard-screen';
import { useWorkspaceSettings } from './use-workspace-settings';
import { ScreenTabs } from '../layout/screen-tabs';
import { dashboardTabKey as dashboardId, screenTabKey } from '../../shared/screen-tabs';
import type { OpenTab, ScreenTabColor, ScreenTabColors } from '../../shared/screen-tabs';
import { GeneralScreen } from './general-screen';
import { forgetGeneralLayout } from './general-layout';
import { Button } from '../ui/shadcn/button';
import { TabsContent } from '../ui/shadcn/tabs';
import { TabNameDialog } from '../ui/tab-name-dialog';
import { usePiAlerts } from './pi-alerts';
import type { PiSourceNavigation } from './pi-source';
import type { InboxRef } from '../../shared/inbox';
import { InboxContext, useInboxSnapshot } from './inbox';
import { useInboxSidebar } from './inbox-sidebar';

const dashboardTab = { kind: 'dashboard', id: dashboardId } as const;
type NameEditor = { kind: 'create' } | Extract<OpenTab, { kind: 'general' }>;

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
  const [startedPi, setStartedPi] = useState<ReadonlyMap<string, StartedPi[]>>(() => new Map());
  const [browserScreens, setBrowserScreens] = useState<ReadonlyMap<string, BrowserPlacementRequest[]>>(() => new Map());
  const closedScreenEpoch = useRef(new Map<string, number>());
  const currentOpened = useRef(opened);
  useLayoutEffect(() => { currentOpened.current = opened; }, [opened]);
  const screens = [dashboardTab, ...opened].map((tab) => ({ tab, key: tab.kind === 'dashboard' ? tab.id : screenTabKey(tab) }));
  const selectedKey = selected === dashboardId ? null : selected;
  const [colors, setColors] = useState<ScreenTabColors>(() => catalog?.colors ?? {});
  const lastWrite = useRef({ opened, selectedKey, colors });
  const [tabsWarning, setTabsWarning] = useState(catalog?.tabsWarning);
  const [nameEditor, setNameEditor] = useState<NameEditor>();
  useLayoutEffect(() => {
    const previous = lastWrite.current;
    if (!catalog?.root || (previous.opened === opened && previous.selectedKey === selectedKey && previous.colors === colors)) return;
    lastWrite.current = { opened, selectedKey, colors };
    let current = true;
    void window.workspace.saveOpenTabs(catalog.root, opened, selectedKey, colors).then(() => {
      if (current) setTabsWarning(undefined);
    }, () => {
      if (current) setTabsWarning('Could not save open tabs in this workspace.');
    });
    return () => { current = false; };
  }, [catalog?.root, opened, selectedKey, colors]);
  const reported = useAgentActivity(catalog?.root);
  const { activity, acknowledge } = useSeenActivity(catalog?.root, reported);
  const settings = useWorkspaceSettings(catalog?.root);

  const navigation = useRef(0);
  const [piDestination, setPiDestination] = useState<PiSourceNavigation & { hostTaskId?: string }>();
  // Keep the navigation context stable when the catalog changes, so Markdown views keep their state.
  const currentTasks = useRef(tasks);
  useLayoutEffect(() => { currentTasks.current = tasks; }, [tasks]);
  const selectTab = useCallback((tab: string) => {
    navigation.current++;
    setSelected(tab);
    setVisited((current) => current.has(tab) ? current : new Set([...current, tab]));
  }, []);

  const openTab = useCallback((tab: OpenTab, background = false) => {
    const key = screenTabKey(tab);
    setOpened((current) => current.some((entry) => screenTabKey(entry) === key) ? current : [...current, tab]);
    if (!background) selectTab(key);
  }, [selectTab]);

  function openTask(id: string) { openTab({ kind: 'task', id }); }

  const root = catalog?.root;
  const [canvasOpen, setCanvasOpen] = useState<CanvasOpenRequest>();
  const presentCanvas = useCallback((request: CanvasOpenRequest) => {
    setCanvasOpen(request);
    openTab({ kind: 'task', id: request.taskId });
  }, [openTab]);
  const canvasFileAction = useCallback((path: string) => {
    const target = root && canvasFileTarget(path, tasks);
    if (root && target) return () => presentCanvas({ root, ...target, fit: false });
  }, [presentCanvas, root, tasks]);
  useLayoutEffect(() => {
    if (!root || typeof window.workspace.onCanvasOpenRequested !== 'function') return;
    let mounted = true;
    const unsubscribe = window.workspace.onCanvasOpenRequested(request => {
      if (request.root !== root) return;
      const target = ++navigation.current;
      void (async () => {
        let task = currentTasks.current.get(request.taskId);
        if (!task) {
          const refreshed = await refreshCatalog();
          if (refreshed?.root === root) task = refreshed.tasks.find(task => task.id === request.taskId);
        }
        if (!mounted || target !== navigation.current || !task || task.archived || task.error) return;
        presentCanvas(request);
      })().catch(console.error);
    });
    return () => { mounted = false; unsubscribe(); };
  }, [presentCanvas, refreshCatalog, root]);
  useLayoutEffect(() => {
    if (!root || typeof window.workspace.confirmBrowserPlacement !== 'function') return;
    let mounted = true;
    const unsubscribe = window.workspace.onBrowserOpenRequest(request => {
      if ('link' in request || request.root !== root || request.deadline <= Date.now()) return;
      const tab: OpenTab | undefined = request.taskId !== undefined ? { kind: 'task', id: request.taskId }
        : currentOpened.current.find(entry => entry.kind === 'general' && entry.id === request.workspaceTabId);
      if (!tab) return; // A closed General tab has no saved screen to target.
      const key = screenTabKey(tab);
      const epoch = closedScreenEpoch.current.get(key);
      const valid = () => mounted && request.deadline > Date.now() && closedScreenEpoch.current.get(key) === epoch;
      void (async () => {
        if (tab.kind === 'task') {
          const task = currentTasks.current.get(tab.id) ?? (await refreshCatalog())?.tasks.find(task => task.id === tab.id);
          if (!task || task.archived || task.error || !valid()) return;
        }
        if (!await window.workspace.confirmBrowserPlacement(request) || !valid()) return;
        openTab(tab, true);
        setBrowserScreens(current => {
          const pending = current.get(key) ?? [];
          if (pending.some(({ id }) => id === request.id)) return current;
          return new Map(current).set(key, [...pending.filter(({ deadline }) => deadline > Date.now()), request]);
        });
      })().catch(() => { /* An expired request or stale scope cannot open a card. */ });
    });
    return () => { mounted = false; unsubscribe(); };
  }, [openTab, refreshCatalog, root]);

  function browserRequestHandled(key: string, id: string) {
    setBrowserScreens(current => {
      const pending = current.get(key);
      return pending?.some(request => request.id === id) ? new Map(current).set(key, pending.filter(request => request.id !== id)) : current;
    });
  }
  useLayoutEffect(() => window.workspace.onTaskPiStarted(({ root: eventRoot, taskId, terminalKey, beside }) => {
    if (!root || eventRoot !== root) return;
    const host = beside ? piHostTask(root, currentTasks.current, beside.taskId, beside.terminalKey) : taskId;
    openTab({ kind: 'task', id: host }, true);
    setStartedPi(current => new Map(current).set(host, [...(current.get(host) ?? []), { terminalKey, beside, workingTaskId: beside ? taskId : undefined }]));
    if (!currentTasks.current.has(host) || !currentTasks.current.has(taskId)) void refreshCatalog().catch(() => {});
  }), [openTab, refreshCatalog, root]);
  const activeTask = opened.find(tab => tab.kind === 'task' && screenTabKey(tab) === selected);
  const inboxState = useInboxSnapshot(root);
  const inboxSidebar = useInboxSidebar(root, inboxState.snapshot);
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
    const { session } = result.alert.source;
    const hostTaskId = live && session.kind === 'pi-session' ? piHostTask(root, currentTasks.current, task.id, session.terminalKey) : task.id;
    setPiDestination({ source: result.alert.source, target: { kind: 'alert-source', key: id }, live, hostTaskId });
    openTask(hostTaskId);
    if (!live) return 'The Pi session that sent this alert is no longer available. Opened its task instead.';
  });
  const piFor = (kind: 'task' | 'workspace', id: string) => {
    const context = piDestination?.source.context;
    return context?.kind === kind && (piDestination?.hostTaskId ?? context.id) === id ? piDestination : undefined;
  };

  async function openCase(ref: InboxRef) {
    if (!root) return;
    const request = ++navigation.current;
    const result = await window.workspace.openInboxItem(root, ref);
    if (request !== navigation.current) return;
    if (result.kind === 'web') return window.workspace.openWebLink(result.url);
    await openPiSource(request, result.source, { kind: 'inbox-source', ...ref });
  }

  const openPiSource = useCallback(async (request: number, source: PiSourceNavigation['source'], target: PiSourceNavigation['target'], signal?: AbortSignal) => {
    const cancelled = () => signal?.aborted || request !== navigation.current;
    if (cancelled()) return;
    const { context } = source;
    if (context.kind === 'workspace') {
      setPiDestination({ source, target, live: true });
      openTab({ kind: 'general', id: context.id, title: 'Recovered Pi' });
      return;
    }
    const task = currentTasks.current.get(context.id) ?? (await refreshCatalog())?.tasks.find(task => task.id === context.id);
    if (cancelled()) return;
    if (!task || task.archived || task.error) throw new Error('The task for this Pi session is no longer available.');
    const { session } = source;
    const hostTaskId = root && session.kind === 'pi-session' ? piHostTask(root, currentTasks.current, task.id, session.terminalKey) : task.id;
    setPiDestination({ source, target, live: true, hostTaskId });
    openTab({ kind: 'task', id: hostTaskId });
  }, [openTab, refreshCatalog, root]);

  useLayoutEffect(() => window.workspace.onPiConversationOpened(({ root: eventRoot, source, key }) => {
    if (eventRoot !== root) return;
    const request = ++navigation.current;
    void openPiSource(request, source, { kind: 'navigation-source', key }).catch(console.error);
  }), [openPiSource, root]);

  const openWorkspaceLink = useCallback(async (href: string, signal?: AbortSignal) => {
    if (!root || signal?.aborted) return;
    const link = parseWorkspaceNavigationLink(href);
    if (!link) throw new Error('Invalid Workspace navigation link.');
    if (link.kind === 'task') return openLinkedTask(link.id, signal);
    const request = ++navigation.current;
    const { source, key } = await window.workspace.openPiLink(root, href);
    await openPiSource(request, source, { kind: 'navigation-source', key }, signal);
  }, [root, openLinkedTask, openPiSource]);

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
    if (tab.kind === 'task' && canvasOpen?.taskId === tab.id) setCanvasOpen(undefined);
    if (tab.kind === 'general' && catalog?.root) {
      forgetGeneralLayout(catalog.root, tab.id);
      setTabColor(key, undefined);
    }
    if (tab.kind === 'task' && startedPi.has(tab.id)) setStartedPi(current => {
      const next = new Map(current);
      next.delete(tab.id);
      return next;
    });
    closedScreenEpoch.current.set(key, (closedScreenEpoch.current.get(key) ?? 0) + 1);
    setBrowserScreens(current => {
      if (!current.has(key)) return current;
      const next = new Map(current);
      next.delete(key);
      return next;
    });
    if (selected === key) selectTab(dashboardId);
    setOpened((current) => current.filter((tab) => screenTabKey(tab) !== key));
    setVisited((current) => new Set([...current].filter((tab) => tab !== key)));
  }

  function setTabColor(key: string, color: ScreenTabColor | undefined) {
    setColors(current => {
      if (current[key] === color) return current;
      const next = { ...current };
      if (color) next[key] = color;
      else delete next[key];
      return next;
    });
  }

  async function showScreenTabMenu(tab: OpenTab | typeof dashboardTab, x: number, y: number) {
    if (!catalog) return;
    try {
      const action = await window.workspace.showTabMenu(catalog.root, x, y, false, undefined, undefined, tab.kind);
      if (action === 'rename' && tab.kind === 'general') setNameEditor(tab);
      if (action === 'set-color') return action;
    } catch { /* A workspace change may invalidate the menu. */ }
  }

  function saveName(title: string) {
    if (nameEditor?.kind === 'create') openTab({ kind: 'general', id: crypto.randomUUID(), title });
    else if (nameEditor) setOpened((current) => current.map((tab) => tab.kind === 'general' && tab.id === nameEditor.id ? { ...tab, title } : tab));
    setNameEditor(undefined);
  }

  return <WorkspaceLinkNavigation value={root ? openWorkspaceLink : null}>
    <CanvasFileNavigation value={canvasFileAction}>
    <InboxContext value={{ root, ...inboxState, taskTitles: tasks, taskId: activeTask && tasks.has(activeTask.id) ? activeTask.id : undefined, open: openCase, openConversation: openWorkspaceLink }}><main className="flex min-h-0 flex-1 flex-col" style={{ '--markdown-text-width': `${settings.markdownTextWidthCh}ch` } as CSSProperties}>
      <ScreenTabs selected={selected} select={selectTab} close={closeTab} move={moveTab} setColor={setTabColor}
        toolbar={<>{inboxSidebar.shortcut}{alerts.bell}</>} sidebar={inboxSidebar.panel} afterHeader={alerts.content}
        tabs={screens.map(({ tab, key }) => {
          const common = { key, color: colors[key], onContextMenu: catalog ? (x: number, y: number) => showScreenTabMenu(tab, x, y) : undefined };
          if (tab.kind === 'dashboard') return { ...common, title: 'The Workspace', tooltip: 'Dashboard', pinned: true,
            icon: <LayoutDashboard aria-hidden="true" className="size-4" /> };
          const signals = screenAgentSignals(activity.get(key));
          return tab.kind === 'general'
            ? { ...common, signals, title: tab.title }
            : { ...common, signals, title: tasks.get(tab.id)?.title || tab.id, tooltip: tab.id };
        })}
        actions={catalog && <Button type="button" variant="compact-ghost" size="icon-sm" title="New general tab" aria-label="New general tab"
          className="screen-tab h-full w-auto rounded-none border-y-0 px-3 text-xs hover:bg-transparent hover:text-accent-foreground focus-visible:border-transparent focus-visible:ring-0 focus-visible:outline-2 focus-visible:outline-solid active:not-aria-[haspopup]:translate-y-0"
          onClick={() => setNameEditor({ kind: 'create' })}><Plus aria-hidden="true" className="size-4" /></Button>}>
        {screens.map(({ tab, key }) => {
          const active = selected === key;
          const task = tab.kind === 'task' ? tasks.get(tab.id) : undefined;
          const launches = tab.kind === 'task' ? startedPi.get(tab.id) : undefined;
          const browserRequests = browserScreens.get(key);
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
                activity={activity} colors={colors} openTask={openTask} active={active} />}
            </> : catalog && <>
              {task && <div className="flex items-center gap-1 px-1">
                <TagEditor task={task} rules={settings.tagRules} update={async (action, tag) => {
                  const tags = await window.workspace.updateTag(catalog.root, task.id, action, tag);
                  onTagsChanged(catalog.root, task.id, tags);
                }} />
                <JiraToolbar links={task.jiraLinks ?? []} />
              </div>}
              {(visited.has(key) || launches || browserRequests) && (task ? <TaskScreen key={String(task.archived)} root={catalog.root} task={task} tasks={tasks} active={active} piNavigation={piFor('task', task.id)}
                visited={visited.has(key)} startedPi={launches} agents={activity.get(key)} activity={activity} browserRequests={browserRequests}
                canvasOpen={canvasOpen?.taskId === task.id ? canvasOpen : undefined}
                onBrowserRequestHandled={id => browserRequestHandled(key, id)} onCompletionsSeen={acknowledge} piScrollSensitivity={settings.piScrollSensitivity} />
                : tab.kind === 'general' ? <GeneralScreen root={catalog.root} id={tab.id} active={active} piNavigation={piFor('workspace', tab.id)}
                  visited={visited.has(key)} agents={activity.get(key)} browserRequests={browserRequests}
                  onBrowserRequestHandled={id => browserRequestHandled(key, id)} onCompletionsSeen={acknowledge} piScrollSensitivity={settings.piScrollSensitivity} />
                  : <p role="status" className="p-4 text-sm text-muted-foreground">This task no longer exists in the workspace.</p>)}
            </>}
          </TabsContent>;
        })}
      </ScreenTabs>
      {nameEditor && <TabNameDialog title={nameEditor.kind === 'general' ? nameEditor.title : undefined}
        onSave={saveName} onCancel={() => setNameEditor(undefined)} />}
    </main></InboxContext>
    </CanvasFileNavigation>
  </WorkspaceLinkNavigation>;
}
