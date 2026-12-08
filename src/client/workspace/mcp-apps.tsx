import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { Button } from '@/ui/shadcn/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/ui/shadcn/tabs';
import type { McpApp } from '../../shared/mcp-app';
import { findZone, type ZoneTree } from '../layout/zone-tree';
import { displayError } from './display-error';

export type McpAppsModule = `mcp-apps:${string}`;
export const isMcpAppsModule = (value: string): value is McpAppsModule => value.startsWith('mcp-apps:');
export type McpAppsSnapshot = { attachment: string; apps: McpApp[] };
type SubagentSnapshot = { root: string; taskId: string; subagentId: string; name: string; apps: McpApp[] };
type Snapshot = McpAppsSnapshot | SubagentSnapshot;
type McpAppSource = { moduleId: string } | { subagentId: string };
type McpAppActions = { onReturnToPi(source: McpAppSource): void; onOpenLink(url: string): boolean };
const snapshotKey = (snapshot: Snapshot) => 'attachment' in snapshot ? snapshot.attachment : snapshot.subagentId;
const closeApp = (snapshot: Snapshot, id: string) => 'attachment' in snapshot
  ? window.workspace.closePiMcpApp(snapshot.attachment, id)
  : window.workspace.closeSubagentMcpApp(snapshot.root, snapshot.taskId, snapshot.subagentId, id);
const moduleValue = (id: string): McpAppsModule => `mcp-apps:${id}`;

export function useMcpAppModules<Module extends string>(tree: ZoneTree<Module | McpAppsModule>,
  show: (source: string | undefined, value: McpAppsModule, options: { automatic: boolean }) => void, close: (moduleId: string) => void) {
  const [snapshots, setSnapshots] = useState<Record<string, Snapshot>>({});
  const [closeError, setCloseError] = useState<string>();
  useEffect(() => {
    function removeClosed(node: ZoneTree<Module | McpAppsModule>) {
      if (node.kind === 'split') { removeClosed(node.first); removeClosed(node.second); return; }
      for (const { value, id } of node.modules) if (isMcpAppsModule(value) && !snapshots[value]) close(id);
    }
    removeClosed(tree);
  }, [tree, snapshots, close]);

  function update(source: string, snapshot: Snapshot, placement?: { anchor?: string }) {
    const value = moduleValue(source);
    setSnapshots((previous) => {
      if (snapshot.apps.length) return { ...previous, [value]: snapshot };
      if (!previous[value] || snapshotKey(previous[value]) !== snapshotKey(snapshot)) return previous;
      const next = { ...previous };
      delete next[value];
      return next;
    });
    if (snapshot.apps.length) show(placement ? placement.anchor : source, value, { automatic: true });
  }

  function dismiss(zoneId: string, moduleId: string | undefined, done: () => void) {
    const requests = (findZone(tree, (zone) => zone.id === zoneId)?.modules ?? []).flatMap(({ id, value }) => {
      if (moduleId && id !== moduleId) return [];
      const snapshot = snapshots[isMcpAppsModule(value) ? value : moduleValue(id)];
      return snapshot ? snapshot.apps.map(({ id }) => closeApp(snapshot, id)) : [];
    });
    if (!requests.length) { done(); return; }
    setCloseError(undefined);
    void Promise.all(requests).then(done, (error: unknown) => setCloseError(displayError(error)));
  }

  function render(value: McpAppsModule, actions?: McpAppActions) {
    const snapshot = snapshots[value];
    if (!snapshot) return;
    const source = 'subagentId' in snapshot ? { subagentId: snapshot.subagentId } : { moduleId: value.slice('mcp-apps:'.length) };
    return <McpAppsView key={snapshotKey(snapshot)} snapshot={snapshot}
      onReturnToPi={actions && (() => actions.onReturnToPi(source))} onOpenLink={actions?.onOpenLink} />;
  }
  function title(value: McpAppsModule) {
    const snapshot = snapshots[value];
    return snapshot && 'name' in snapshot ? `MCP Apps · ${snapshot.name}` : 'MCP Apps';
  }
  return { update, dismiss, render, title, closeError };
}

export function useSubagentMcpApps(root: string, taskId: string, active: boolean,
  children: ReadonlyMap<string, string>, update: (snapshot: SubagentSnapshot) => void) {
  const seen = useRef(new Map<string, string>());
  const publish = useEffectEvent((subagentId: string, apps: McpApp[]) => {
    const name = children.get(subagentId);
    if (name === undefined && apps.length) return;
    const fingerprint = apps.map(({ id }) => id).join(',');
    if ((seen.current.get(subagentId) ?? '') === fingerprint) return;
    if (fingerprint) seen.current.set(subagentId, fingerprint);
    else seen.current.delete(subagentId);
    update({ root, taskId, subagentId, name: name ?? '', apps });
  });
  const hasChildren = children.size > 0;
  useEffect(() => {
    if (!active) return;
    if (!hasChildren) {
      for (const id of seen.current.keys()) publish(id, []);
      return;
    }
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      const snapshots = await window.workspace.getSubagentMcpApps(root, taskId).catch(() => undefined);
      if (stopped) return;
      if (snapshots) {
        const live = new Set<string>();
        for (const { subagentId, apps } of snapshots) {
          live.add(subagentId);
          if (apps) publish(subagentId, apps);
        }
        for (const id of seen.current.keys()) if (!live.has(id)) publish(id, []);
      }
      timer = setTimeout(() => void refresh(), 750);
    }
    void refresh();
    return () => { stopped = true; clearTimeout(timer); };
  }, [root, taskId, active, hasChildren]);
}

function label(app: McpApp) { return `${app.server} · ${app.tool}`; }
const darkModeQuery = '(prefers-color-scheme: dark)';

function workspaceTheme(systemDark = window.matchMedia(darkModeQuery).matches) {
  const preference = document.documentElement.dataset.theme;
  return preference === 'dark' || (preference !== 'light' && systemDark) ? 'dark' : 'light';
}

type FrameActions = { onReturnToPi?: () => void; onOpenLink?: (url: string) => boolean };

function McpAppFrame({ app, hidden, onReturnToPi, onOpenLink }: { app: McpApp; hidden: boolean } & FrameActions) {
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

  const handleMessage = useEffectEvent((event: MessageEvent) => {
    const element = frame.current;
    if (!element || event.source !== element.contentWindow || event.origin !== origin) return;
    if (event.data?.type === 'workspace:mcp-apps:return-to-pi:v1') onReturnToPi?.();
    if (event.data?.type !== 'workspace:mcp-apps:open-link:v1' || event.ports.length !== 1) return;
    const [reply] = event.ports;
    const { url, modified } = event.data;
    const isActive = () => element.isConnected && !element.closest('[hidden]') && document.activeElement === element;
    void (async () => {
      let ok = false;
      try {
        if (typeof url === 'string' && typeof modified === 'boolean' && onOpenLink && isActive()) {
          const { left, top, right, bottom } = element.getBoundingClientRect();
          const target = await window.workspace.openMcpAppLink(src, url, modified, [left, top, right, bottom]);
          ok = target === 'external' || (target === 'browser' && isActive() && onOpenLink(url));
        }
      } finally {
        reply.postMessage(ok);
        reply.close();
      }
    })().catch(() => {});
  });
  useEffect(() => {
    const listener = (event: MessageEvent) => handleMessage(event);
    window.addEventListener('message', listener);
    return () => window.removeEventListener('message', listener);
  }, []);

  return <iframe ref={frame} title={label(app)} src={src} referrerPolicy="no-referrer" onLoad={() => sendTheme()}
    sandbox="allow-scripts allow-same-origin allow-forms" className="absolute inset-0 h-full w-full border-0" hidden={hidden} />;
}

function McpAppsView({ snapshot, onReturnToPi, onOpenLink }: { snapshot: Snapshot } & FrameActions) {
  const { apps } = snapshot;
  const [selected, setSelected] = useState(apps[0]?.id);
  const [error, setError] = useState<string>();
  const active = apps.some(({ id }) => id === selected) ? selected : apps[0]?.id;

  async function close(id: string) {
    setError(undefined);
    try { await closeApp(snapshot, id); }
    catch (error) { setError(displayError(error)); }
  }

  return <Tabs asChild unstyled value={active ?? ''} onValueChange={setSelected} activationMode="manual"
    className="flex min-h-0 flex-1 flex-col">
    <section aria-label="MCP Apps">
      <TabsList unstyled className="flex max-h-32 shrink-0 flex-wrap gap-1 overflow-auto border-b p-2" aria-label="Open MCP Apps">
        {apps.map((app, index) => <div key={app.id} role="presentation" data-active={app.id === active}
          className="zone-tab min-w-0 max-w-full border-border text-xs">
          <TabsTrigger unstyled value={app.id} title={label(app)}
            className="h-6 min-w-0 max-w-56 cursor-pointer truncate rounded-sm px-2 text-left font-medium focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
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
          <McpAppFrame app={app} hidden={app.id !== active}
            onReturnToPi={app.id === active ? onReturnToPi : undefined} onOpenLink={app.id === active ? onOpenLink : undefined} />
        </TabsContent>)}
      </div>
    </section>
  </Tabs>;
}
