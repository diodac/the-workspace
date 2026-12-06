import { Button } from '@/ui/shadcn/button';
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from '@/ui/shadcn/popover';
import { Textarea } from '@/ui/shadcn/textarea';
import { ChevronDown, MessageSquare, Trash2 } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ModuleReference } from '../layout/module-reference';
import { formatTextNote } from '../../shared/text-note';
import { SelectionMenu, type SelectionAnchor } from './selection-menu';

export type ReviewTarget = { start: number; end: number; quote: string; location?: string; kind?: 'block' };
export type OnReviewTarget = (target: ReviewTarget | undefined, anchor?: SelectionAnchor) => void;
export type ReviewSource = { label: string; text: string };
type ReviewFocus = { identity: object; source: ReviewSource; target: ReviewTarget };
type Note = { id: string; source: string; version: string; target: ReviewTarget; line: number; column: number; comment: string };
type Delivery = { insert(text: string): Promise<void>; appendSelection(text: string): Promise<void> };
type Recipient = Delivery & { moduleId: string; label: string };
type Batch = { recipients: readonly Recipient[]; notes: Note[]; add(note: Note): void; remove(id: string): void };
const ReviewContext = createContext<Batch | null>(null);

export function usePiDraftRecipients(): readonly Pick<Recipient, 'moduleId' | 'label' | 'appendSelection'>[] {
  return useContext(ReviewContext)?.recipients ?? [];
}

export function ReviewProvider({ recipients, children }: { recipients: readonly Recipient[]; children: ReactNode }) {
  const [notes, setNotes] = useState<Note[]>([]);
  const batch = useMemo<Batch>(() => ({ notes, recipients, add: (note) => setNotes((current) => [...current, note]),
    remove: (id) => setNotes((current) => current.filter((note) => note.id !== id)) }), [notes, recipients]);
  return <ReviewContext.Provider value={batch}>{children}</ReviewContext.Provider>;
}

function sourceLocation(source: ReviewSource, target: ReviewTarget) {
  const lines = source.text.slice(0, target.start).split('\n');
  return { line: lines.length, column: lines.at(-1)!.length + 1 };
}

function formatNotes(notes: Note[]): string {
  return notes.map(({ source, line, column, target, comment }) =>
    formatTextNote(`${source}:${target.location ?? `${line}:${column}`}`, target.quote, comment)).join('\n\n');
}

async function sourceVersion(text: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export type OnReviewSurfaceTarget = (target: ReviewTarget | undefined, anchor?: SelectionAnchor, source?: ReviewSource) => void;

function DraftAction({ label, recipients, disabled, onChoose }: { label: string; recipients: readonly Recipient[]; disabled?: boolean; onChoose(to: Recipient): void }) {
  return <Popover>
    <PopoverTrigger type="button" className="action inline-flex items-center gap-1" disabled={disabled || !recipients.length} title={recipients.length ? 'Choose a Pi draft' : 'Open a Pi terminal for this task first'}>
      {label}<ChevronDown size={12} aria-hidden="true" />
    </PopoverTrigger>
    <PopoverContent unstyled aria-label="Choose Pi draft" align="end" sideOffset={4} collisionPadding={8}
      className="zone-module-picker max-h-[var(--radix-popover-content-available-height)] max-w-[min(20rem,var(--radix-popover-content-available-width))] overflow-y-auto">
      {recipients.map(to => <ModuleReference key={to.moduleId} moduleId={to.moduleId}>{events => <PopoverClose {...events} type="button" className="zone-module-option break-words" disabled={disabled} onClick={() => onChoose(to)}>{to.label}</PopoverClose>}</ModuleReference>)}
    </PopoverContent>
  </Popover>;
}

export function ReviewSurface({ source, delivery, selectionOnly, toolbar, children }: {
  toolbar?: (notes: ReactNode) => ReactNode;
  source?: ReviewSource;
  delivery?: Recipient;
  selectionOnly?: boolean;
  children(onTarget?: OnReviewSurfaceTarget, markedTargets?: readonly ReviewTarget[], activeBlock?: Pick<ReviewFocus, 'source' | 'target'>): ReactNode;
}) {
  const batch = useContext(ReviewContext);
  const recipients = delivery ? [delivery, ...(batch?.recipients.filter(to => to.moduleId !== delivery.moduleId) ?? [])] : batch?.recipients;
  const canReview = !!batch && !selectionOnly;
  const label = source?.label;
  const text = source?.text;
  const defaultSource = useMemo(() => label !== undefined && text !== undefined ? { label, text } : undefined, [label, text]);
  const identity = useMemo(() => ({}), [defaultSource]);
  const viewport = useRef<HTMLDivElement>(null);
  const [selection, setSelection] = useState<ReviewFocus & { anchor: SelectionAnchor }>();
  const [composer, setComposer] = useState<ReviewFocus>();
  const [comment, setComment] = useState('');
  const [showNotes, setShowNotes] = useState(false);
  const [currentVersion, setCurrentVersion] = useState<{ identity: object; value: string }>();
  const [status, setStatus] = useState<{ text: string; error?: boolean }>();
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const dismiss = useCallback(() => setSelection(undefined), []);
  const onTarget = useCallback<OnReviewSurfaceTarget>((target, anchor, selectedSource = defaultSource) => {
    setSelection(target && anchor && selectedSource ? { identity, source: selectedSource, target, anchor } : undefined);
  }, [identity, defaultSource]);
  const selected = selection?.identity === identity ? selection : undefined;
  const focused = composer ?? selected;
  const activeBlock = focused?.identity === identity && focused.target.kind === 'block' ? focused : undefined;
  const checkVersion = defaultSource && batch?.notes.some((note) => note.source === defaultSource.label);
  useEffect(() => {
    if (!checkVersion || !defaultSource) return;
    let live = true;
    void sourceVersion(defaultSource.text).then((value) => { if (live) setCurrentVersion({ identity, value }); }, () => {});
    return () => { live = false; };
  }, [checkVersion, identity, defaultSource]);
  const markedTargets = useMemo(() => defaultSource && currentVersion?.identity === identity
    ? batch?.notes.filter((note) => note.source === defaultSource.label && note.version === currentVersion.value).map((note) => note.target)
    : undefined, [batch?.notes, currentVersion, identity, defaultSource]);

  function cancelComment() {
    setComposer(undefined);
    setComment('');
    dismiss();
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

  async function deliver(run: () => Promise<void>, success?: string) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setStatus(undefined);
    try {
      await run();
      if (success) setStatus({ text: success });
    } catch (error) {
      setStatus({ text: error instanceof Error ? error.message : String(error), error: true });
    } finally { pending.current = false; setBusy(false); }
  }

  function insertSelection({ source, target }: NonNullable<typeof selected>, to: Recipient) {
    const { line, column } = sourceLocation(source, target);
    dismiss();
    void deliver(() => to.appendSelection(formatTextNote(`${source.label}:${target.location ?? `${line}:${column}`}`, target.quote)));
  }

  const noteAction = 'rounded-md px-2.5 text-muted-foreground hover:text-accent-foreground';
  const notesLabel = `Review notes (${batch?.notes.length ?? 0})`;
  const notesButton = canReview && <button className="action inline-flex shrink-0 items-center gap-1" type="button" aria-label={notesLabel} title={notesLabel} aria-expanded={showNotes} onClick={() => {
    setShowNotes(!showNotes);
    if (showNotes) cancelComment();
  }}>{toolbar ? <><MessageSquare aria-hidden="true" className="size-3.5" />{batch.notes.length}</> : notesLabel}</button>;
  const feedback = status && <p className={`min-w-0 break-words px-1 text-xs ${toolbar ? 'shrink-0' : 'flex-1'}`} role={status.error ? 'alert' : 'status'}>{status.text}</p>;
  return <div className="flex min-h-0 min-w-0 flex-1 flex-col">
    {toolbar ? <>{toolbar(notesButton)}{feedback}</> : (canReview || status) && <div className="flex shrink-0 items-center justify-end gap-2 border-b border-border p-1 text-xs">{feedback}{notesButton}</div>}
    <div className="flex min-h-0 min-w-0 flex-1">
      <div ref={viewport} className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {children(recipients ? onTarget : undefined, markedTargets, activeBlock)}
        {recipients && selected && !busy && !composer && <SelectionMenu anchor={selected.anchor} viewport={viewport} onDismiss={dismiss}>
          {canReview && <button className="action" type="button" onClick={() => {
            const { source, target } = selected;
            setComposer({ identity, source, target }); setShowNotes(true); setStatus(undefined); dismiss();
          }}>Comment on selection</button>}
          <DraftAction label="Add selection to Pi draft" recipients={recipients} onChoose={to => insertSelection(selected, to)} />
        </SelectionMenu>}
      </div>
      {canReview && recipients && showNotes && <aside aria-label="Review panel" className="flex w-[min(20rem,45%)] min-w-0 shrink-0 flex-col border-l border-border bg-card text-xs">
        <div className="shrink-0 border-b border-border p-2">
          <DraftAction label="Add review to Pi draft" recipients={recipients} disabled={busy || !batch.notes.length} onChoose={to => void deliver(() => to.insert(formatNotes(batch.notes)), `Review added to ${to.label}. Nothing was sent.`)} />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {composer && <form className="mb-3 grid gap-2" onSubmit={(event) => { event.preventDefault(); void save(); }}>
            <blockquote className="max-h-20 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] border-l-2 border-border pl-2 text-muted-foreground">{composer.target.quote}</blockquote>
            <Textarea autoFocus aria-label="Review comment" className="field-sizing-fixed min-w-0 rounded border-border bg-background p-1 text-xs md:text-xs dark:bg-background" maxLength={4000} value={comment} onChange={(event) => setComment(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                if (event.key === 'Escape') {
                  event.preventDefault(); event.stopPropagation(); cancelComment();
                } else if (event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
                  event.preventDefault(); event.stopPropagation();
                  if (!event.repeat && comment.trim()) event.currentTarget.form?.requestSubmit();
                }
              }} />
            <small className="text-muted-foreground">Enter to add · Shift+Enter for a new line · Esc to cancel</small>
            <div className="flex flex-wrap gap-1">
              <Button variant="compact-outline" size="status" className={`h-[26px] ${noteAction}`} type="submit" disabled={!comment.trim()}>Add comment</Button>
              <Button variant="compact-outline" size="status" className={`h-[26px] ${noteAction}`} type="button" onClick={cancelComment}>Cancel</Button>
            </div>
          </form>}
          {batch.notes.length ? <ol className="grid gap-3" aria-label="Task review notes">
            {batch.notes.map((note) => <li key={note.id} className="grid min-w-0 gap-2 rounded-lg border border-muted-foreground/45 bg-background p-3 shadow-sm">
              <div className="flex items-start gap-1">
                <div className="min-w-0 flex-1 break-all font-mono text-muted-foreground">{note.source}:{note.target.location ?? `${note.line}:${note.column}`}</div>
                <Button variant="compact-outline" size="status" className={noteAction} type="button" title="Remove comment" aria-label="Remove comment" disabled={busy}
                  onClick={() => { batch.remove(note.id); setStatus(undefined); }}><Trash2 aria-hidden="true" className="size-3" /></Button>
              </div>
              {note.source === source?.label && currentVersion?.identity === identity && note.version !== currentVersion.value &&
                <p className="text-muted-foreground">Source changed · showing original quote</p>}
              <blockquote className="whitespace-pre-wrap [overflow-wrap:anywhere] border-l-2 border-border pl-2 text-muted-foreground">{note.target.quote}</blockquote>
              <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{note.comment}</p>
            </li>)}
          </ol> : !composer && <p className="text-muted-foreground">No review notes in this task.</p>}
        </div>
      </aside>}
    </div>
  </div>;
}
