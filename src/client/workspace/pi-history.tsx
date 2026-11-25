import { Activity, ChevronRight, History, Minimize2 } from 'lucide-react';
import { memo, useEffect, useState } from 'react';
import type { HistoryImage, HistoryMessage, HistoryTool, PiHistory, PiHistoryRef } from '../../shared/pi-history';
import { formatLocalDateTime } from '../../shared/local-date-time';
import type { ImageSource } from '../image-source';
import { findZone, type ZoneTree } from '../layout/zone-tree';
import { MarkdownPreview } from '../ui/markdown-preview';
import { ReviewSurface, type OnReviewSurfaceTarget } from '../ui/review';
import { Button } from '../ui/shadcn/button';
import { displayError } from './display-error';

const toolbarButton = 'h-[26px] rounded-md px-2.5 text-muted-foreground hover:text-accent-foreground';

export type PiHistoryModule = `pi-history:${string}`;
type OpenHistory = { sourceId: string; ref: PiHistoryRef; revision: number };
export const isPiHistoryModule = (value: unknown): value is PiHistoryModule => typeof value === 'string' && value.startsWith('pi-history:');

export function usePiHistoryModules<M>(tree: ZoneTree<M>, showPreview: (sourceId: string, value: PiHistoryModule) => void) {
  const [views, setViews] = useState<ReadonlyMap<PiHistoryModule, OpenHistory>>(() => new Map());
  useEffect(() => {
    setViews((current) => {
      const visible = [...current].filter(([value]) => findZone(tree, (zone) => zone.modules.some((module) => module.value === value)));
      return visible.length === current.size ? current : new Map(visible);
    });
  }, [tree]);
  function open(sourceId: string, ref: PiHistoryRef) {
    const value: PiHistoryModule = `pi-history:${sourceId}`;
    setViews((current) => new Map(current).set(value, { sourceId, ref, revision: (current.get(value)?.revision ?? 0) + 1 }));
    showPreview(sourceId, value);
  }
  return { open, views };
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

const Message = memo(function Message({ message, sessionId, onTarget, onImage }: {
  message: HistoryMessage; sessionId: string;
  onTarget?: OnReviewSurfaceTarget;
  onImage(image: ImageSource): void;
}) {
  const { id, role, timestamp, text, images } = message;
  const author = role === 'user' ? 'You' : role === 'assistant' ? 'Pi' : 'Session message';
  const time = Date.parse(timestamp);
  return <div className={`min-w-0 ${role === 'user' ? 'history-user' : 'py-2'}`}>
    <div className="mb-2 flex flex-wrap items-center gap-x-2 text-[11px] font-medium tracking-wide text-muted-foreground">
      <span>{author}</span>
      {Number.isFinite(time) && <time className="tabular-nums" dateTime={timestamp}>{formatLocalDateTime(time)}</time>}
    </div>
    {text && <MarkdownPreview compact label={`${author} message`} text={text} onReviewTarget={onTarget && ((target, anchor) => {
      onTarget(target, anchor, { text, label: `workspace://pi/response/${sessionId}/${id}` });
    })} />}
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

export function PiHistoryView({ view, taskReview, onImage, focusSource }: {
  view: OpenHistory; taskReview?: boolean; onImage(image: ImageSource): void; focusSource(moduleId: string): void;
}) {
  const { attachment, sessionId } = view.ref;
  const [snapshot, setSnapshot] = useState<PiHistory>();
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string>();
  const [exportError, setExportError] = useState<string>();
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(undefined);
    void window.workspace.readPiHistory({ attachment, sessionId }).then(
      (history) => { if (active) { setSnapshot(history); setLoading(false); } },
      (error: unknown) => { if (active) { setError(displayError(error)); setLoading(false); } },
    );
    return () => { active = false; };
  }, [attachment, sessionId, view.revision, refresh]);

  async function exportHtml() {
    setExporting(true);
    setExportError(undefined);
    try { await window.workspace.openPiHistory(attachment, sessionId); }
    catch (error) { setExportError(displayError(error)); }
    finally { setExporting(false); }
  }

  async function append(text: string) {
    await window.workspace.appendPiHistoryDraft(view.ref, text);
    focusSource(view.sourceId);
  }

  return <section className="flex min-h-0 min-w-0 flex-1 flex-col" aria-label="Pi conversation history">
    <header className="flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2 text-xs">
      <span className="mr-auto flex items-center gap-2 font-medium"><History aria-hidden className="size-4" />Conversation history</span>
      <Button type="button" variant="compact-outline" size="status" className={toolbarButton} disabled={loading} onClick={() => setRefresh((value) => value + 1)}>Refresh history</Button>
      <Button type="button" variant="compact-outline" size="status" className={toolbarButton} disabled={exporting} onClick={() => void exportHtml()}>Export HTML</Button>
    </header>
    {(error || exportError) && <p role="alert" className="border-b px-3 py-2 text-xs text-destructive">{[error, exportError].filter(Boolean).join(' ')}</p>}
    {loading && !snapshot && <p role="status" className="p-3 text-sm text-muted-foreground">Loading conversation…</p>}
    <ReviewSurface selectionOnly={!taskReview} delivery={{ moduleId: view.sourceId, label: `Source Pi · ${sessionId.slice(0, 8)}`, insert: append, appendSelection: append }}>
      {(onTarget) => <div className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto max-w-4xl space-y-4 px-4 py-5" aria-busy={loading}>
          {snapshot?.items.map((item) => item.kind === 'message' ? <Message key={item.id} message={item} sessionId={sessionId} onTarget={onTarget} onImage={onImage} />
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
