import { useLayoutEffect, useState } from 'react';
import { Globe } from 'lucide-react';
import { BrowserLinkNavigation } from '../browser-link-navigation';
import { useAgentBrowserRequests, useBrowserLinks } from './browser-links';
import type { BrowserPlacementRequest } from '../../shared/browser';
import { BrowserView, type BrowserPiChoice, type BrowserTabInfo } from './browser-view';
import { readBrowserUrls, restoreBrowserLayout } from './browser-layout';
import { isTerminalKey } from '../../shared/desktop-api';
import type { SessionActivity } from '../../shared/desktop-api';
import { type PiSourceNavigation, usePiSource } from './pi-source';
import { ZoneLayout } from '../layout/zone-layout';
import { decodeZoneTree, persistedZoneLayout } from '../layout/zone-layout-storage';
import { activateModule, addModule, createZone, findZone } from '../layout/zone-tree';
import type { ZoneModule, ZoneTree } from '../layout/zone-tree';
import { useZoneLayout } from '../layout/use-zone-layout';
import { forgetPreviewHistory, isPreviewModule, readFilePreviews, type PreviewLayout } from './preview-history';
import { UnavailablePreview, useWorkspacePreviews } from './workspace-previews';
import { CanvasPreview, useCanvasPreview } from './canvas-preview';
import { ImageViewer } from '../ui/image-viewer';
import { MarkdownPreview } from '../ui/markdown-preview';
import { agentSignals } from './agent-activity';
import { useAcknowledgeVisibleCompletions } from './seen-activity';
import { FileBrowser } from './file-browser';
import { HtmlBrowser, htmlBrowserTitle, openHtmlBrowser, type HtmlBrowserModule } from './html-browser';
import { useFileDraftRecipients } from './file-draft-recipients';
import { decodePiHistoryState, isPiHistoryModule, PiHistoryView, usePiHistoryModules, type PiHistoryModule } from './pi-history';
import { isMcpAppsModule, useMcpAppModules, type McpAppsModule } from './mcp-apps';
import { TerminalView } from './terminal-view';
import { TerminalObserver, terminalObserverTitle } from './terminal-observer';
import { isTerminalLink, type TerminalLink } from '../../shared/workspace-links';
import { useScreenPiFocus } from './use-screen-pi-focus';

const choices = [
  { value: 'pi', label: 'Open Pi terminal' },
  { value: 'shell', label: 'Open Shell' },
  { value: 'files', label: 'Browse files' },
  { value: 'browser', label: 'Open Browser' },
] as const;

type StartModule = typeof choices[number]['value'];
type GeneralModule = StartModule | 'pi-response' | 'image-preview' | 'canvas-preview' | McpAppsModule | PiHistoryModule | TerminalLink | HtmlBrowserModule;
type GeneralLayout = PreviewLayout<GeneralModule> & { browserUrls: Record<string, string> };
const titles: Record<Exclude<GeneralModule, McpAppsModule | PiHistoryModule | TerminalLink | HtmlBrowserModule>, string> = { pi: 'Pi', shell: 'Shell', files: 'Files', 'pi-response': 'Pi response', 'image-preview': 'Image preview', 'canvas-preview': 'Canvas', browser: 'Browser' };
const isStartModule = (value: unknown): value is StartModule => choices.some((choice) => choice.value === value);
const piModules = (tree: ZoneTree<GeneralModule>): ZoneModule<GeneralModule>[] => tree.kind === 'split'
  ? [...piModules(tree.first), ...piModules(tree.second)] : tree.modules.filter(({ value }) => value === 'pi');

const storageKey = (root: string, id: string) => `workspace-general-layout:v1:${JSON.stringify([root, id])}`;

export function forgetGeneralLayout(root: string, id: string) {
  const key = storageKey(root, id);
  try { localStorage.removeItem(key); } catch { /* The closed screen is no longer listed. */ }
  void forgetPreviewHistory(key).catch(() => {});
}

function restoreLayout(key: string, startWithPi: boolean): GeneralLayout {
  try {
    const raw = localStorage.getItem(key);
    if (raw && raw.length <= 256 * 1024) {
      const { tree: saved, maximizedZone, filePreviews, browserUrls } = JSON.parse(raw);
      const tree = decodeZoneTree<GeneralModule>(saved, isTerminalKey, (value): value is GeneralModule => isStartModule(value) || isPreviewModule(value) || isPiHistoryModule(value), 'inbox', decodePiHistoryState);
      if (tree) return { ...restoreBrowserLayout(tree, browserUrls), filePreviews: readFilePreviews(tree, filePreviews),
        maximizedZone: findZone(tree, ({ id }) => id === maximizedZone)?.id };
    }
  } catch { /* Unavailable or invalid storage falls back to a fresh layout. */ }
  return { browserUrls: {}, filePreviews: {}, tree: createZone(crypto.randomUUID(), startWithPi ? { id: crypto.randomUUID(), value: 'pi' } : undefined) };
}

function matchesAgent({ id, value }: ZoneModule<GeneralModule>, { session }: Pick<SessionActivity, 'session'>) {
  return value === 'pi' && session.kind === 'pi-session' && session.terminalKey === id;
}

export function GeneralScreen({ root, id, active, visited, agents, onCompletionsSeen, piScrollSensitivity, piNavigation, browserRequests, onBrowserRequestHandled }: {
  root: string; id: string; active: boolean; visited: boolean; agents?: readonly SessionActivity[]; piNavigation?: PiSourceNavigation;
  browserRequests?: readonly BrowserPlacementRequest[]; onBrowserRequestHandled?(id: string): void;
  onCompletionsSeen(ids: readonly string[]): void; piScrollSensitivity: number;
}) {
  const key = storageKey(root, id);
  const [layout, setLayout] = useState(() => restoreLayout(key, !piNavigation));
  const [saveFailed, setSaveFailed] = useState(false);
  const [terminalFocus, setTerminalFocus] = useState<{ moduleId: string }>();
  const setFocusModule = (moduleId?: string) => setTerminalFocus(moduleId ? { moduleId } : undefined);
  useScreenPiFocus(active, layout.tree, layout.maximizedZone, (value) => value === 'pi', setFocusModule);
  usePiSource<GeneralModule, GeneralLayout>(active, piNavigation, layout, setLayout, ({ source, live }) => {
    const { session } = source;
    const id = session.kind === 'pi-session' ? session.terminalKey : undefined;
    if (!live || !id) return;
    return { matches: entry => matchesAgent(entry, source), create: () => ({ id, value: 'pi' }) };
  }, setFocusModule);
  const { controls, close, setTree, showPreview, setMaximizedZone } = useZoneLayout<GeneralModule, GeneralLayout>(setLayout);
  const [piAttachments, setPiAttachments] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [browserTabs, setBrowserTabs] = useState<ReadonlyMap<string, BrowserTabInfo>>(() => new Map());
  const browserTerminals = piModules(layout.tree).flatMap(({ id, title }): BrowserPiChoice[] => {
    const attachment = piAttachments.get(id);
    return attachment ? [{ moduleId: id, attachment, label: title ?? 'Pi' }] : [];
  });
  const browserLinks = useBrowserLinks({ root, workspaceTabId: id }, active, browserTerminals,
    (source, id) => showPreview(source, 'browser', { newInstanceId: id }));
  useAgentBrowserRequests(browserRequests, request => showPreview(request.moduleId, 'browser', {
    automatic: !active, fallbackToFirst: true, newInstanceId: request.id,
  }), onBrowserRequestHandled);
  const previews = useWorkspacePreviews<GeneralModule, GeneralLayout>(key, setLayout, showPreview);
  const { canvas, openCanvas } = useCanvasPreview(showPreview);
  const { image, response } = previews;
  const mcpApps = useMcpAppModules(layout.tree, showPreview, close);
  const history = usePiHistoryModules(layout.tree, showPreview, agents, matchesAgent);
  const fileDrafts = useFileDraftRecipients(root, { kind: 'workspace', id }, focusSource);
  const fileRecipients = fileDrafts.choices(piModules(layout.tree).map(({ id, title }) => ({ moduleId: id, label: `${title ?? 'Pi'} · ${id.slice(0, 8)}` })));
  useAcknowledgeVisibleCompletions(active, agents, layout.tree, layout.maximizedZone, matchesAgent, onCompletionsSeen);

  useLayoutEffect(() => {
    try {
      const saved = persistedZoneLayout(layout, (value) => !isMcpAppsModule(value) && !isTerminalLink(value) && value !== 'canvas-preview' && value !== 'html-browser');
      localStorage.setItem(key, JSON.stringify({ ...saved, browserUrls: readBrowserUrls(saved.tree, layout.browserUrls),
        filePreviews: readFilePreviews(saved.tree, layout.filePreviews) }));
      setSaveFailed(false);
    } catch { setSaveFailed(true); }
  }, [key, layout]);

  function add(zoneId: string, value: GeneralModule) {
    const id = crypto.randomUUID();
    if (value === 'pi' || value === 'shell') setFocusModule(id);
    setTree((tree) => addModule(tree, zoneId, { id, value }));
  }

  function focusSource(moduleId: string) {
    const zone = findZone(layout.tree, ({ modules }) => modules.some(({ id }) => id === moduleId));
    if (!zone) return;
    if (layout.maximizedZone && layout.maximizedZone !== zone.id) setMaximizedZone(undefined);
    setTree((tree) => activateModule(tree, zone.id, moduleId));
    setFocusModule(moduleId);
  }

  return <BrowserLinkNavigation.Provider value={browserLinks.follow}>
    {saveFailed && <p role="status" className="px-2 text-xs text-muted-foreground">Could not save this screen layout.</p>}
    {previews.error && <p role="status" className="px-2 text-xs text-muted-foreground">{previews.error}</p>}
    {mcpApps.closeError && <p role="alert" className="px-2 text-xs">{mcpApps.closeError}</p>}
    <ZoneLayout<GeneralModule> tree={layout.tree} maximizedZone={layout.maximizedZone} {...controls} moduleChoices={choices} onAddModule={add}
      onCloseModule={(zoneId, moduleId) => mcpApps.dismiss(zoneId, moduleId, () => controls.onCloseModule(zoneId, moduleId))}
      onCloseZone={(zoneId) => mcpApps.dismiss(zoneId, undefined, () => controls.onCloseZone(zoneId))}
      onEnterModule={({ id, value }) => setFocusModule(value === 'pi' || value === 'shell' ? id : undefined)}
      showTabMenu={(x, y, canDetach, attachment) => window.workspace.showTabMenu(root, x, y, canDetach, attachment)}
      onOpenPiHistory={history.open}
      moduleReference={history.sourceModuleId}
      renderTabIcon={({ value, id }) => value === 'html-browser' || value === 'browser' && !browserTabs.get(id)?.loading ? <Globe size={14} aria-hidden="true" /> : null}
      moduleTitle={(module, id, state) => module === 'browser' ? browserTabs.get(id)?.title || 'Browser' : isMcpAppsModule(module) ? 'MCP Apps' : isPiHistoryModule(module) ? 'Pi History'
        : isTerminalLink(module) ? terminalObserverTitle(module) : module === 'html-browser' ? htmlBrowserTitle(state) : titles[module]}
      moduleSignals={(module) => module.value === 'browser' ? (browserTabs.get(module.id)?.loading ? ['browser-loading'] : [])
        : agentSignals(agents?.findLast((agent) => matchesAgent(module, agent))?.activity)}
      renderEmpty={(zoneId) => <div className="flex flex-wrap gap-2 p-4">
        {choices.map(({ value, label }) => <button key={value} type="button" className="action" onClick={() => add(zoneId, value)}>{label}</button>)}
      </div>}
      moduleHandlesClose={(module) => module === 'pi' || module === 'shell'}
      renderModule={(module, { moduleId, zoneId, selected, state, restartRevision, actionsHost, setCloseAction, onAttachmentChange }) => {
        if (module === 'files') return <FileBrowser root={root} taskId={null} selected={layout.filePreviews[moduleId]} fileRecipients={fileRecipients}
          onSelect={(path) => previews.selectFile(moduleId, path)} onOpenHtml={path => openHtmlBrowser(showPreview, moduleId, path)} toolbarEnd={previews.menu(moduleId, module)} />;
        if (module === 'html-browser') return <HtmlBrowser root={root} state={state} visible={active && selected && (!layout.maximizedZone || layout.maximizedZone === zoneId)} />;
        if (module === 'browser') return <BrowserView root={root} workspaceTabId={id} id={moduleId}
          requested={browserRequests?.some(({ id }) => id === moduleId)} onRequestResult={(mounted) => {
            if (!mounted) close(moduleId);
            onBrowserRequestHandled?.(moduleId);
          }}
          visible={active && selected && (!layout.maximizedZone || layout.maximizedZone === zoneId)}
          piTerminals={browserTerminals} takeLink={browserLinks.take} initialUrl={layout.browserUrls[moduleId]}
          onTabInfo={(info) => setBrowserTabs(current => {
            const previous = current.get(moduleId);
            if (previous?.title === info?.title && previous?.loading === info?.loading) return current;
            const next = new Map(current);
            if (info) next.set(moduleId, info);
            else next.delete(moduleId);
            return next;
          })}
          onNavigate={(url) => setLayout(current => {
            if (current.browserUrls[moduleId] === url
              || !findZone(current.tree, zone => zone.modules.some(entry => entry.id === moduleId))) return current;
            return { ...current, browserUrls: { ...current.browserUrls, [moduleId]: url } };
          })} />;
        if (module === 'pi-response') return response ? <div key={response.href} className="min-h-0 flex-1 overflow-auto">
          <MarkdownPreview label="Pi response" text={response.markdown} copyMarkdown toolbarEnd={previews.menu(moduleId, module)} />
        </div> : <UnavailablePreview loading={previews.loading} toolbarEnd={previews.menu(moduleId, module)} />;
        if (module === 'image-preview') return image ? <ImageViewer key={image.id} image={image} label="Image preview" alt="Terminal image"
          toolbarEnd={previews.menu(moduleId, module)} /> : <UnavailablePreview loading={previews.loading} toolbarEnd={previews.menu(moduleId, module)} />;
        if (module === 'canvas-preview') return canvas && <CanvasPreview key={canvas.key} root={root} artifact={canvas}
          visible={active && selected && (!layout.maximizedZone || layout.maximizedZone === zoneId)} />;
        if (isMcpAppsModule(module)) return mcpApps.render(module, active && selected && (!layout.maximizedZone || layout.maximizedZone === zoneId) ? {
          onOpenLink: (url) => browserLinks.openUnshared(moduleId, url),
          onReturnToPi(source) { if ('moduleId' in source) focusSource(source.moduleId); },
        } : undefined);
        if (isPiHistoryModule(module)) {
          const view = history.viewFor(module, state);
          return view ? <PiHistoryView key={view.sessionId} view={view}
            visible={active && selected && (!layout.maximizedZone || layout.maximizedZone === zoneId)}
            focusSource={focusSource} onImage={(source) => previews.openImage(moduleId, source)} />
            : <p role="status" className="p-3 text-sm text-muted-foreground">No saved Pi conversation.</p>;
        }
        if (!visited) return null;
        if (isTerminalLink(module)) return <TerminalObserver root={root} context={{ kind: 'workspace', id }} href={module} state={state} actionsHost={actionsHost}
          visible={active && selected && (!layout.maximizedZone || layout.maximizedZone === zoneId)} />;
        return <TerminalView key={restartRevision} root={root} context={{ kind: 'workspace', id }} target={{ kind: 'terminal', key: moduleId, program: module }}
          visible={active && selected && (!layout.maximizedZone || layout.maximizedZone === zoneId)}
          attachFromSource={restartRevision === undefined && piNavigation?.live && matchesAgent({ id: moduleId, value: module }, piNavigation.source) ? piNavigation.target : undefined}
          actionsHost={actionsHost} setCloseAction={setCloseAction} piScrollSensitivity={piScrollSensitivity} onClose={() => close(moduleId)} onAttachmentChange={(id, browserAvailable) => {
            onAttachmentChange(id);
            if (module !== 'pi') return;
            const attachment = browserAvailable ? id : undefined;
            setPiAttachments(current => {
              if (current.get(moduleId) === attachment) return current;
              const next = new Map(current);
              if (attachment) next.set(moduleId, attachment);
              else next.delete(moduleId);
              return next;
            });
          }}
          focusWhenAttached={active && selected && terminalFocus?.moduleId === moduleId && (!layout.maximizedZone || layout.maximizedZone === zoneId) ? terminalFocus : undefined}
          onFocusHandled={() => setTerminalFocus((current) => current === terminalFocus ? undefined : current)}
          onOpenTerminalLink={(href, attachment) => showPreview(moduleId, href, { state: { source: attachment } })}
          onLinkActivate={module === 'pi' ? link => previews.followPiLink(moduleId, link) : undefined}
          onMcpApps={(snapshot) => mcpApps.update(moduleId, snapshot)}
          onOpenHistory={(ref) => history.open(moduleId, ref)}
          onPiConversationChange={(ref) => {
            history.connectionChanged(moduleId, ref);
            fileDrafts.update(moduleId, ref);
          }}
          onImageActivate={(source) => previews.openImage(moduleId, source)}
          onCanvasActivate={(artifact) => openCanvas(moduleId, artifact)} />;
      }} />
  </BrowserLinkNavigation.Provider>;
}
