import { Activity, ChevronRight, History, Minimize2 } from 'lucide-react';
import { memo, useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { isTerminalKey, type SessionActivity } from '../../shared/desktop-api';
import type { HistoryImage, HistoryMessage, HistoryTool, PiHistory, PiHistoryRef } from '../../shared/pi-history';
import { formatLocalDateTime } from '../../shared/local-date-time';
import type { ImageSource } from '../image-source';
import { isPiLinkId } from '../../shared/workspace-links';
import { findZone, type ModuleState, type ZoneModule, type ZoneTree } from '../layout/zone-tree';
import { MarkdownPreview } from '../ui/markdown-preview';
import { ReviewSurface, type OnReviewSurfaceTarget, type OnReviewTarget, type ReviewTarget } from '../ui/review';
import { Button } from '../ui/shadcn/button';
import { displayError } from './display-error';

const toolbarButton = 'h-[26px] rounded-md px-2.5 text-muted-foreground hover:text-accent-foreground';
const isNearEnd = (viewport: HTMLElement) => viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 16;

const historyPrefix = 'pi-history:';
export type PiHistoryModule = `${typeof historyPrefix}${string}`;
export const isPiHistoryModule = (value: unknown): value is PiHistoryModule => typeof value === 'string' && value.startsWith(historyPrefix) && isTerminalKey(value.slice(historyPrefix.length));
const sourceModuleId = (value: unknown) => isPiHistoryModule(value) ? value.slice(historyPrefix.length) : undefined;

function savedSessionId(state: unknown) {
  const id = state && typeof state === 'object' && 'sessionId' in state ? state.sessionId : undefined;
  return isPiLinkId(id) ? id : undefined;
}

export function decodePiHistoryState(value: unknown, state: unknown): ModuleState | undefined {
  const sessionId = isPiHistoryModule(value) ? savedSessionId(state) : undefined;
  return sessionId ? { sessionId } : undefined;
}

type HistoryView = { sourceId: string; state: ModuleState; sessionId: string; attachment?: string; unavailable?: string; completionId?: string };

export function usePiHistoryModules<M>(tree: ZoneTree<M>, showPreview: (sourceId: string, value: PiHistoryModule, options: { state: ModuleState }) => void,
  agents: readonly SessionActivity[] | undefined, matchesAgent: (module: ZoneModule<M>, agent: SessionActivity) => boolean) {
  const [connections, setConnections] = useState<ReadonlyMap<string, PiHistoryRef>>(() => new Map());
  function connectionChanged(sourceId: string, ref?: PiHistoryRef) {
    setConnections((current) => {
      const previous = current.get(sourceId);
      if (previous?.attachment === ref?.attachment && previous?.sessionId === ref?.sessionId) return current;
      const next = new Map(current);
      if (ref) next.set(sourceId, ref);
      else next.delete(sourceId);
      return next;
    });
  }
  function open(sourceId: string, ref: PiHistoryRef) {
    connectionChanged(sourceId, ref);
    showPreview(sourceId, `${historyPrefix}${sourceId}`, { state: { sessionId: ref.sessionId } });
  }
  function viewFor(value: PiHistoryModule, state: ModuleState | undefined): HistoryView | undefined {
    const sourceId = sourceModuleId(value);
    const sessionId = savedSessionId(state);
    if (!sourceId || !state || !sessionId) return;
    const matchesSource = ({ id }: ZoneModule<M>) => id === sourceId;
    const source = findZone(tree, ({ modules }) => modules.some(matchesSource))?.modules.find(matchesSource);
    const connection = source && connections.get(sourceId);
    const attachment = connection?.sessionId === sessionId ? connection.attachment : undefined;
    return { sourceId, state, sessionId, attachment,
      unavailable: !source ? 'The source Pi tab is no longer open.' : !connection ? 'Waiting for the source Pi session…'
        : !attachment ? 'The source Pi is showing a different conversation.' : undefined,
      completionId: attachment && source ? agents?.findLast((agent) => matchesAgent(source, agent))?.activity.completionId : undefined,
    };
  }
  return { open, viewFor, sourceModuleId, connectionChanged };
}

function HistoryImageList({ images, onImage }: { images: HistoryImage[]; onImage(image: ImageSource): void }) {
  if (!images.length) return null;
  return <div className="mt-2 flex flex-wrap gap-2">
    {images.map(({ mimeType, data }, index) => <Button key={index} type="button" variant="compact-outline" size="status" className="block h-auto max-w-full shrink rounded-md p-0.5" aria-label={`Open attachment ${index + 1}`} onClick={(event) => {
      const img = event.currentTarget.querySelector('img');
      if (!img?.naturalWidth || !img.naturalHeight) return;
      onImage({ width: img.naturalWidth, height: img.naturalHeight, blob: Promise.resolve().then(() => {
        const bytes = Uint8Array.from(atob(data), (character) => character.charCodeAt(0));
        return new Blob([bytes], { type: mimeType });
      }) });
    }}><img className="max-h-28 max-w-full rounded object-contain" loading="lazy" src={`data:${mimeType};base64,${data}`} alt={`Attachment ${index + 1}`} /></Button>)}
  </div>;
}

function messageSource(sessionId: string, id: string) {
  return `workspace://pi/response/${sessionId}/${id}`;
}

const Message = memo(function Message({ message, sessionId, onTarget, activeBlock, onImage }: {
  message: HistoryMessage; sessionId: string;
  onTarget?: OnReviewSurfaceTarget;
  activeBlock?: ReviewTarget;
  onImage(image: ImageSource): void;
}) {
  const { id, role, timestamp, text, images } = message;
  const onReviewTarget = useCallback<OnReviewTarget>((target, anchor) => {
    onTarget?.(target, anchor, { text, label: messageSource(sessionId, id) });
  }, [onTarget, text, sessionId, id]);
  const author = role === 'user' ? 'You' : role === 'assistant' ? 'Pi' : 'Session message';
  const time = Date.parse(timestamp);
  return <div data-history-message className={`min-w-0 ${role === 'user' ? 'history-user' : 'py-2'}`}>
    <div className="mb-2 flex flex-wrap items-center gap-x-2 text-[11px] font-medium tracking-wide text-muted-foreground">
      <span>{author}</span>
      {Number.isFinite(time) && <time className="tabular-nums" dateTime={timestamp}>{formatLocalDateTime(time)}</time>}
    </div>
    {text && <MarkdownPreview compact label={`${author} message`} text={text} activeBlock={activeBlock} onReviewTarget={onTarget && onReviewTarget} />}
    <HistoryImageList images={images} onImage={onImage} />
  </div>;
});

function Tool({ tool, onImage }: { tool: HistoryTool; onImage(image: ImageSource): void }) {
  const [expanded, setExpanded] = useState(false);
  return <details onToggle={(event) => setExpanded(event.currentTarget.open)} className="group/tool rounded-md px-2 py-1 hover:bg-muted/60">
    <summary className="flex cursor-pointer list-none items-center gap-1.5 break-all text-xs">
      <ChevronRight aria-hidden className="size-3 shrink-0 group-open/tool:rotate-90" />
      <span className="font-mono">{tool.name}</span>{tool.failed && <span className="text-destructive">Failed</span>}
    </summary>
    {expanded && <div className="ml-4 grid gap-2 py-2">
      {tool.input && <div><p className="mb-1 text-xs text-muted-foreground">Input</p><pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all rounded bg-muted p-2 text-xs">{tool.input}</pre></div>}
      {tool.output && <div><p className="mb-1 text-xs text-muted-foreground">Output</p><pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all rounded bg-muted p-2 text-xs">{tool.output}</pre></div>}
      <HistoryImageList images={tool.images ?? []} onImage={onImage} />
      {!tool.input && !tool.output && !tool.images?.length && <p className="text-xs text-muted-foreground">No tool details recorded.</p>}
    </div>}
  </details>;
}

function ActivityGroup({ tools, onImage }: { tools: HistoryTool[]; onImage(image: ImageSource): void }) {
  const [expanded, setExpanded] = useState(false);
  const failures = tools.filter((tool) => tool.failed).length;
  return <details onToggle={(event) => setExpanded(event.currentTarget.open)} className="group/activity rounded-lg border bg-muted/20 text-muted-foreground">
    <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-xs">
      <Activity aria-hidden className="size-3.5 shrink-0" />
      <span>{tools.length} {tools.length === 1 ? 'tool operation' : 'tool operations'}{failures > 0 && ` · ${failures} failed`}</span>
      <ChevronRight aria-hidden className="ml-auto size-3.5 shrink-0 group-open/activity:rotate-90" />
    </summary>
    {expanded && <div className="mx-3 mb-2 border-l pl-1 text-foreground">{tools.map((tool) => <Tool key={tool.id} tool={tool} onImage={onImage} />)}</div>}
  </details>;
}

export function PiHistoryView({ view, visible, taskReview, onImage, focusSource }: {
  view: HistoryView; visible: boolean; taskReview?: boolean;
  onImage(image: ImageSource): void; focusSource(moduleId: string): void;
}) {
  const { attachment, sessionId, state, unavailable, completionId } = view;
  const [loaded, setLoaded] = useState<{ snapshot: PiHistory; state: ModuleState; followEnd: boolean }>();
  const snapshot = loaded?.snapshot;
  const scroller = useRef<HTMLDivElement>(null);
  const positioned = useRef<typeof loaded>(undefined);
  const wasNearEnd = useRef(false);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string>();
  const [exportError, setExportError] = useState<string>();
  const lastCompletion = useRef<string>(undefined);
  const noteCompletionAtRead = useEffectEvent(() => {
    if (completionId) lastCompletion.current = completionId;
  });
  useEffect(() => {
    if (!attachment) return;
    noteCompletionAtRead();
    let active = true;
    setLoading(true);
    setError(undefined);
    void window.workspace.readPiHistory({ attachment, sessionId }).then(
      (history) => {
        if (!active) return;
        const viewport = scroller.current;
        // Read the current position before the new entries increase the scroll height.
        const followEnd = viewport?.clientHeight ? isNearEnd(viewport) : wasNearEnd.current;
        setLoaded({ snapshot: history, state, followEnd });
        setLoading(false);
      },
      (error: unknown) => { if (active) { setError(displayError(error)); setLoading(false); } },
    );
    return () => { active = false; };
  }, [attachment, sessionId, state, refresh]);

  useEffect(() => {
    // A read triggered by opening or reconnecting already covers the last completed turn.
    if (!attachment || !completionId || completionId === lastCompletion.current) return;
    lastCompletion.current = completionId;
    setRefresh((value) => value + 1);
  }, [attachment, completionId]);

  useLayoutEffect(() => {
    const viewport = scroller.current;
    if (!visible || !viewport || loaded?.state !== state || positioned.current === loaded) return;
    const justOpened = positioned.current?.state !== state;
    positioned.current = loaded;
    if (justOpened) {
      const messages = viewport.querySelectorAll('[data-history-message]');
      const newest = messages[messages.length - 1];
      viewport.scrollTop = newest
        ? viewport.scrollTop + newest.getBoundingClientRect().top - viewport.getBoundingClientRect().top
        : viewport.scrollHeight;
    } else if (loaded.followEnd) {
      viewport.scrollTop = viewport.scrollHeight;
    }
    wasNearEnd.current = isNearEnd(viewport);
  }, [loaded, state, visible]);

  async function exportHtml() {
    if (!attachment) return;
    setExporting(true);
    setExportError(undefined);
    try { await window.workspace.openPiHistory(attachment, sessionId); }
    catch (error) { setExportError(displayError(error)); }
    finally { setExporting(false); }
  }

  async function append(text: string) {
    if (!attachment) throw new Error(unavailable ?? 'The source Pi session is unavailable.');
    await window.workspace.appendPiHistoryDraft({ attachment, sessionId }, text);
    focusSource(view.sourceId);
  }

  return <section className="flex min-h-0 min-w-0 flex-1 flex-col" aria-label="Pi conversation history">
    <header className="flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2 text-xs">
      <span className="mr-auto flex items-center gap-2 font-medium"><History aria-hidden className="size-4" />Conversation history</span>
      <Button type="button" variant="compact-outline" size="status" className={toolbarButton} disabled={!attachment || loading} onClick={() => setRefresh((value) => value + 1)}>Refresh history</Button>
      <Button type="button" variant="compact-outline" size="status" className={toolbarButton} disabled={!attachment || exporting} onClick={() => void exportHtml()}>Export HTML</Button>
    </header>
    {(error || exportError) && <p role="alert" className="border-b px-3 py-2 text-xs text-destructive">{[error, exportError].filter(Boolean).join(' ')}</p>}
    {unavailable ? <p role="status" className="p-3 text-sm text-muted-foreground">{unavailable}</p>
      : loading && !snapshot && <p role="status" className="p-3 text-sm text-muted-foreground">Loading conversation…</p>}
    <ReviewSurface selectionOnly={!taskReview} delivery={{ moduleId: view.sourceId, label: `Source Pi · ${sessionId.slice(0, 8)}`, insert: append, appendSelection: append }}>
      {(onTarget, _markedTargets, activeBlock) => <div ref={scroller} className="min-h-0 flex-1 overflow-auto" onScroll={({ currentTarget }) => {
        if (currentTarget.clientHeight) wasNearEnd.current = isNearEnd(currentTarget);
      }}>
        <div className="mx-auto max-w-4xl space-y-4 px-4 py-5" aria-busy={!!attachment && loading}>
          {snapshot?.items.length === 0 && <p className="text-sm text-muted-foreground">No messages in this conversation yet.</p>}
          {snapshot?.items.map((item) => item.kind === 'message' ? <Message key={item.id} message={item} sessionId={sessionId} onTarget={onTarget} onImage={onImage}
            activeBlock={activeBlock?.source.label === messageSource(sessionId, item.id) && activeBlock.source.text === item.text ? activeBlock.target : undefined} />
            : item.kind === 'activity' ? <ActivityGroup key={item.id} tools={item.tools} onImage={onImage} />
            : <details key={item.id} className="group/compaction rounded-md border border-dashed px-3 py-2">
              <summary className="flex cursor-pointer list-none items-center gap-2 text-xs text-muted-foreground"><Minimize2 aria-hidden className="size-3.5" />Conversation context compacted<ChevronRight aria-hidden className="ml-auto size-3.5 group-open/compaction:rotate-90" /></summary>
              {item.summary && <div className="pt-2"><MarkdownPreview compact label="Compaction summary" text={item.summary} /></div>}
            </details>)}
        </div>
      </div>}
    </ReviewSurface>
  </section>;
}
