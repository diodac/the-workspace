import { useCallback, useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { Button } from '@/ui/shadcn/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/ui/shadcn/tabs';
import type { McpApp } from '../../shared/mcp-app';
import { findZone, type ZoneTree } from '../layout/zone-tree';
import { displayError } from './display-error';

export type McpAppsModule = `mcp-apps:${string}`;
export const isMcpAppsModule = (value: string): value is McpAppsModule => value.startsWith('mcp-apps:');
export type McpAppsSnapshot = { attachment: string; apps: McpApp[] };
const moduleValue = (id: string): McpAppsModule => `mcp-apps:${id}`;

export function useMcpAppModules<Module extends string>(tree: ZoneTree<Module | McpAppsModule>,
  show: (source: string, value: McpAppsModule, automatic: boolean) => void, close: (moduleId: string) => void) {
  const [snapshots, setSnapshots] = useState<Record<string, McpAppsSnapshot>>({});
  const [closeError, setCloseError] = useState<string>();
  useEffect(() => {
    function removeClosed(node: ZoneTree<Module | McpAppsModule>) {
      if (node.kind === 'split') { removeClosed(node.first); removeClosed(node.second); return; }
      for (const { value, id } of node.modules) if (isMcpAppsModule(value) && !snapshots[value]) close(id);
    }
    removeClosed(tree);
  }, [tree, snapshots, close]);

  function update(source: string, snapshot: McpAppsSnapshot) {
    const value = moduleValue(source);
    setSnapshots((previous) => {
      if (snapshot.apps.length) return { ...previous, [value]: snapshot };
      if (previous[value]?.attachment !== snapshot.attachment) return previous;
      const next = { ...previous };
      delete next[value];
      return next;
    });
    if (snapshot.apps.length) show(source, value, true);
  }

  function dismiss(zoneId: string, moduleId: string | undefined, done: () => void) {
    const requests = (findZone(tree, (zone) => zone.id === zoneId)?.modules ?? []).flatMap(({ id, value }) => {
      if (moduleId && id !== moduleId) return [];
      const snapshot = snapshots[isMcpAppsModule(value) ? value : moduleValue(id)];
      return snapshot ? snapshot.apps.map(({ id }) => window.workspace.closePiMcpApp(snapshot.attachment, id)) : [];
    });
    if (!requests.length) { done(); return; }
    setCloseError(undefined);
    void Promise.all(requests).then(done, (error: unknown) => setCloseError(displayError(error)));
  }

  function render(value: McpAppsModule) {
    const snapshot = snapshots[value];
    return snapshot && <McpAppsView key={snapshot.attachment} snapshot={snapshot} />;
  }
  return { update, dismiss, render, closeError };
}

function label(app: McpApp) { return `${app.server} · ${app.tool}`; }
const darkModeQuery = '(prefers-color-scheme: dark)';

function workspaceTheme(systemDark = window.matchMedia(darkModeQuery).matches) {
  const preference = document.documentElement.dataset.theme;
  return preference === 'dark' || (preference !== 'light' && systemDark) ? 'dark' : 'light';
}

function McpAppFrame({ app, hidden }: { app: McpApp; hidden: boolean }) {
  const frame = useRef<HTMLIFrameElement>(null);
  // Keep the initial URL stable so theme changes do not reload the widget.
  const [src] = useState(() => `${app.url}&workspaceTheme=${workspaceTheme()}`);
  const origin = new URL(src).origin;
  const sendTheme = useCallback((systemDark?: boolean) => {
    frame.current?.contentWindow?.postMessage({ type: 'workspace:mcp-apps:theme:v1', theme: workspaceTheme(systemDark) }, origin);
  }, [origin]);

  useEffect(() => {
    const media = window.matchMedia(darkModeQuery);
    const update = () => sendTheme(media.matches);
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    media.addEventListener('change', update);
    return () => { observer.disconnect(); media.removeEventListener('change', update); };
  }, [sendTheme]);

  return <iframe ref={frame} title={label(app)} src={src} referrerPolicy="no-referrer" onLoad={() => sendTheme()}
    sandbox="allow-scripts allow-same-origin allow-forms" className="absolute inset-0 h-full w-full border-0" hidden={hidden} />;
}

function McpAppsView({ snapshot }: { snapshot: McpAppsSnapshot }) {
  const { attachment, apps } = snapshot;
  const [selected, setSelected] = useState(apps[0]?.id);
  const [error, setError] = useState<string>();
  const active = apps.some(({ id }) => id === selected) ? selected : apps[0]?.id;

  async function close(id: string) {
    setError(undefined);
    try { await window.workspace.closePiMcpApp(attachment, id); }
    catch (error) { setError(displayError(error)); }
  }

  return <Tabs asChild unstyled value={active ?? ''} onValueChange={setSelected} activationMode="manual"
    className="flex min-h-0 flex-1 flex-col">
    <section aria-label="MCP Apps">
      <TabsList unstyled className="flex max-h-32 shrink-0 flex-wrap gap-1 overflow-auto border-b p-2" aria-label="Open MCP Apps">
        {apps.map((app, index) => <div key={app.id} role="presentation" className="flex min-w-0 items-center gap-1">
          <TabsTrigger unstyled className="action max-w-56 truncate" value={app.id} title={label(app)}
            onMouseDown={(event) => {
              if (event.button !== 0 || event.ctrlKey) return;
              // Keep pointer activation on click, not on Radix's mouse-down.
              event.preventDefault();
              event.currentTarget.focus();
            }} onClick={() => setSelected(app.id)}>{index + 1}. {label(app)}</TabsTrigger>
          <Button type="button" variant="compact-ghost" size="icon-xs" className="rounded-sm"
            aria-label={`Close MCP App ${index + 1}: ${label(app)}`} onClick={() => void close(app.id)}>
            <X aria-hidden className="size-3.5" />
          </Button>
        </div>)}
      </TabsList>
      {error && <p role="alert" className="px-2 py-1 text-xs">{error}</p>}
      <div className="relative min-h-0 flex-1">
        {/* Keep each iframe connected in its keyed panel, including while inactive. */}
        {apps.map((app) => <TabsContent key={app.id} unstyled value={app.id} forceMount
          hidden={app.id !== active} tabIndex={-1} className="absolute inset-0">
          <McpAppFrame app={app} hidden={app.id !== active} />
        </TabsContent>)}
      </div>
    </section>
  </Tabs>;
}
