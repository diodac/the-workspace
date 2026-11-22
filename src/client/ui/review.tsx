import { Trash2 } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { formatTextNote } from '../../shared/text-note';
import { SelectionMenu, type SelectionAnchor } from './selection-menu';

export type ReviewTarget = { start: number; end: number; quote: string };
export type OnReviewTarget = (target: ReviewTarget | undefined, anchor?: SelectionAnchor) => void;
type Source = { label: string; text: string };
type Note = { id: string; source: string; version: string; target: ReviewTarget; line: number; column: number; comment: string };
type Delivery = { insert(text: string): Promise<void>; appendSelection(text: string): Promise<void> };
type Batch = Delivery & { notes: Note[]; add(note: Note): void; remove(id: string): void };
const ReviewContext = createContext<Batch | null>(null);

export function ReviewProvider({ insert, appendSelection, children }: Delivery & { children: ReactNode }) {
  const [notes, setNotes] = useState<Note[]>([]);
  const batch = useMemo<Batch>(() => ({ notes, insert, appendSelection, add: (note) => setNotes((current) => [...current, note]),
    remove: (id) => setNotes((current) => current.filter((note) => note.id !== id)) }), [notes, insert, appendSelection]);
  return <ReviewContext.Provider value={batch}>{children}</ReviewContext.Provider>;
}

function sourceLocation(source: Source, target: ReviewTarget) {
  const lines = source.text.slice(0, target.start).split('\n');
  return { line: lines.length, column: lines.at(-1)!.length + 1 };
}

function formatNotes(notes: Note[]): string {
  return notes.map(({ source, line, column, target, comment }) =>
    formatTextNote(`${source}:${line}:${column}`, target.quote, comment)).join('\n\n');
}

async function sourceVersion(text: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function ReviewSurface({ source, children }: {
  source: Source;
  children(onTarget?: OnReviewTarget, markedTargets?: readonly ReviewTarget[]): ReactNode;
}) {
  const batch = useContext(ReviewContext);
  const identity = useMemo(() => ({}), [source.label, source.text]);
  const viewport = useRef<HTMLDivElement>(null);
  const [selection, setSelection] = useState<{ identity: object; target: ReviewTarget; anchor: SelectionAnchor }>();
  const [composer, setComposer] = useState<{ source: Source; target: ReviewTarget }>();
  const [comment, setComment] = useState('');
  const [showNotes, setShowNotes] = useState(false);
  const [currentVersion, setCurrentVersion] = useState<{ identity: object; value: string }>();
  const [status, setStatus] = useState<{ text: string; error?: boolean }>();
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const dismiss = useCallback(() => setSelection(undefined), []);
  const onTarget = useCallback<OnReviewTarget>((target, anchor) => setSelection(target && anchor ? { identity, target, anchor } : undefined), [identity]);
  const selected = selection?.identity === identity ? selection : undefined;
  const checkVersion = batch?.notes.some((note) => note.source === source.label);
  useEffect(() => {
    if (!checkVersion) return;
    let live = true;
    void sourceVersion(source.text).then((value) => { if (live) setCurrentVersion({ identity, value }); }, () => {});
    return () => { live = false; };
  }, [checkVersion, identity, source.text]);
  const markedTargets = useMemo(() => currentVersion?.identity === identity
    ? batch?.notes.filter((note) => note.source === source.label && note.version === currentVersion.value).map((note) => note.target)
    : undefined, [batch?.notes, currentVersion, identity, source.label]);

  function cancelComment() {
    setComposer(undefined);
    setComment('');
  }

  async function save() {
    if (!composer || !comment.trim() || !batch || pending.current) return;
    pending.current = true;
    const { source, target } = composer;
    try {
      const version = await sourceVersion(source.text);
      batch.add({ id: crypto.randomUUID(), source: source.label, version, target, ...sourceLocation(source, target), comment: comment.trim() });
      cancelComment();
      setStatus(undefined);
    } catch { setStatus({ text: 'Could not save the review comment.', error: true }); }
    finally { pending.current = false; }
  }

  async function deliver(run: () => Promise<void>, success: string) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setStatus(undefined);
    try {
      await run();
      setStatus({ text: success });
    } catch (error) {
      setStatus({ text: error instanceof Error ? error.message : String(error), error: true });
    } finally { pending.current = false; setBusy(false); }
  }

  function insertSelection(target: ReviewTarget) {
    if (!batch) return;
    const { line, column } = sourceLocation(source, target);
    dismiss();
    void deliver(() => batch.appendSelection(formatTextNote(`${source.label}:${line}:${column}`, target.quote)), 'Selection added to the Pi draft.');
  }

  return <div className="flex min-h-0 min-w-0 flex-1 flex-col">
    {batch && <div className="flex shrink-0 items-center justify-end gap-2 border-b border-border p-1 text-xs">
      {status && <p className="min-w-0 flex-1 break-words px-1" role={status.error ? 'alert' : 'status'}>{status.text}</p>}
      <button className="action shrink-0" type="button" aria-expanded={showNotes} onClick={() => {
        setShowNotes(!showNotes);
        if (showNotes) cancelComment();
      }}>Review notes ({batch.notes.length})</button>
    </div>}
    <div className="flex min-h-0 min-w-0 flex-1">
      <div ref={viewport} className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {children(batch ? onTarget : undefined, markedTargets)}
        {batch && selected && !busy && !composer && <SelectionMenu anchor={selected.anchor} viewport={viewport} onDismiss={dismiss}>
          <button className="action" type="button" onClick={() => {
            setComposer({ source, target: selected.target }); setShowNotes(true); setStatus(undefined); dismiss();
          }}>Comment on selection</button>
          <button className="action" type="button" onClick={() => insertSelection(selected.target)}>Add selection to Pi draft</button>
        </SelectionMenu>}
      </div>
      {batch && showNotes && <aside aria-label="Review panel" className="flex w-[min(20rem,45%)] min-w-0 shrink-0 flex-col border-l border-border bg-card text-xs">
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {composer && <form className="mb-3 grid gap-2" onSubmit={(event) => { event.preventDefault(); void save(); }}>
            <blockquote className="max-h-20 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] border-l-2 border-border pl-2 text-muted-foreground">{composer.target.quote}</blockquote>
            <textarea autoFocus aria-label="Review comment" className="min-h-16 min-w-0 rounded border border-border bg-background p-1" maxLength={4000} value={comment} onChange={(event) => setComment(event.target.value)} />
            <div className="flex flex-wrap gap-1">
              <button className="action" type="submit" disabled={!comment.trim()}>Add comment</button>
              <button className="action" type="button" onClick={cancelComment}>Cancel</button>
            </div>
          </form>}
          {batch.notes.length ? <ol className="grid gap-2" aria-label="Task review notes">
            {batch.notes.map((note) => <li key={note.id} className="grid min-w-0 gap-1 rounded border border-border p-2">
              <div className="flex items-start gap-1">
                <div className="min-w-0 flex-1 break-all font-mono text-muted-foreground">{note.source}:{note.line}:{note.column}</div>
                <button className="action shrink-0" type="button" title="Remove comment" aria-label="Remove comment" disabled={busy}
                  onClick={() => { batch.remove(note.id); setStatus(undefined); }}><Trash2 aria-hidden="true" className="size-3" /></button>
              </div>
              {note.source === source.label && currentVersion?.identity === identity && note.version !== currentVersion.value &&
                <p className="text-muted-foreground">Source changed · showing original quote</p>}
              <blockquote className="whitespace-pre-wrap [overflow-wrap:anywhere] border-l-2 border-border pl-2 text-muted-foreground">{note.target.quote}</blockquote>
              <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{note.comment}</p>
            </li>)}
          </ol> : !composer && <p className="text-muted-foreground">No review notes in this task.</p>}
        </div>
        <div className="shrink-0 border-t border-border p-2">
          <button className="action whitespace-normal text-left" type="button" disabled={busy || !batch.notes.length}
            onClick={() => void deliver(() => batch.insert(formatNotes(batch.notes)), 'Added to the Pi draft. Nothing was sent.')}>Add review to Pi draft</button>
        </div>
      </aside>}
    </div>
  </div>;
}
