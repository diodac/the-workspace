import { Globe, Moon, Workflow } from 'lucide-react';
import { canvasSuffix } from '../../shared/canvas.mts';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { CanvasOpenRequest } from '../../shared/canvas-inspection';
import { MarkdownPreview } from '../ui/markdown-preview';
import { Button } from '../ui/shadcn/button';
import { ReviewProvider, ReviewSurface } from '../ui/review';
import { GitChanges } from './git-changes';
import { FileBrowser } from './file-browser';
import { HtmlBrowser, htmlBrowserTitle, openHtmlBrowser } from './html-browser';
import { useFileDraftRecipients } from './file-draft-recipients';
import { Canvas } from './canvas';
import { ImageViewer } from '../ui/image-viewer';
import { SendPreviewButton } from './parent-reply-dialog';
import { UnavailablePreview, useWorkspacePreviews } from './workspace-previews';
import { CanvasPreview, useCanvasPreview } from './canvas-preview';
import { RecentPiMenu } from './recent-pi-menu';
import { BrowserLinkNavigation } from '../browser-link-navigation';
import { useAgentBrowserRequests, useBrowserLinks } from './browser-links';
import type { BrowserPlacementRequest } from '../../shared/browser';
import { type PiSourceNavigation, usePiSource } from './pi-source';
import { journalFileName } from '../../shared/task-journal';
import type { PiTarget, SavedSubagent, SessionActivity, Subagent, TaskSummary, TerminalTarget } from '../../shared/desktop-api';
import { ZoneLayout, type RenderModuleClose } from '../layout/zone-layout';
import { useZoneLayout } from '../layout/use-zone-layout';
import { activateModule, addModule, findZone, setModuleState } from '../layout/zone-tree';
import type { ModuleState, ZoneModule, ZoneTree } from '../layout/zone-tree';
import { displayError } from './display-error';
import type { ViewSignal } from '../ui/signal-indicators';
import { agentSignals } from './agent-activity';
import { useCompletionAcknowledgements } from './seen-activity';
import { TerminalView } from './terminal-view';
import { TerminalObserver } from './terminal-observer';
import { isTerminalLink, terminalObserverTitle } from '../../shared/workspace-links';
import { BrowserView, type BrowserPiChoice, type BrowserTabInfo } from './browser-view';
import { useScreenPiFocus } from './use-screen-pi-focus';
import { PiHistoryView } from './pi-history';
import { isPiHistoryModule, usePiHistoryModules, type PiHistoryModule } from './pi-history-model';
import { isMcpAppsModule, useMcpAppModules, useSubagentMcpApps } from './mcp-apps';
import { addStartedPi, canvasDocument, isLeadPiModule, isParentModule, isPiModule, isSubagentModule, piWorkingTask, placeCanvas, restoreTaskLayout, saveTaskLayout, taskLayoutKey } from './task-layout';
import type { StartedPi, TaskLayout, TaskModule, TaskPreviewModule } from './task-layout';
import { ParentAgentMenu, SubagentMenu } from './subagent-tabs';
import { childValue, discoverSubagentTabs, isParentOf, parentValue } from './subagent-tabs-model';

const moduleTitles: Record<'shell' | 'briefing' | 'journal' | 'files' | 'git' | 'browser' | 'canvas' | TaskPreviewModule, string> = {
  shell: 'Shell', briefing: 'Briefing', journal: 'Journal', files: 'Files', git: 'Git changes', browser: 'Browser',
  canvas: 'Canvas', 'pi-response': 'Pi response', 'image-preview': 'Image preview', 'canvas-preview': 'Canvas',
};
function terminalTarget(module: TaskModule, id: string): Exclude<TerminalTarget, { kind: 'inbox-source' | 'alert-source' | 'navigation-source' }> {
  if (isParentModule(module)) return { kind: 'pi-session', key: module.slice(7) };
  if (isSubagentModule(module)) return { kind: 'subagent', id: module.slice(9) };
  return { kind: 'terminal', key: id, program: module === 'shell' ? 'shell' : 'pi' };
}

function piModules(tree: ZoneTree<TaskModule>): ZoneModule<TaskModule>[] {
  return tree.kind === 'split' ? [...piModules(tree.first), ...piModules(tree.second)] : tree.modules.filter(({ value }) => isPiModule(value));
}

function matchesAgent({ id, value }: ZoneModule<TaskModule>, { session }: Pick<SessionActivity, 'session'>) {
  return session.kind === 'subagent' ? value === childValue(session.id)
    : (value === 'pi' && id === session.terminalKey) || value === parentValue(session.key);
}

type TaskDocumentKind = 'briefing' | 'journal';

async function readTaskDocument(root: string, id: string, kind: TaskDocumentKind) {
  if (kind === 'briefing') {
    const detail = await window.workspace.readTask(root, id);
    if (detail.error) throw new Error(detail.error);
    return detail.markdown;
  }
  const folder = await window.workspace.listFiles(root, id, null);
  const file = folder.entries.find(entry => entry.name === journalFileName(id) && entry.kind === 'file');
  if (!file && folder.truncated) throw new Error('The task folder listing is incomplete.');
  return file ? (await window.workspace.readFile(root, file.path)).text : '';
}

function TaskDocument({ root, task, kind }: { root: string; task: TaskSummary; kind: TaskDocumentKind }) {
  const [state, setState] = useState<{ text: string } | { error: string } | null>(null);

  useEffect(() => {
    if (task.error) return;
    let generation = 0;
    const refresh = () => {
      const request = ++generation;
      void readTaskDocument(root, task.id, kind).then(
        (text) => { if (request === generation) setState({ text }); },
        (error: unknown) => { if (request === generation) setState({ error: displayError(error) }); },
      );
    };
    const unsubscribe = !task.archived && window.workspace.onTasksChanged((change) => {
      if (change.root === root && change.taskIds.includes(task.id)) refresh();
    });
    refresh();
    return () => { generation++; if (unsubscribe) unsubscribe(); };
  }, [root, task.id, task.archived, task.error, kind]);

  if (task.error) return <p role="alert" className="p-4 text-sm">{task.error}</p>;
  if (!state) return <p className="p-4 text-sm text-muted-foreground">Loading {kind}…</p>;
  if ('error' in state) return <p role="alert" className="p-4 text-sm">{state.error}</p>;
  if (kind === 'journal' && !state.text.trim()) {
    return <p className="p-4 text-sm text-muted-foreground">No journal entries yet. Older entries may be in the briefing’s Session log.</p>;
  }
  const label = moduleTitles[kind];
  return <ReviewableMarkdown label={label} source={`${label} for ${task.id}`} text={state.text} />;
}

function ReviewableMarkdown({ label, source, text, copyMarkdown, toolbarEnd }: {
  label: string; source: string; text: string; copyMarkdown?: boolean; toolbarEnd?: ReactNode;
}) {
  return <ReviewSurface source={{ label: source, text }}>
    {(onReviewTarget, markedTargets, activeBlock) => <div className="min-h-0 flex-1 overflow-auto"><MarkdownPreview label={label} text={text} copyMarkdown={copyMarkdown} toolbarEnd={toolbarEnd} onReviewTarget={onReviewTarget} markedTargets={markedTargets} activeBlock={activeBlock?.target} /></div>}
  </ReviewSurface>;
}

export function TaskScreen({ root, task, tasks, active, visited, startedPi, agents: taskAgents, activity, onCompletionsSeen, piScrollSensitivity, piNavigation, browserRequests, onBrowserRequestHandled, canvasOpen }: {
  root: string; task: TaskSummary; tasks: ReadonlyMap<string, TaskSummary>; active: boolean; visited: boolean; startedPi?: readonly StartedPi[]; agents?: readonly SessionActivity[]; piNavigation?: PiSourceNavigation;
  activity: ReadonlyMap<string, readonly SessionActivity[]>;
  browserRequests?: readonly BrowserPlacementRequest[]; onBrowserRequestHandled?(id: string): void; canvasOpen?: CanvasOpenRequest;
  onCompletionsSeen(ids: readonly string[]): void; piScrollSensitivity: number;
}) {
  const canRun = !task.archived && !task.error;
  const [subagents, setSubagents] = useState<Subagent[]>();
  const [catalogs, setCatalogs] = useState(() => new Map<string, SavedSubagent[]>());
  const savedChildren = useMemo(() => {
    const result = new Map<string, { name: string; attachment?: string }>();
    for (const [attachment, entries] of catalogs) for (const { id, name } of entries) {
      const key = childValue(id);
      result.set(key, { name, attachment: result.has(key) ? undefined : attachment });
    }
    return result;
  }, [catalogs]);
  useEffect(() => {
    if (!active || !canRun) return;
    let closed = false;
    let running = false;
    let dirty = false;
    async function refresh() {
      if (closed) return;
      if (running) { dirty = true; return; }
      running = true;
      try {
        const children = await window.workspace.listSubagents(root, task.id);
        if (!closed) setSubagents(children);
      } catch { /* Terminal support can be unavailable without affecting the task. */ }
      finally {
        running = false;
        if (dirty) { dirty = false; void refresh(); }
      }
    }
    const unsubscribe = window.workspace.onSubagentsChanged(() => void refresh());
    void refresh();
    return () => { closed = true; unsubscribe(); };
  }, [root, task.id, active, canRun]);
  const layoutKey = taskLayoutKey(root, task.id, task.archived);
  const [layout, setLayout] = useState(() => restoreTaskLayout(layoutKey, canRun, canRun && ((!piNavigation && !canvasOpen) || !!startedPi?.length), startedPi?.[0]));
  const consumedStarts = useRef(0);
  useLayoutEffect(() => {
    if (!canRun || !startedPi || consumedStarts.current === startedPi.length) return;
    const keys = startedPi.slice(consumedStarts.current);
    consumedStarts.current = startedPi.length;
    setLayout(current => addStartedPi(current, keys, !active));
  }, [active, canRun, startedPi]);
  const { tree, maximizedZone, browserUrls, filePreviews } = layout;
  const agents = useMemo(() => {
    const embedded = piModules(tree).flatMap(module => {
      const workingTaskId = piWorkingTask(module.state);
      return workingTaskId ? activity.get(`task:${workingTaskId}`)?.filter(agent => matchesAgent(module, agent)) ?? [] : [];
    });
    return embedded.length ? [...taskAgents ?? [], ...embedded] : taskAgents;
  }, [activity, taskAgents, tree]);
  const handledCanvasOpen = useRef<CanvasOpenRequest>(undefined);
  const [fittedCanvas, setFittedCanvas] = useState<CanvasOpenRequest>();
  const finishCanvasFit = useCallback((request: CanvasOpenRequest) => setFittedCanvas(request), []);
  useLayoutEffect(() => {
    if (!active || !canRun || !canvasOpen || handledCanvasOpen.current === canvasOpen) return;
    handledCanvasOpen.current = canvasOpen;
    const newId = crypto.randomUUID();
    setLayout(current => placeCanvas(current, canvasOpen.file, newId));
  }, [active, canRun, canvasOpen]);
  const requestedFit = canvasOpen?.fit && canvasOpen !== fittedCanvas ? canvasOpen : undefined;
  const matchesFit = (module: ZoneModule<TaskModule>) => module.value === 'canvas' && canvasDocument(module.state) === requestedFit?.file;
  const fitModule = requestedFit && findZone(tree, zone => zone.modules.some(matchesFit))?.modules.find(matchesFit)?.id;
  const moduleChoices = [
    ...(canRun ? [{ value: 'pi', label: 'Pi terminal' }, { value: 'shell', label: moduleTitles.shell }] as const : []),
    { value: 'briefing', label: moduleTitles.briefing },
    { value: 'journal', label: moduleTitles.journal },
    { value: 'files', label: moduleTitles.files },
    ...(canRun ? [{ value: 'git', label: moduleTitles.git }, { value: 'browser', label: moduleTitles.browser }, { value: 'canvas', label: moduleTitles.canvas }] as const : []),
  ] as const;
  const markAllReadFor = useCompletionAcknowledgements(active, agents, tree, maximizedZone, matchesAgent, onCompletionsSeen);
  const { setTree, setMaximizedZone, close, controls, showPreview } = useZoneLayout<TaskModule, TaskLayout>(setLayout);
  const previews = useWorkspacePreviews<TaskModule, TaskLayout>(layoutKey, setLayout, showPreview);
  const { canvas, openCanvas } = useCanvasPreview(showPreview);
  const { image, response } = previews;
  const mcpApps = useMcpAppModules(tree, showPreview, close);
  const children = useMemo(() => new Map(subagents?.map(child => [childValue(child.id), child])), [subagents]);
  const childNames = useMemo(() => new Map(subagents?.map(({ id, name }) => [id, name])), [subagents]);
  useSubagentMcpApps(root, task.id, active && canRun, childNames, (snapshot) => {
    const child = subagents?.find(({ id }) => id === snapshot.subagentId);
    const source = childValue(snapshot.subagentId);
    function moduleId(matches: (entry: ZoneModule<TaskModule>) => boolean) {
      return findZone(tree, ({ modules }) => modules.some(matches))?.modules.find(matches)?.id;
    }
    const anchor = moduleId(({ value }) => value === source)
      ?? (child && moduleId((entry) => isParentOf(entry, child)))
      ?? moduleId(({ value }) => isLeadPiModule(value));
    mcpApps.update(source, snapshot, { anchor });
  });
  const history = usePiHistoryModules(tree, showPreview, agents, matchesAgent);
  useEffect(() => {
    if (canRun && subagents) setLayout((current) => {
      const next = discoverSubagentTabs(current, subagents);
      return next === current ? current : { ...current, ...next };
    });
  }, [canRun, subagents, tree]);
  const [canvasCreateTab, setCanvasCreateTab] = useState<string>();
  const [layoutSaveFailed, setLayoutSaveFailed] = useState(false);
  const [browserTabs, setBrowserTabs] = useState<ReadonlyMap<string, BrowserTabInfo>>(() => new Map());
  const [piAttachments, setPiAttachments] = useState<ReadonlyMap<string, string>>(() => new Map());
  const browserTerminals = useMemo((): BrowserPiChoice[] => piModules(tree).flatMap(({ id, value, title, state }) => {
    if (piWorkingTask(state)) return []; // Browser sharing stays scoped to the working task.
    const child = isSubagentModule(value) ? children.get(value) : undefined;
    const attachment = piAttachments.get(id);
    if (!attachment) return [];
    return [{ moduleId: id, attachment, label: title ?? child?.name ?? task.id }];
  }), [tree, piAttachments, task.id, children]);
  const browserLinks = useBrowserLinks({ root, taskId: task.id }, canRun && active, browserTerminals,
    (source, id) => showPreview(source, 'browser', { newInstanceId: id }));
  useAgentBrowserRequests(canRun ? browserRequests : undefined, request => showPreview(request.moduleId, 'browser', {
    automatic: !active, fallbackToFirst: true, newInstanceId: request.id,
  }), onBrowserRequestHandled);
  const [terminalFocus, setTerminalFocus] = useState<{ moduleId: string; source: 'draft' | 'activation' }>();
  const [dismissedPiSource, dismissPiSource] = useState<PiSourceNavigation>();
  useScreenPiFocus(active, tree, maximizedZone, isPiModule, (moduleId) => {
    setTerminalFocus((current) => current?.source === 'draft' ? current : moduleId ? { moduleId, source: 'activation' } : undefined);
  });
  usePiSource<TaskModule, TaskLayout>(active, piNavigation, layout, setLayout, ({ source, live }) => {
    if (!live || !canRun) return { matches: entry => entry.value === 'briefing', create: () => ({ id: crypto.randomUUID(), value: 'briefing' }) };
    const { session } = source;
    return { matches: entry => matchesAgent(entry, source), create: () => session.kind === 'subagent'
      ? { id: session.id, value: childValue(session.id) }
      : session.terminalKey ? { id: session.terminalKey, value: 'pi', state: source.context.id === task.id ? undefined : { workingTaskId: source.context.id } }
        : { id: crypto.randomUUID(), value: parentValue(session.key) } };
  }, moduleId => setTerminalFocus({ moduleId, source: 'draft' }));
  const recipients = useMemo(() => piModules(tree).flatMap(({ id, value, title, state }) => {
    const child = isSubagentModule(value) ? children.get(value) : undefined;
    if (isSubagentModule(value) && !child?.supportsPreview) return [];
    const target: PiTarget = child ? { kind: 'subagent', id: child.id }
      : isParentModule(value) ? { kind: 'pi-session', key: value.slice(7) } : { kind: 'terminal', key: id };
    const workingTaskId = piWorkingTask(state) ?? task.id;
    return [{ moduleId: id, label: `${title ?? child?.name ?? workingTaskId} · ${id.slice(0, 8)}`, context: { kind: 'task' as const, id: workingTaskId },
      insert: (text: string) => window.workspace.insertPiDraft(root, workingTaskId, text, target),
      appendSelection: async (text: string) => {
        await window.workspace.appendPiDraft(root, workingTaskId, text, target);
        setTerminalFocus({ moduleId: id, source: 'draft' });
      } }];
  }), [tree, root, task.id, children]);
  const fileDrafts = useFileDraftRecipients(root, { kind: 'task', id: task.id }, moduleId => setTerminalFocus({ moduleId, source: 'draft' }));
  const fileRecipients = canRun ? fileDrafts.choices(recipients) : [];

  useLayoutEffect(() => {
    if (task.error) return;
    try {
      saveTaskLayout(layoutKey, layout);
      setLayoutSaveFailed(false);
    } catch { setLayoutSaveFailed(true); }
  }, [layoutKey, layout, task.error]);

  useEffect(() => {
    if (!terminalFocus) return;
    const { moduleId, source } = terminalFocus;
    const zone = findZone(tree, (zone) => zone.modules.some(({ id }) => id === moduleId));
    const visible = zone && (!maximizedZone || maximizedZone === zone.id);
    if (!zone || (source === 'activation' && (!active || !visible || zone.activeId !== moduleId))) {
      setTerminalFocus((current) => current === terminalFocus ? undefined : current);
      return;
    }
    if (source !== 'draft' || !active) return;
    if (!visible) setMaximizedZone(undefined);
    setTree((layout) => activateModule(layout, zone.id, moduleId));
  }, [terminalFocus, active, maximizedZone, tree, setTree, setMaximizedZone]);

  function renderHistory(module: PiHistoryModule, moduleId: string, state: ModuleState | undefined, visible: boolean) {
    const view = history.viewFor(module, state);
    return view ? <PiHistoryView key={view.sessionId} view={view} visible={visible} taskReview
      onImage={(source) => previews.openImage(moduleId, source)}
      focusSource={(moduleId) => setTerminalFocus({ moduleId, source: 'draft' })} />
      : <p role="status" className="p-3 text-sm text-muted-foreground">No saved Pi conversation.</p>;
  }

  function add(id: string, value: TaskModule) {
    const module = { id: crypto.randomUUID(), value };
    if (value === 'pi' || value === 'shell') setTerminalFocus({ moduleId: module.id, source: 'activation' });
    setTree((current) => addModule(current, id, module));
  }

  function goToAgent(sourceZone: string, value: TaskModule, matches: (entry: ZoneModule<TaskModule>) => boolean, id: string = crypto.randomUUID()) {
    const zone = findZone(tree, ({ modules }) => modules.some(matches));
    const existing = zone?.modules.find(matches);
    const module = existing ?? { id, value };
    const zoneId = zone?.id ?? sourceZone;
    if (maximizedZone && maximizedZone !== zoneId) setMaximizedZone(undefined);
    setTree((current) => existing ? activateModule(current, zoneId, module.id) : addModule(current, zoneId, module));
    setTerminalFocus({ moduleId: module.id, source: 'activation' });
  }

  function subagentSignals(child: Subagent) {
    const report = agents?.findLast(({ session, address }) => session.kind === 'subagent' && session.id === child.id && address === child.address);
    return agentSignals(report?.activity ?? child.activity);
  }

  function moduleSignals(module: ZoneModule<TaskModule>): readonly ViewSignal[] {
    if (module.value === 'browser') return browserTabs.get(module.id)?.loading ? ['browser-loading'] : [];
    const child = isSubagentModule(module.value) ? children.get(module.value) : undefined;
    if (child) return subagentSignals(child);
    return agentSignals(agents?.findLast((agent) => matchesAgent(module, agent))?.activity);
  }

  function renderAgentActions(module: ZoneModule<TaskModule>, zoneId: string, renderClose: RenderModuleClose) {
    const child = isSubagentModule(module.value) ? children.get(module.value) : undefined;
    const parent = child?.parentSubagentId ? childValue(child.parentSubagentId) : child?.parentKey ? parentValue(child.parentKey) : undefined;
    const matches = (entry: ZoneModule<TaskModule>) => !!child && isParentOf(entry, child);
    const parentModuleId = parent && findZone(tree, ({ modules }) => modules.some(matches))?.modules.find(matches)?.id;
    const direct = subagents?.filter((entry) => isParentOf(module, entry));
    if (!parent && !direct?.length) return null;
    return <>{child && parent && <ParentAgentMenu root={root} taskId={task.id} childId={child.id} parentModuleId={parentModuleId}
      onNavigate={() => child.parentTerminalKey && !child.parentSubagentId
        ? goToAgent(zoneId, 'pi', matches, child.parentTerminalKey)
        : goToAgent(zoneId, parent, matches)} />}
    {!!direct?.length && <SubagentMenu root={root} taskId={task.id} children={direct} renderClose={renderClose} signalsFor={subagentSignals} moduleIdFor={({ id }) => {
      const value = childValue(id);
      return findZone(tree, ({ modules }) => modules.some((entry) => entry.value === value))?.modules.find((entry) => entry.value === value)?.id;
    }} onSelect={({ id }) => {
      const value = childValue(id);
      goToAgent(zoneId, value, (entry) => entry.value === value);
    }} />}</>;
  }

  const sleeping = canRun && active ? taskAgents?.flatMap(agent => {
    const key = agent.session.kind === 'pi-session' ? agent.session.terminalKey : undefined;
    return agent.activity.state === 'sleeping' && key && !findZone(tree, zone => zone.modules.some(module => matchesAgent(module, agent)))
      ? [{ key, title: agent.sleepingTitle ?? 'Pi conversation' }] : [];
  }) : undefined;

  // Save background launches in the layout without attaching views before the first visit.
  if (!visited && !browserRequests) return null;
  return (
    <BrowserLinkNavigation.Provider value={browserLinks.follow}>
    <ReviewProvider recipients={recipients}><div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {!!sleeping?.length && <div aria-label="Sleeping Pi sessions" role="group" className="flex flex-wrap items-center gap-1 border-b border-border px-2 py-1">
        {sleeping.map(({ key, title }) => <Button key={key} variant="compact-ghost" size="sm" title={`Resume Pi: ${title} (${key.slice(0, 8)})`}
          onClick={() => {
            const zone = findZone(tree, ({ id }) => id === maximizedZone) ?? findZone(tree, () => true);
            if (!zone) return;
            // A prior alert or Inbox jump may still point at the exited process.
            if (piNavigation && matchesAgent({ id: key, value: 'pi' }, piNavigation.source)) dismissPiSource(piNavigation);
            goToAgent(zone.id, 'pi', module => module.id === key, key);
          }}><Moon aria-hidden="true" /> <span className="max-w-64 truncate">Resume Pi: {title}</span></Button>)}
      </div>}
      {layoutSaveFailed && <p role="status" className="px-2 text-xs text-muted-foreground">Could not save this task layout.</p>}
      {previews.error && <p role="status" className="px-2 text-xs text-muted-foreground">{previews.error}</p>}
      {mcpApps.closeError && <p role="alert" className="px-2 text-xs">{mcpApps.closeError}</p>}
      <ZoneLayout<TaskModule>
        tree={tree}
        maximizedZone={maximizedZone}
        {...controls}
        onCloseModule={(zoneId, moduleId) => mcpApps.dismiss(zoneId, moduleId, () => controls.onCloseModule(zoneId, moduleId))}
        onCloseZone={(zoneId) => mcpApps.dismiss(zoneId, undefined, () => controls.onCloseZone(zoneId))}
        moduleChoices={moduleChoices}
        renderModuleExtras={canRun ? close => <RecentPiMenu root={root} taskId={task.id} tasks={tasks} close={close} /> : undefined}
        onAddModule={add}
        onEnterModule={({ id, value }) => setTerminalFocus(isPiModule(value) || value === 'shell'
          ? { moduleId: id, source: 'activation' } : undefined)}
        showTabMenu={async (x, y, canDetach, attachment, module, zoneId) => {
          if (module.value !== 'canvas') return window.workspace.showTabMenu(root, x, y, canDetach, attachment);
          const files = await window.workspace.listCanvases(root, task.id);
          const action = await window.workspace.showTabMenu(root, x, y, canDetach, attachment, files);
          if (action === 'new-canvas') {
            setTree(current => activateModule(current, zoneId, module.id));
            setCanvasCreateTab(module.id);
          } else if (action && typeof action === 'object' && action.kind === 'choose-canvas') {
            setTree(current => activateModule(setModuleState(current, module.id, { file: action.file }), zoneId, module.id));
          } else return action;
          return null;
        }}
        onOpenPiHistory={history.open}
        moduleReference={history.sourceModuleId}
        moduleTitle={(module, id, state) => module === 'canvas' ? canvasDocument(state)?.slice(0, -canvasSuffix.length) || 'Canvas' : module === 'browser' ? browserTabs.get(id)?.title || 'Browser' : module === 'pi' || isParentModule(module) ? piWorkingTask(state) ?? task.id : isSubagentModule(module)
          ? children.get(module)?.name ?? savedChildren.get(module)?.name ?? 'Subagent' : isMcpAppsModule(module) ? mcpApps.title(module) : isPiHistoryModule(module) ? 'Pi History'
          : isTerminalLink(module) ? terminalObserverTitle(module) : module === 'html-browser' ? htmlBrowserTitle(state) : moduleTitles[module]}
        renderTabIcon={({ value, id }) => value === 'canvas' ? <Workflow size={14} aria-hidden="true" />
          : value === 'html-browser' || value === 'browser' && !browserTabs.get(id)?.loading ? <Globe size={14} aria-hidden="true" /> : null}
        moduleSignals={moduleSignals}
        markAllReadFor={markAllReadFor}
        renderTabActions={renderAgentActions}
        moduleHandlesClose={(module) => isPiModule(module) || module === 'shell'}
        renderModule={(module, { moduleId, tabTitle, zoneId, selected, state, restartRevision, actionsHost, setCloseAction, onAttachmentChange }) => module === 'briefing' || module === 'journal'
          ? <TaskDocument key={module} root={root} task={task} kind={module} />
          : module === 'git' ? <GitChanges root={root} task={task.id} />
          : module === 'canvas' ? <Canvas key={layoutKey} root={root} taskId={task.id} selectedFile={canvasDocument(state)}
            visible={active && selected && (!maximizedZone || maximizedZone === zoneId)}
            fitRequest={fitModule === moduleId ? requestedFit : undefined} onFit={finishCanvasFit}
            showCreate={canvasCreateTab === moduleId} setShowCreate={open => setCanvasCreateTab(open ? moduleId : undefined)}
            onSelect={(file) => setTree(current => setModuleState(current, moduleId, { file }))} />
          : module === 'files' ? <FileBrowser root={root} taskId={task.id} selected={filePreviews[moduleId]} fileRecipients={fileRecipients}
            onSelect={(path) => previews.selectFile(moduleId, path)} onOpenHtml={path => openHtmlBrowser(showPreview, moduleId, path)} toolbarEnd={previews.menu(moduleId, module)} />
          : module === 'html-browser' ? <HtmlBrowser root={root} state={state} visible={active && selected && (!maximizedZone || maximizedZone === zoneId)} />
          : module === 'browser' ? <BrowserView root={root} taskId={task.id} id={moduleId}
            requested={browserRequests?.some(({ id }) => id === moduleId)} onRequestResult={(mounted) => {
              if (!mounted) close(moduleId);
              onBrowserRequestHandled?.(moduleId);
            }}
            visible={canRun && active && selected && (!maximizedZone || maximizedZone === zoneId)}
            piTerminals={browserTerminals} takeLink={browserLinks.take} initialUrl={browserUrls[moduleId]} onTabInfo={(info) => setBrowserTabs((current) => {
              const previous = current.get(moduleId);
              if (previous?.title === info?.title && previous?.loading === info?.loading) return current;
              const next = new Map(current);
              if (info) next.set(moduleId, info);
              else next.delete(moduleId);
              return next;
            })} onNavigate={(url) => setLayout((current) => {
              if (current.browserUrls[moduleId] === url || !findZone(current.tree, ({ modules }) => modules.some(({ id }) => id === moduleId))) return current;
              return { ...current, browserUrls: { ...current.browserUrls, [moduleId]: url } };
            })} />
          : module === 'pi-response'
            ? response ? <ReviewableMarkdown key={response.href} label="Pi response" source={response.href} text={response.markdown} copyMarkdown
              toolbarEnd={<>{response.subagentId && children.has(childValue(response.subagentId)) && <SendPreviewButton root={root} taskId={task.id} childId={response.subagentId} href={response.href} />}{previews.menu(moduleId, module)}</>} /> : <UnavailablePreview loading={previews.loading} toolbarEnd={previews.menu(moduleId, module)} />
          : module === 'image-preview'
            ? image ? <ImageViewer key={image.id} image={image} label={moduleTitles['image-preview']} alt="Terminal image"
              toolbarEnd={previews.menu(moduleId, module)} /> : <UnavailablePreview loading={previews.loading} toolbarEnd={previews.menu(moduleId, module)} />
          : module === 'canvas-preview' ? canvas && <CanvasPreview key={canvas.key} root={root} artifact={canvas}
            visible={active && selected && (!maximizedZone || maximizedZone === zoneId)} />
            : isMcpAppsModule(module) ? mcpApps.render(module, active && selected && (!maximizedZone || maximizedZone === zoneId) ? {
              onOpenLink: (url) => browserLinks.openUnshared(moduleId, url),
              onReturnToPi(source) {
                if ('moduleId' in source) setTerminalFocus({ moduleId: source.moduleId, source: 'draft' });
                else {
                  const value = childValue(source.subagentId);
                  const child = children.get(value);
                  if (!child) return;
                  const parentZone = findZone(tree, ({ modules }) => modules.some((entry) => isParentOf(entry, child)));
                  goToAgent(parentZone?.id ?? zoneId, value, (entry) => entry.value === value);
                }
              },
            } : undefined)
            : isPiHistoryModule(module) ? renderHistory(module, moduleId, state, active && selected && (!maximizedZone || maximizedZone === zoneId))
            : !visited ? null : isTerminalLink(module) ? <TerminalObserver root={root} context={{ kind: 'task', id: task.id }} href={module} state={state} actionsHost={actionsHost}
              visible={active && selected && (!maximizedZone || maximizedZone === zoneId)} />
            : <TerminalView key={restartRevision} tabTitle={tabTitle} subagentAddress={isSubagentModule(module) ? children.get(module)?.address : undefined}
          resumeFrom={isSubagentModule(module) ? savedChildren.get(module)?.attachment : undefined}
          onSavedChildren={(attachment, entries) => setCatalogs(current => {
            const next = new Map(current);
            if (entries?.length) next.set(attachment, entries);
            else next.delete(attachment);
            return next;
          })}
          root={root} context={{ kind: 'task', id: piWorkingTask(state) ?? task.id }} target={terminalTarget(module, moduleId)} actionsHost={actionsHost} setCloseAction={setCloseAction}
          visible={active && selected && (!maximizedZone || maximizedZone === zoneId)}
          attachFromSource={restartRevision === undefined && piNavigation?.live && piNavigation !== dismissedPiSource && matchesAgent({ id: moduleId, value: module }, piNavigation.source) ? piNavigation.target : undefined}
          onClose={() => close(moduleId)} piScrollSensitivity={piScrollSensitivity} onAttachmentChange={(id, browserAvailable) => {
            onAttachmentChange(id);
            if (!isPiModule(module)) return;
            const attachment = browserAvailable ? id : undefined;
            setPiAttachments((current) => {
              if (current.get(moduleId) === attachment) return current;
              const next = new Map(current);
              if (attachment) next.set(moduleId, attachment);
              else next.delete(moduleId);
              return next;
            });
          }}
          onOpenTerminalLink={(href, attachment) => showPreview(moduleId, href, { state: { source: attachment } })}
          onLinkActivate={module === 'shell' ? undefined : link => previews.followPiLink(moduleId, link, isSubagentModule(module) ? module.slice(9) : undefined)}
          onImageActivate={(source) => previews.openImage(moduleId, source)}
          onCanvasActivate={(artifact) => openCanvas(moduleId, artifact)}
          onOpenHistory={(ref) => history.open(moduleId, ref)}
          onPiConversationChange={(ref) => {
            history.connectionChanged(moduleId, ref);
            fileDrafts.update(moduleId, ref);
          }}
          onMcpApps={isSubagentModule(module) ? undefined : (snapshot) => mcpApps.update(moduleId, snapshot)}
          focusWhenAttached={active && selected && moduleId === terminalFocus?.moduleId && (!maximizedZone || maximizedZone === zoneId) ? terminalFocus : undefined}
          onFocusHandled={() => setTerminalFocus((current) => current === terminalFocus ? undefined : current)} />}
        renderEmpty={(id) => (
          <div className="flex flex-wrap gap-2 p-4">
            {moduleChoices.map(({ value, label }) => (
              <button key={value} type="button" className="action" onClick={() => add(id, value)}>{label}</button>
            ))}
          </div>
        )}
      />
    </div></ReviewProvider>
    </BrowserLinkNavigation.Provider>
  );
}
