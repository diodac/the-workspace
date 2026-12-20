import { StrictMode, useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { isAppTheme, type ApplicationMenuCommand, type AppTheme, type DesktopApi, type JiraSyncUpdate, type OpenedWorkspace, type WorkspaceCatalog } from '../shared/desktop-api';
import { displayError } from './workspace/display-error';
import { StatusBar } from './workspace/status-bar';
import { InboxSettingsDialog } from './workspace/inbox-settings-dialog';
import { PiExtensionsDialog } from './workspace/pi-extensions-dialog';
import { JiraSettingsDialog } from './workspace/jira-settings-dialog';
import { WorkspaceView } from './workspace/workspace-view';
import './styles.css';

declare global {
  interface Window {
    workspace: DesktopApi;
    renderCanvasCapture?: typeof import('./workspace/canvas-capture').renderCanvasCapture;
    renderCanvasInspection?: typeof import('./workspace/canvas-capture').renderCanvasInspection;
  }
}

const themeKey = 'workspace-theme';
const performanceKey = 'ui:show-performance';

function readTheme(): AppTheme {
  try {
    const saved = window.localStorage.getItem(themeKey);
    return isAppTheme(saved) ? saved : 'system';
  } catch {
    return 'system';
  }
}

const initialTheme = readTheme();
document.documentElement.dataset.theme = initialTheme;

type JiraTagUpdate = Extract<JiraSyncUpdate, { kind: 'tags' }>;

function withUpdatedTags(catalog: OpenedWorkspace | null, { root, id, tags }: Omit<JiraTagUpdate, 'kind'>) {
  return catalog?.root === root ? { ...catalog, tasks: catalog.tasks.map(task => task.id === id ? { ...task, tags } : task) } : catalog;
}

function App() {
  const [theme, setTheme] = useState(initialTheme);
  const [showMetrics, setShowMetrics] = useState(() => {
    try { return localStorage.getItem(performanceKey) !== 'false'; } catch { return true; }
  });
  const [status, setStatus] = useState<'connecting' | 'ready' | 'unavailable'>('connecting');
  const [catalog, setCatalog] = useState<OpenedWorkspace | null>(null);
  const [opening, setOpening] = useState(false);
  const [restoring, setRestoring] = useState(true);
  const [settingsPage, setSettingsPage] = useState<'jira' | 'inbox' | 'pi'>();
  const [error, setError] = useState<string | null>(null);
  const openingUpdates = useRef<JiraTagUpdate[] | null>(null);
  const tagRevision = useRef(0);
  const [catalogError, setCatalogError] = useState<{ root: string; message: string }>();
  const root = catalog?.root;
  const refreshTasks = useRef<() => Promise<WorkspaceCatalog | undefined>>(undefined);
  const refreshCatalog = useCallback(() => refreshTasks.current?.() ?? Promise.resolve(undefined), []);

  const canOpenWorkspace = !restoring && !opening && status === 'ready';
  const runMenuCommand = useEffectEvent((command: ApplicationMenuCommand) => {
    switch (command.kind) {
      case 'theme': changeTheme(command.theme); break;
      case 'toggle-performance': setShowMetrics(visible => !visible); break;
      case 'pi-extensions': setSettingsPage(current => current ?? 'pi'); break;
      case 'open-workspace': void chooseWorkspace(); break;
    }
  });
  useEffect(() => window.workspace.onOpenSettings(() => setSettingsPage(current => current ?? 'jira')), []);
  useEffect(() => window.workspace.onApplicationMenuCommand((command) => runMenuCommand(command)), []);
  useEffect(() => {
    try { localStorage.setItem(performanceKey, String(showMetrics)); } catch { /* Keep the current window preference. */ }
  }, [showMetrics]);
  useEffect(() => {
    void window.workspace.updateApplicationMenu({ theme, showPerformance: showMetrics, canOpenWorkspace })
      .catch((error: unknown) => console.error('Could not update the application menu:', error));
  }, [theme, showMetrics, canOpenWorkspace]);

  useEffect(() => window.workspace.onJiraSyncUpdate(update => {
    if (update.kind !== 'tags') return;
    openingUpdates.current?.push(update);
    tagRevision.current++;
    setCatalog(current => withUpdatedTags(current, update));
  }), []);

  useEffect(() => {
    if (!root) return;
    let closed = false;
    let running: Promise<WorkspaceCatalog | undefined> | undefined;
    let pending = false;
    async function readLatest(root: string) {
      while (!closed) {
        pending = false;
        const revision = tagRevision.current;
        try {
          const next = await window.workspace.listTasks(root);
          if (closed) return;
          if (pending || revision !== tagRevision.current) continue;
          setCatalog(current => current?.root === next.root ? { ...current, tasks: next.tasks } : current);
          setCatalogError(undefined);
          return next;
        } catch (error) {
          if (closed) return;
          if (pending || revision !== tagRevision.current) continue;
          const message = `Could not refresh tasks. ${displayError(error)}`;
          setCatalogError({ root, message });
          throw new Error(message);
        }
      }
    }
    function refresh() {
      if (!root || closed) return Promise.resolve(undefined);
      if (running) { pending = true; return running; }
      return running = readLatest(root).finally(() => { running = undefined; });
    }
    function refreshInBackground() { void refresh().catch(() => {}); }
    refreshTasks.current = refresh;
    const unsubscribe = window.workspace.onTasksChanged(change => { if (change.root === root) refreshInBackground(); });
    // Catch changes between the opening snapshot and the subscription.
    refreshInBackground();
    return () => { closed = true; refreshTasks.current = undefined; unsubscribe(); };
  }, [root]);

  useEffect(() => {
    let active = true;
    async function initialize() {
      try {
        const { state } = await window.workspace.getBackendStatus();
        if (!active) return;
        setStatus(state);
        try {
          openingUpdates.current = [];
          const saved = await window.workspace.restoreWorkspace();
          if (active && saved) setCatalog((openingUpdates.current ?? []).reduce<OpenedWorkspace | null>(withUpdatedTags, saved));
        } catch (failure) {
          if (active) setError(`Could not reopen the last workspace. ${displayError(failure)}`);
        }
      } catch {
        if (active) setStatus('unavailable');
      } finally {
        if (active) {
          openingUpdates.current = null;
          setRestoring(false);
        }
      }
    }
    void initialize();
    return () => { active = false; };
  }, []);

  const statusText = { connecting: 'Connecting to backend…', ready: 'Backend ready', unavailable: 'Backend unavailable' };

  function changeTheme(value: AppTheme) {
    document.documentElement.dataset.theme = value;
    setTheme(value);
    try { window.localStorage.setItem(themeKey, value); } catch { /* Keep the current window preference. */ }
  }

  async function chooseWorkspace() {
    if (!canOpenWorkspace || openingUpdates.current) return;
    setOpening(true);
    setError(null);
    openingUpdates.current = [];
    try {
      const next = await window.workspace.chooseWorkspace();
      if (next) setCatalog((openingUpdates.current ?? []).reduce<OpenedWorkspace | null>(withUpdatedTags, next));
    } catch (failure) {
      setError(displayError(failure));
    } finally {
      openingUpdates.current = null;
      setOpening(false);
    }
  }

  return (
    <div className="flex h-screen flex-col bg-background text-foreground">
      <WorkspaceView
        key={catalog?.root}
        catalog={catalog}
        refreshCatalog={refreshCatalog}
        onTagsChanged={(root, id, tags) => {
          tagRevision.current++;
          setCatalog(current => withUpdatedTags(current, { root, id, tags }));
        }}
        dashboardError={catalogError?.root === root ? catalogError?.message ?? null : null}
      />
      {error && <p role="alert" className="border-t border-border px-4 py-2 text-sm">{error}</p>}
      <StatusBar root={catalog?.root} backend={opening ? 'Opening workspace…' : statusText[status]} showMetrics={showMetrics} />
      {settingsPage === 'pi' && <PiExtensionsDialog onClose={() => setSettingsPage(undefined)} />}
      {settingsPage === 'jira' && <JiraSettingsDialog onClose={() => setSettingsPage(undefined)} onInbox={root ? () => setSettingsPage('inbox') : undefined} />}
      {settingsPage === 'inbox' && root && <InboxSettingsDialog key={root} root={root} onClose={() => setSettingsPage(undefined)} onJira={() => setSettingsPage('jira')} />}
    </div>
  );
}

if (location.hash === '#canvas-capture' && !window.workspace) {
  window.renderCanvasCapture = async input => (await import('./workspace/canvas-capture')).renderCanvasCapture(input);
  window.renderCanvasInspection = async input => (await import('./workspace/canvas-capture')).renderCanvasInspection(input);
} else {
  createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
}
