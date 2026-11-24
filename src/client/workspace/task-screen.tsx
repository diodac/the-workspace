import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { MarkdownPreview } from '../ui/markdown-preview';
import { ReviewProvider, ReviewSurface } from '../ui/review';
import { FileBrowser } from './file-browser';
import { ImageViewer } from '../ui/image-viewer';
import type { ImageSource } from '../image-source';
import type { PiTarget, SessionActivity, Subagent, TaskDetail, TaskSummary, TerminalTarget } from '../../shared/desktop-api';
import { ZoneLayout } from '../layout/zone-layout';
import { useZoneLayout } from '../layout/use-zone-layout';
import { activateModule, addModule, findZone } from '../layout/zone-tree';
import type { ZoneModule } from '../layout/zone-tree';
import { displayError } from './display-error';
import { AgentIndicators } from './agent-indicators';
import { useAcknowledgeVisibleCompletions } from './seen-activity';
import { TerminalView } from './terminal-view';
import { useScreenPiFocus } from './use-screen-pi-focus';
import { requestPiResponse } from './pi-response-preview';
import { isMcpAppsModule, useMcpAppModules } from './mcp-apps';
import { isLeadPiModule, isParentModule, isSubagentModule, restoreTaskLayout, saveTaskLayout, taskLayoutKey } from './task-layout';
import type { TaskLayout, TaskModule, TaskPreviewModule } from './task-layout';
import { childValue, discoverSubagentTabs, isParentOf, ParentAgentButton, parentValue, SubagentMenu } from './subagent-tabs';

const moduleTitles: Record<'shell' | 'briefing' | 'files' | TaskPreviewModule, string> = {
  shell: 'Shell', briefing: 'Briefing', files: 'Files', 'pi-response': 'Pi response', 'image-preview': 'Image preview',
};
const contains = (value: TaskModule) => (zone: { modules: { value: TaskModule }[] }) => zone.modules.some((module) => module.value === value);
function terminalTarget(module: TaskModule, id: string): TerminalTarget {
  if (isParentModule(module)) return { kind: 'pi-session', key: module.slice(7) };
  if (isSubagentModule(module)) return { kind: 'subagent', id: module.slice(9) };
  return { kind: 'terminal', key: id, program: module === 'shell' ? 'shell' : 'pi' };
}

function matchesAgent({ id, value }: ZoneModule<TaskModule>, { session }: SessionActivity) {
  return session.kind === 'subagent' ? value === childValue(session.id)
    : (value === 'pi' && id === session.terminalKey) || value === parentValue(session.key);
}

type BriefingState = { detail: TaskDetail } | { error: string } | null;

function Briefing({ root, task }: { root: string; task: TaskSummary }) {
  const [state, setState] = useState<BriefingState>(null);

  useEffect(() => {
    if (task.error) return;
    let generation = 0;
    const refresh = () => {
      const request = ++generation;
      void window.workspace.readTask(root, task.id).then(
        (detail) => { if (request === generation) setState({ detail }); },
        (error: unknown) => { if (request === generation) setState({ error: displayError(error) }); },
      );
    };
    const unsubscribe = !task.archived && window.workspace.onTasksChanged((change) => {
      if (change.root === root && change.taskIds.includes(task.id)) refresh();
    });
    refresh();
    return () => { generation++; if (unsubscribe) unsubscribe(); };
  }, [root, task.id, task.archived, task.error]);

  if (task.error) return <p role="alert" className="p-4 text-sm">{task.error}</p>;
  if (!state) return <p className="p-4 text-sm text-muted-foreground">Loading briefing…</p>;
  if ('error' in state || state.detail.error) {
    return <p role="alert" className="p-4 text-sm">{'error' in state ? state.error : state.detail.error}</p>;
  }
  return <ReviewableMarkdown label="Briefing" source={`Briefing for ${task.id}`} text={state.detail.markdown} />;
}

function ReviewableMarkdown({ label, source, text, copyMarkdown }: { label: string; source: string; text: string; copyMarkdown?: boolean }) {
  return <ReviewSurface source={{ label: source, text }}>
    {(onReviewTarget, markedTargets) => <div className="min-h-0 flex-1 overflow-auto"><MarkdownPreview label={label} text={text} copyMarkdown={copyMarkdown} onReviewTarget={onReviewTarget} markedTargets={markedTargets} /></div>}
  </ReviewSurface>;
}

export function TaskScreen({ root, task, active, agents, onCompletionsSeen, piScrollSensitivity }: {
  root: string; task: TaskSummary; active: boolean; agents?: readonly SessionActivity[];
  onCompletionsSeen(ids: readonly string[]): void; piScrollSensitivity: number;
}) {
  const canRun = !task.archived && !task.error;
  const [subagents, setSubagents] = useState<Subagent[]>();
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
  const moduleChoices = [
    ...(canRun ? [{ value: 'pi', label: 'Open Pi terminal' }, { value: 'shell', label: 'Open Shell' }] as const : []),
    { value: 'briefing', label: 'Add Briefing' },
    { value: 'files', label: 'Browse files' },
  ] as const;
  const layoutKey = taskLayoutKey(root, task.id, task.archived);
  const [layout, setLayout] = useState(() => restoreTaskLayout(layoutKey, canRun));
  const { tree, seenSubagents, maximizedZone } = layout;
  useAcknowledgeVisibleCompletions(active, agents, tree, maximizedZone, matchesAgent, onCompletionsSeen);
  const { setTree, setMaximizedZone, close, controls, showPreview } = useZoneLayout<TaskModule, TaskLayout>(setLayout);
  const mcpApps = useMcpAppModules(tree, showPreview, close);
  useEffect(() => {
    if (canRun && subagents) setLayout((current) => {
      const next = discoverSubagentTabs(current, subagents);
      return next === current ? current : { ...current, ...next };
    });
  }, [canRun, subagents, tree]);
  const [response, setResponse] = useState<{ href: string; markdown: string }>();
  const [image, setImage] = useState<{ key: string; source: ImageSource }>();
  useEffect(() => {
    if (!findZone(tree, contains('image-preview'))) setImage(undefined);
  }, [tree]);
  const [layoutSaveFailed, setLayoutSaveFailed] = useState(false);
  const [lastPi, setLastPi] = useState<string>();
  const [terminalFocus, setTerminalFocus] = useState<{ moduleId: string; source: 'draft' | 'activation' }>();
  useScreenPiFocus(active, tree, maximizedZone, (value) => isLeadPiModule(value) || isSubagentModule(value), (moduleId) => {
    setTerminalFocus((current) => current?.source === 'draft' ? current : moduleId ? { moduleId, source: 'activation' } : undefined);
  });
  const lastPiZone = lastPi && findZone(tree, (zone) => zone.modules.some(({ id, value }) => id === lastPi && isLeadPiModule(value)));
  const piZone = lastPiZone || findZone(tree, (zone) => zone.modules.some(({ value, id }) => isLeadPiModule(value) && id === zone.activeId))
    || findZone(tree, (zone) => zone.modules.some(({ value }) => isLeadPiModule(value)));
  const piModule = piZone?.modules.find(({ id, value }) => id === (lastPiZone ? lastPi : piZone.activeId) && isLeadPiModule(value))
    ?? piZone?.modules.find(({ value }) => isLeadPiModule(value));
  const piModuleId = piModule?.id;
  const parentSessionKey = isParentModule(piModule?.value) ? piModule.value.slice(7) : undefined;
  const piTarget = useMemo<PiTarget | undefined>(() => parentSessionKey ? { kind: 'pi-session', key: parentSessionKey }
    : piModuleId ? { kind: 'terminal', key: piModuleId } : undefined, [parentSessionKey, piModuleId]);
  const insertReview = useCallback((text: string) => window.workspace.insertPiDraft(root, task.id, text, piTarget), [root, task.id, piTarget]);
  const appendSelection = useCallback(async (text: string) => {
    await window.workspace.appendPiDraft(root, task.id, text, piTarget);
    if (piModuleId) setTerminalFocus({ moduleId: piModuleId, source: 'draft' });
  }, [root, task.id, piModuleId, piTarget]);

  useLayoutEffect(() => {
    if (task.error) return;
    try {
      saveTaskLayout(layoutKey, { tree, maximizedZone, seenSubagents });
      setLayoutSaveFailed(false);
    } catch { setLayoutSaveFailed(true); }
  }, [layoutKey, tree, maximizedZone, seenSubagents, task.error]);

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

  function openResponse(moduleId: string, href: string, markdown: string) {
    setResponse({ href, markdown });
    showPreview(moduleId, 'pi-response');
  }

  function openImage(moduleId: string, source: ImageSource) {
    setImage({ key: crypto.randomUUID(), source });
    showPreview(moduleId, 'image-preview');
  }

  function add(id: string, value: TaskModule) {
    const module = { id: crypto.randomUUID(), value };
    if (value === 'pi' || value === 'shell') setTerminalFocus({ moduleId: module.id, source: 'activation' });
    setTree((current) => addModule(current, id, module));
  }

  function goToAgent(sourceZone: string, value: TaskModule, matches: (entry: ZoneModule<TaskModule>) => boolean) {
    const zone = findZone(tree, ({ modules }) => modules.some(matches));
    const existing = zone?.modules.find(matches);
    const module = existing ?? { id: crypto.randomUUID(), value };
    const zoneId = zone?.id ?? sourceZone;
    if (maximizedZone && maximizedZone !== zoneId) setMaximizedZone(undefined);
    setTree((current) => existing ? activateModule(current, zoneId, module.id) : addModule(current, zoneId, module));
    setTerminalFocus({ moduleId: module.id, source: 'activation' });
  }

  function renderAgentIndicator(module: ZoneModule<TaskModule>) {
    const agent = agents?.findLast((agent) => matchesAgent(module, agent));
    return agent ? <AgentIndicators activities={[agent.activity]} /> : null;
  }

  function renderAgentActions(module: ZoneModule<TaskModule>, zoneId: string) {
    if (isSubagentModule(module.value)) {
      const child = subagents?.find(({ id }) => childValue(id) === module.value);
      const key = child?.parentKey;
      return child && key ? <ParentAgentButton onClick={() => goToAgent(zoneId, parentValue(key), (entry) => isParentOf(entry, child))} /> : null;
    }
    const children = subagents?.filter((child) => isParentOf(module, child));
    return children?.length ? <SubagentMenu children={children.map((child) => ({
      ...child, activity: agents?.find(({ session, address }) => session.kind === 'subagent' && address === child.address)?.activity ?? child.activity,
    }))} onSelect={({ id }) => {
      const value = childValue(id);
      goToAgent(zoneId, value, (entry) => entry.value === value);
    }} /> : null;
  }

  return (
    <ReviewProvider insert={insertReview} appendSelection={appendSelection}><div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {layoutSaveFailed && <p role="status" className="px-2 text-xs text-muted-foreground">Could not save this task layout.</p>}
      {mcpApps.closeError && <p role="alert" className="px-2 text-xs">{mcpApps.closeError}</p>}
      <ZoneLayout<TaskModule>
        tree={tree}
        maximizedZone={maximizedZone}
        {...controls}
        onCloseModule={(zoneId, moduleId) => mcpApps.dismiss(zoneId, moduleId, () => controls.onCloseModule(zoneId, moduleId))}
        onCloseZone={(zoneId) => mcpApps.dismiss(zoneId, undefined, () => controls.onCloseZone(zoneId))}
        moduleChoices={moduleChoices}
        onAddModule={add}
        onEnterModule={({ id, value }) => setTerminalFocus(isLeadPiModule(value) || isSubagentModule(value) || value === 'shell'
          ? { moduleId: id, source: 'activation' } : undefined)}
        showTabMenu={(x, y, canDetach, attachment) => window.workspace.showTabMenu(root, x, y, canDetach, attachment)}
        moduleTitle={(module) => module === 'pi' || isParentModule(module) ? task.id : isSubagentModule(module)
          ? subagents?.find(({ id }) => childValue(id) === module)?.name ?? 'Subagent' : isMcpAppsModule(module) ? 'MCP Apps' : moduleTitles[module]}
        renderTabIndicator={renderAgentIndicator}
        renderTabActions={renderAgentActions}
        moduleHandlesClose={(module) => isLeadPiModule(module) || isSubagentModule(module) || module === 'shell'}
        renderModule={(module, { moduleId, zoneId, selected, actionsHost, onAttachmentChange }) => module === 'briefing'
          ? <Briefing root={root} task={task} />
          : module === 'files' ? <FileBrowser root={root} taskId={task.id} />
          : module === 'pi-response'
            ? response && <ReviewableMarkdown key={response.href} label="Pi response" source={response.href} text={response.markdown} copyMarkdown />
          : module === 'image-preview'
            ? image && <ImageViewer key={image.key} image={image.source} label={moduleTitles['image-preview']} alt="Terminal image" />
            : isMcpAppsModule(module) ? mcpApps.render(module) : <TerminalView root={root} context={{ kind: 'task', id: task.id }} target={terminalTarget(module, moduleId)} actionsHost={actionsHost}
          onClose={() => close(moduleId)} piScrollSensitivity={piScrollSensitivity} onAttachmentChange={onAttachmentChange}
          onLinkActivate={module === 'shell' ? undefined : async ({ attachment, href, signal }) => {
            const response = await requestPiResponse(window.workspace, attachment, href);
            // Resolve the current zone in case the terminal moved while Pi was replying.
            if (response && !signal.aborted) openResponse(moduleId, response.href, response.markdown);
          }}
          onImageActivate={(source) => openImage(moduleId, source)}
          onMcpApps={(snapshot) => mcpApps.update(moduleId, snapshot)}
          onFocus={isLeadPiModule(module) ? () => setLastPi(moduleId) : undefined}
          focusWhenAttached={active && selected && moduleId === terminalFocus?.moduleId && (!maximizedZone || maximizedZone === zoneId)}
          onFocusHandled={() => setTerminalFocus((current) => current?.moduleId === moduleId ? undefined : current)} />}
        renderEmpty={(id) => (
          <div className="flex flex-wrap gap-2 p-4">
            {moduleChoices.map(({ value, label }) => (
              <button key={value} type="button" className="action" onClick={() => add(id, value)}>{label}</button>
            ))}
          </div>
        )}
      />
    </div></ReviewProvider>
  );
}
