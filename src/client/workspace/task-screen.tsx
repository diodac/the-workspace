import { useEffect, useRef, useState } from 'react';
import { MarkdownPreview } from './markdown-preview';
import { FileBrowser } from './file-browser';
import type { TaskDetail, TaskSummary } from '../../shared/desktop-api';
import { ZoneHeader, ZoneLayout } from '../layout/zone-layout';
import { closeZone, fillZone, resizeSplit, splitZone } from '../layout/zone-tree';
import type { SplitDirection, ZoneTree } from '../layout/zone-tree';
import { displayError } from './display-error';
import { TerminalView } from './terminal-view';

type TaskModule = 'pi' | 'shell' | 'briefing' | 'files';
type BriefingState = { detail: TaskDetail } | { error: string } | null;

function Briefing({ root, task }: { root: string; task: TaskSummary }) {
  const [state, setState] = useState<BriefingState>(null);

  useEffect(() => {
    if (task.error) return;
    let active = true;
    window.workspace.readTask(root, task.id).then(
      (detail) => { if (active) setState({ detail }); },
      (error: unknown) => { if (active) setState({ error: displayError(error) }); },
    );
    return () => { active = false; };
  }, [root, task.id, task.error]);

  if (task.error) return <p role="alert" className="p-4 text-sm">{task.error}</p>;
  if (!state) return <p className="p-4 text-sm text-muted-foreground">Loading briefing…</p>;
  if ('error' in state || state.detail.error) {
    return <p role="alert" className="p-4 text-sm">{'error' in state ? state.error : state.detail.error}</p>;
  }
  return <MarkdownPreview label="Briefing" text={state.detail.markdown} />;
}

export function TaskScreen({ root, task, active }: { root: string; task: TaskSummary; active: boolean }) {
  const screen = useRef<HTMLDivElement>(null);
  const [tree, setTree] = useState<ZoneTree<TaskModule>>({ kind: 'zone', id: 'initial', module: task.archived || task.error ? 'briefing' : 'pi' });
  const canRun = !task.archived && !task.error;

  useEffect(() => {
    if (!active) return;
    // Let the tab button finish its native pointer focus before moving into the pane.
    const frame = requestAnimationFrame(() => {
      screen.current?.querySelector<HTMLElement>('[data-terminal-input]')?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [active]);

  function add(id: string, module: TaskModule) {
    setTree((current) => fillZone(current, id, module));
  }

  function split(id: string, direction: SplitDirection) {
    const newZoneId = crypto.randomUUID();
    setTree((current) => splitZone(current, id, direction, newZoneId));
  }

  return (
    <div ref={screen} className="flex min-h-0 min-w-0 flex-1">
      <ZoneLayout<TaskModule>
        tree={tree}
        onSplit={split}
        onResize={(id, ratio) => setTree((current) => resizeSplit(current, id, ratio))}
        onClose={(id) => setTree((current) => closeZone(current, id) ?? { kind: 'zone', id, module: null })}
        renderModule={(module, controls) => module === 'briefing' ? <>
          <ZoneHeader title="Briefing" controls={controls} />
          <div className="min-h-0 flex-1 overflow-auto"><Briefing root={root} task={task} /></div>
        </> : module === 'files' ? <>
          <ZoneHeader title="Files" controls={controls} />
          <div className="min-h-0 flex-1"><FileBrowser root={root} taskId={task.id} /></div>
        </> : <TerminalView root={root} taskId={task.id} program={module} controls={controls} />}
        renderEmpty={(id) => (
          <div className="flex flex-wrap gap-2 p-4">
            {canRun && <button type="button" className="action" onClick={() => add(id, 'pi')}>Open Pi terminal</button>}
            {canRun && <button type="button" className="action" onClick={() => add(id, 'shell')}>Open Shell</button>}
            <button type="button" className="action" onClick={() => add(id, 'briefing')}>Add Briefing</button>
            <button type="button" className="action" onClick={() => add(id, 'files')}>Browse files</button>
          </div>
        )}
      />
    </div>
  );
}
