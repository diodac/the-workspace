import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { DesktopApi, WorkspaceCatalog } from '../shared/desktop-api';
import { displayError } from './workspace/display-error';
import { StatusBar } from './workspace/status-bar';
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

function App() {
  const [theme, setTheme] = useState(initialTheme);
  const [showMetrics, setShowMetrics] = useState(() => {
    try { return localStorage.getItem('ui:show-performance') !== 'false'; } catch { return true; }
  });
  const [status, setStatus] = useState<'connecting' | 'ready' | 'unavailable'>('connecting');
  const [catalog, setCatalog] = useState<WorkspaceCatalog | null>(null);
  const [opening, setOpening] = useState(false);
  const [restoring, setRestoring] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function initialize() {
      try {
        const { state } = await window.workspace.getBackendStatus();
        if (!active) return;
        setStatus(state);
        try {
          const saved = await window.workspace.restoreWorkspace();
          if (active && saved) setCatalog(saved);
        } catch (failure) {
          if (active) setError(`Could not reopen the last workspace. ${displayError(failure)}`);
        }
      } catch {
        if (active) setStatus('unavailable');
      } finally {
        if (active) setRestoring(false);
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
    try {
      const next = await window.workspace.chooseWorkspace();
      if (next) setCatalog(next);
    } catch (failure) {
      setError(displayError(failure));
    } finally {
      setOpening(false);
    }
  }

  return (
    <div className="flex h-screen flex-col bg-background text-foreground">
      <WorkspaceView
        key={catalog?.root}
        catalog={catalog}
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
        dashboardError={error}
      />
      <StatusBar root={catalog?.root} backend={statusText[status]} showMetrics={showMetrics} />
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
