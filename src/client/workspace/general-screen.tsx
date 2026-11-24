import { useLayoutEffect, useState } from 'react';
import { isTerminalKey } from '../../shared/desktop-api';
import type { SessionActivity } from '../../shared/desktop-api';
import type { ImageSource } from '../image-source';
import { ZoneLayout } from '../layout/zone-layout';
import { decodeZoneTree, persistedZoneLayout } from '../layout/zone-layout-storage';
import { addModule, createZone, findZone } from '../layout/zone-tree';
import type { ZoneModule } from '../layout/zone-tree';
import { useZoneLayout } from '../layout/use-zone-layout';
import type { ZoneLayoutState } from '../layout/use-zone-layout';
import { ImageViewer } from '../ui/image-viewer';
import { MarkdownPreview } from '../ui/markdown-preview';
import { AgentIndicators } from './agent-indicators';
import { useAcknowledgeVisibleCompletions } from './seen-activity';
import { FileBrowser } from './file-browser';
import { requestPiResponse } from './pi-response-preview';
import { isMcpAppsModule, useMcpAppModules, type McpAppsModule } from './mcp-apps';
import { TerminalView } from './terminal-view';
import { useScreenPiFocus } from './use-screen-pi-focus';

const choices = [
  { value: 'pi', label: 'Open Pi terminal' },
  { value: 'shell', label: 'Open Shell' },
  { value: 'files', label: 'Browse files' },
] as const;

type StartModule = typeof choices[number]['value'];
type GeneralModule = StartModule | 'pi-response' | 'image-preview' | McpAppsModule;
type GeneralLayout = ZoneLayoutState<GeneralModule>;
const titles: Record<Exclude<GeneralModule, McpAppsModule>, string> = { pi: 'Pi', shell: 'Shell', files: 'Files', 'pi-response': 'Pi response', 'image-preview': 'Image preview' };
const isStartModule = (value: unknown): value is StartModule => choices.some((choice) => choice.value === value);

const storageKey = (root: string, id: string) => `workspace-general-layout:v1:${JSON.stringify([root, id])}`;

export function forgetGeneralLayout(root: string, id: string) {
  try { localStorage.removeItem(storageKey(root, id)); } catch { /* The closed screen is no longer listed. */ }
}

function restoreLayout(key: string): GeneralLayout {
  try {
    const raw = localStorage.getItem(key);
    if (raw && raw.length <= 256 * 1024) {
      const { tree: saved, maximizedZone } = JSON.parse(raw);
      const tree = decodeZoneTree<GeneralModule>(saved, isTerminalKey, isStartModule);
      if (tree) return { tree, maximizedZone: findZone(tree, ({ id }) => id === maximizedZone)?.id };
    }
  } catch { /* Unavailable or invalid storage falls back to a fresh layout. */ }
  return { tree: createZone(crypto.randomUUID(), { id: crypto.randomUUID(), value: 'pi' }) };
}

function matchesAgent({ id, value }: ZoneModule<GeneralModule>, { session }: SessionActivity) {
  return value === 'pi' && session.kind === 'pi-session' && session.terminalKey === id;
}

export function GeneralScreen({ root, id, active, agents, onCompletionsSeen, piScrollSensitivity }: {
  root: string; id: string; active: boolean; agents?: readonly SessionActivity[];
  onCompletionsSeen(ids: readonly string[]): void; piScrollSensitivity: number;
}) {
  const key = storageKey(root, id);
  const [layout, setLayout] = useState(() => restoreLayout(key));
  const [saveFailed, setSaveFailed] = useState(false);
  const [focusModule, setFocusModule] = useState<string>();
  useScreenPiFocus(active, layout.tree, layout.maximizedZone, (value) => value === 'pi', setFocusModule);
  const [response, setResponse] = useState<{ href: string; markdown: string }>();
  const [image, setImage] = useState<{ key: string; source: ImageSource }>();
  const { controls, close, setTree, showPreview } = useZoneLayout<GeneralModule, GeneralLayout>(setLayout);
  const mcpApps = useMcpAppModules(layout.tree, showPreview, close);
  useAcknowledgeVisibleCompletions(active, agents, layout.tree, layout.maximizedZone, matchesAgent, onCompletionsSeen);

  useLayoutEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(persistedZoneLayout(layout, isStartModule)));
      setSaveFailed(false);
    } catch { setSaveFailed(true); }
  }, [key, layout]);

  function add(zoneId: string, value: GeneralModule) {
    const id = crypto.randomUUID();
    if (value === 'pi' || value === 'shell') setFocusModule(id);
    setTree((tree) => addModule(tree, zoneId, { id, value }));
  }

  return <>
    {saveFailed && <p role="status" className="px-2 text-xs text-muted-foreground">Could not save this screen layout.</p>}
    {mcpApps.closeError && <p role="alert" className="px-2 text-xs">{mcpApps.closeError}</p>}
    <ZoneLayout<GeneralModule> tree={layout.tree} maximizedZone={layout.maximizedZone} {...controls} moduleChoices={choices} onAddModule={add}
      onCloseModule={(zoneId, moduleId) => mcpApps.dismiss(zoneId, moduleId, () => controls.onCloseModule(zoneId, moduleId))}
      onCloseZone={(zoneId) => mcpApps.dismiss(zoneId, undefined, () => controls.onCloseZone(zoneId))}
      onEnterModule={({ id, value }) => setFocusModule(value === 'pi' || value === 'shell' ? id : undefined)}
      showTabMenu={(x, y, canDetach, attachment) => window.workspace.showTabMenu(root, x, y, canDetach, attachment)}
      moduleTitle={(module) => isMcpAppsModule(module) ? 'MCP Apps' : titles[module]}
      renderTabIndicator={(module) => {
        const agent = agents?.findLast((agent) => matchesAgent(module, agent));
        return agent ? <AgentIndicators activities={[agent.activity]} /> : null;
      }}
      renderEmpty={(zoneId) => <div className="flex flex-wrap gap-2 p-4">
        {choices.map(({ value, label }) => <button key={value} type="button" className="action" onClick={() => add(zoneId, value)}>{label}</button>)}
      </div>}
      moduleHandlesClose={(module) => module === 'pi' || module === 'shell'}
      renderModule={(module, { moduleId, zoneId, selected, actionsHost, onAttachmentChange }) => {
        if (module === 'files') return <FileBrowser root={root} taskId={null} />;
        if (module === 'pi-response') return response && <div className="min-h-0 flex-1 overflow-auto">
          <MarkdownPreview key={response.href} label="Pi response" text={response.markdown} copyMarkdown />
        </div>;
        if (module === 'image-preview') return image && <ImageViewer key={image.key} image={image.source} label="Image preview" alt="Terminal image" />;
        if (isMcpAppsModule(module)) return mcpApps.render(module);
        return <TerminalView root={root} context={{ kind: 'workspace', id }} target={{ kind: 'terminal', key: moduleId, program: module }}
          actionsHost={actionsHost} piScrollSensitivity={piScrollSensitivity} onClose={() => close(moduleId)} onAttachmentChange={onAttachmentChange}
          focusWhenAttached={active && selected && focusModule === moduleId && (!layout.maximizedZone || layout.maximizedZone === zoneId)}
          onFocusHandled={() => setFocusModule((current) => current === moduleId ? undefined : current)}
          onLinkActivate={module === 'pi' ? async ({ attachment, href, signal }) => {
            const response = await requestPiResponse(window.workspace, attachment, href);
            if (response && !signal.aborted) { setResponse(response); showPreview(moduleId, 'pi-response'); }
          } : undefined}
          onMcpApps={(snapshot) => mcpApps.update(moduleId, snapshot)}
          onImageActivate={(source) => { setImage({ key: crypto.randomUUID(), source }); showPreview(moduleId, 'image-preview'); }} />;
      }} />
  </>;
}
