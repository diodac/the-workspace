import { useCallback, useEffect, useRef, useState } from 'react';
import { MarkdownPreview } from '../ui/markdown-preview';
import { ReviewProvider, ReviewSurface } from '../ui/review';
import { FileBrowser } from './file-browser';
import type { TaskDetail, TaskSummary } from '../../shared/desktop-api';
import { ZoneHeader, ZoneLayout } from '../layout/zone-layout';
import { closeZone, fillZone, resizeSplit, splitZone } from '../layout/zone-tree';
import type { SplitDirection, ZoneTree } from '../layout/zone-tree';
import { displayError } from './display-error';
import { TerminalView } from './terminal-view';

type TaskModule = 'pi' | 'shell' | 'briefing' | 'files' | 'pi-response';

function findZone(tree: ZoneTree<TaskModule>, matches: (module: TaskModule | null) => boolean): string | undefined {
  return tree.kind === 'zone' ? matches(tree.module) ? tree.id : undefined
    : findZone(tree.first, matches) ?? findZone(tree.second, matches);
}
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
  return <ReviewableMarkdown label="Briefing" source={`Briefing for ${task.id}`} text={state.detail.markdown} />;
}

function ReviewableMarkdown({ label, source, text }: { label: string; source: string; text: string }) {
  return <ReviewSurface source={{ label: source, text }}>
    {(onReviewTarget, markedTargets) => <div className="min-h-0 flex-1 overflow-auto"><MarkdownPreview label={label} text={text} onReviewTarget={onReviewTarget} markedTargets={markedTargets} /></div>}
  </ReviewSurface>;
}

export function TaskScreen({ root, task, active, piScrollSensitivity }: {
  root: string; task: TaskSummary; active: boolean; piScrollSensitivity: number;
}) {
  const screen = useRef<HTMLDivElement>(null);
  const [tree, setTree] = useState<ZoneTree<TaskModule>>({ kind: 'zone', id: 'initial', module: task.archived || task.error ? 'briefing' : 'pi' });
  const canRun = !task.archived && !task.error;
  const [maximizedZone, setMaximizedZone] = useState<string>();
  const [response, setResponse] = useState<{ href: string; markdown: string }>();
  const [focusPi, setFocusPi] = useState(false);
  const piZone = findZone(tree, (module) => module === 'pi');
  const insertReview = useCallback((text: string) => window.workspace.insertPiDraft(root, task.id, text), [root, task.id]);
  const appendSelection = useCallback(async (text: string) => {
    await window.workspace.appendPiDraft(root, task.id, text);
    setFocusPi(true);
  }, [root, task.id]);

  useEffect(() => {
    if (!focusPi || !active) return;
    if (maximizedZone && maximizedZone !== piZone) setMaximizedZone(undefined);
    if (piZone) return;
    // The draft was already updated in a live Pi session. Reattach a view if the pane was closed.
    const id = crypto.randomUUID();
    setTree((layout) => {
      if (findZone(layout, (module) => module === 'pi')) return layout;
      const empty = findZone(layout, (module) => module === null);
      if (empty) return fillZone(layout, empty, 'pi');
      return fillZone(splitZone(layout, findZone(layout, () => true)!, 'side-by-side', id), id, 'pi');
    });
  }, [focusPi, active, maximizedZone, piZone]);

  function openResponse(id: string, href: string, markdown: string) {
    const previewId = crypto.randomUUID();
    setMaximizedZone(undefined);
    setResponse({ href, markdown });
    setTree((current) => findZone(current, (module) => module === 'pi-response') ? current
      : fillZone(splitZone(current, id, 'side-by-side', previewId), previewId, 'pi-response'));
  }

  useEffect(() => {
    if (!active) return;
    // Let the tab button finish its native pointer focus before moving into the pane.
    const frame = requestAnimationFrame(() => {
      const terminal = Array.from(screen.current?.querySelectorAll<HTMLElement>('[data-terminal-input]') ?? [])
        .find((input) => !input.closest('[inert]') && input.getClientRects().length > 0);
      terminal?.focus({ preventScroll: true });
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
    <ReviewProvider insert={insertReview} appendSelection={appendSelection}><div ref={screen} className="flex min-h-0 min-w-0 flex-1">
      <ZoneLayout<TaskModule>
        tree={tree}
        maximizedZone={maximizedZone}
        onToggleMaximize={(id) => setMaximizedZone((current) => current === id ? undefined : id)}
        onSplit={split}
        onResize={(id, ratio) => setTree((current) => resizeSplit(current, id, ratio))}
        onClose={(id) => {
          setMaximizedZone((current) => current === id ? undefined : current);
          setTree((current) => closeZone(current, id) ?? { kind: 'zone', id, module: null });
        }}
        renderModule={(module, controls, id) => module === 'briefing' ? <>
          <ZoneHeader title="Briefing" controls={controls} />
          <Briefing root={root} task={task} />
        </> : module === 'files' ? <>
          <ZoneHeader title="Files" controls={controls} />
          <div className="min-h-0 flex-1"><FileBrowser root={root} taskId={task.id} /></div>
        </> : module === 'pi-response' ? <>
          <ZoneHeader title="Pi response" controls={controls} />
          {response && <ReviewableMarkdown key={response.href} label="Pi response" source={response.href} text={response.markdown} />}
        </> : <TerminalView root={root} taskId={task.id} program={module} controls={controls}
          piScrollSensitivity={piScrollSensitivity} onOpenResponse={(href, markdown) => openResponse(id, href, markdown)}
          focusWhenAttached={focusPi && active && id === piZone && (!maximizedZone || maximizedZone === id)}
          onFocusHandled={() => setFocusPi(false)} />}
        renderEmpty={(id) => (
          <div className="flex flex-wrap gap-2 p-4">
            {canRun && <button type="button" className="action" onClick={() => add(id, 'pi')}>Open Pi terminal</button>}
            {canRun && <button type="button" className="action" onClick={() => add(id, 'shell')}>Open Shell</button>}
            <button type="button" className="action" onClick={() => add(id, 'briefing')}>Add Briefing</button>
            <button type="button" className="action" onClick={() => add(id, 'files')}>Browse files</button>
          </div>
        )}
      />
    </div></ReviewProvider>
  );
}
