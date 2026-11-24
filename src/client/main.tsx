import { StrictMode, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { DesktopApi, JiraSyncUpdate, OpenedWorkspace } from '../shared/desktop-api';
import { displayError } from './workspace/display-error';
import { StatusBar } from './workspace/status-bar';
import { JiraSettingsDialog } from './workspace/jira-settings-dialog';
import { WorkspaceView } from './workspace/workspace-view';
import './styles.css';

declare global {
  interface Window {
    workspace: DesktopApi;
  }
}

type Theme = 'system' | 'light' | 'dark';
const themeKey = 'workspace-theme';

function isTheme(value: string | null): value is Theme {
  return value === 'system' || value === 'light' || value === 'dark';
}

function readTheme(): Theme {
  try {
    const saved = window.localStorage.getItem(themeKey);
    return isTheme(saved) ? saved : 'system';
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
    try { return localStorage.getItem('ui:show-performance') !== 'false'; } catch { return true; }
  });
  const [status, setStatus] = useState<'connecting' | 'ready' | 'unavailable'>('connecting');
  const [catalog, setCatalog] = useState<OpenedWorkspace | null>(null);
  const [opening, setOpening] = useState(false);
  const [restoring, setRestoring] = useState(true);
  const [showSettings, setShowSettings] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const openingUpdates = useRef<JiraTagUpdate[] | null>(null);
  const tagRevision = useRef(0);
  const [catalogError, setCatalogError] = useState<{ root: string; message: string }>();
  const root = catalog?.root;

  useEffect(() => window.workspace.onOpenSettings(() => setShowSettings(true)), []);

  useEffect(() => window.workspace.onJiraSyncUpdate(update => {
    if (update.kind !== 'tags') return;
    openingUpdates.current?.push(update);
    tagRevision.current++;
    setCatalog(current => withUpdatedTags(current, update));
  }), []);

  useEffect(() => {
    if (!root) return;
    let closed = false;
    let running = false;
    let pending = false;
    async function refresh() {
      if (!root || closed) return;
      if (running) { pending = true; return; }
      running = true;
      const revision = tagRevision.current;
      try {
        const next = await window.workspace.listTasks(root);
        if (!closed && !pending && revision === tagRevision.current) {
          setCatalog(current => current?.root === next.root ? { ...current, tasks: next.tasks } : current);
          setCatalogError(undefined);
        }
      } catch (error) {
        if (!closed && !pending) setCatalogError({ root, message: `Could not refresh tasks. ${displayError(error)}` });
      } finally {
        running = false;
        if (pending || revision !== tagRevision.current) { pending = false; void refresh(); }
      }
    }
    const unsubscribe = window.workspace.onTasksChanged(change => { if (change.root === root) void refresh(); });
    // Catch changes between the opening snapshot and the subscription.
    void refresh();
    return () => { closed = true; unsubscribe(); };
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

  function changeTheme(value: string) {
    if (!isTheme(value)) return;
    document.documentElement.dataset.theme = value;
    setTheme(value);
    try { window.localStorage.setItem(themeKey, value); } catch { /* Keep the current window preference. */ }
  }

  async function chooseWorkspace() {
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
        onTagsChanged={(root, id, tags) => {
          tagRevision.current++;
          setCatalog(current => withUpdatedTags(current, { root, id, tags }));
        }}
        dashboardActions={(
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              Theme
              <select className="action" value={theme} onChange={(event) => changeTheme(event.target.value)}>
                <option value="system">System</option>
                <option value="light">Light</option>
                <option value="dark">Dark</option>
              </select>
            </label>
            <button type="button" className="action" disabled={restoring || opening || status !== 'ready'} onClick={() => void chooseWorkspace()}>
              {restoring ? 'Restoring…' : opening ? 'Opening…' : 'Open Workspace'}
            </button>
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <input type="checkbox" checked={showMetrics} onChange={(event) => {
                const checked = event.target.checked;
                setShowMetrics(checked);
                try { localStorage.setItem('ui:show-performance', String(checked)); } catch { /* Keep the current window preference. */ }
              }} /> Show performance
            </label>
          </div>
        )}
        dashboardError={error ?? (catalogError?.root === root ? catalogError?.message ?? null : null)}
      />
      <StatusBar root={catalog?.root} backend={statusText[status]} showMetrics={showMetrics} />
      {showSettings && <JiraSettingsDialog onClose={() => setShowSettings(false)} />}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
