import { Badge } from '@/ui/shadcn/badge';
import { Button } from '@/ui/shadcn/button';
import { Card, CardContent } from '@/ui/shadcn/card';
import { Checkbox } from '@/ui/shadcn/checkbox';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia } from '@/ui/shadcn/empty';
import { Input } from '@/ui/shadcn/input';
import { Label } from '@/ui/shadcn/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/shadcn/popover';
import { Textarea } from '@/ui/shadcn/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/ui/shadcn/toggle-group';
import { ArrowDownToLine, ArrowUpRight, Bot, CalendarClock, Check, Clock3, ClipboardList, GitPullRequest, Inbox, Link2, MessageCircle, Pencil, Pin, PinOff, Plus, Trash2, Undo2 } from 'lucide-react';
import { createContext, useContext, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { inboxNoteMaxLength } from '../../shared/inbox';
import type { InboxChange, InboxDisposition, InboxFields, InboxItem, InboxRef, InboxSnapshot } from '../../shared/inbox';
import { formatLocalDateTime, localDateTimeFields, parseLocalDateTime } from '../../shared/local-date-time';
import { inboxDeadlinePhase } from '../../shared/inbox-deadline';
import { tagPreset } from '../../shared/tag-palette';
import { displayError } from './display-error';
import { SnoozeButton } from './inbox-snooze';

const providers = {
  pi: { label: 'Pi', icon: Bot, tone: 'inbox-source-pi' },
  slack: { label: 'Slack', icon: MessageCircle, tone: 'inbox-source-slack' },
  github: { label: 'GitHub', icon: GitPullRequest, tone: 'inbox-source-github' },
  link: { label: 'Web link', icon: Link2, tone: 'inbox-source-link' },
  manual: { label: 'Manual', icon: ClipboardList, tone: 'inbox-source-manual' },
} as const;
const buckets = [['active', 'Needs attention', Inbox], ['snoozed', 'Snoozed', Clock3], ['done', 'Done', Check]] as const;
const active = { kind: 'active' } as const;
const done = { kind: 'done' } as const;
const occurrenceKey = ({ id, version }: InboxRef) => `${id}:${version}`;

type InboxContextValue = {
  root?: string;
  snapshot?: InboxSnapshot;
  error?: string;
  taskTitles: ReadonlyMap<string, { title: string }>;
  taskId?: string;
  refresh(): Promise<void>;
  open(ref: InboxRef): Promise<void>;
  openConversation(href: string): Promise<void>;
};
export const InboxContext = createContext<InboxContextValue | null>(null);

export function useInboxSnapshot(root?: string) {
  const [state, setState] = useState<{ snapshot?: InboxSnapshot; error?: string }>({});
  const readSnapshot = useRef<() => Promise<void>>(undefined);
  useEffect(() => {
    if (!root) return;
    let alive = true;
    const accept = (snapshot: InboxSnapshot) => {
      if (!alive || snapshot.root !== root) return;
      setState(current => current.snapshot?.root === root && current.snapshot.revision >= snapshot.revision ? current : { snapshot });
    };
    const unsubscribe = window.workspace.onInboxChanged(accept);
    const read = () => window.workspace.getInbox(root).then(accept);
    readSnapshot.current = read;
    void read().catch(error => { if (alive) setState(current => current.snapshot?.root === root ? current : { error: displayError(error) }); });
    return () => { alive = false; readSnapshot.current = undefined; unsubscribe(); };
  }, [root]);
  return { ...(state.snapshot && state.snapshot.root !== root ? {} : state), refresh: async () => { await readSnapshot.current?.(); } };
}

function restoreBucket(key: string): InboxDisposition['kind'] {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null');
    return buckets.find(([id]) => id === saved?.bucket)?.[0] ?? 'active';
  } catch { return 'active'; }
}

function DeadlineTag({ deadlineAt }: { deadlineAt: number }) {
  const [now, setNow] = useState(Date.now);
  const { tone, overdue, next } = inboxDeadlinePhase(deadlineAt, now);
  useEffect(() => {
    if (next === undefined) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(1, Math.min(next - Date.now(), 2_147_483_647)));
    return () => window.clearTimeout(timer);
  }, [next, now]);
  const palette = tagPreset(tone);
  return <Badge variant="outline" className="h-auto max-w-full justify-start leading-tight wrap-anywhere whitespace-normal tabular-nums [&>svg]:shrink-0"
    data-tone={tone} style={{ color: `light-dark(${palette.lightText}, ${palette.darkText})`,
      backgroundColor: `light-dark(${palette.lightBackground}, ${palette.darkBackground})`, borderColor: `light-dark(${palette.lightBorder}, ${palette.darkBorder})` }}>
    <CalendarClock aria-hidden="true" />
    <span>{overdue ? 'Overdue' : tone === 'danger' ? 'Due within 5 min ·' : tone === 'warning' ? 'Due within 1 hr ·' : 'Due'} <time dateTime={new Date(deadlineAt).toISOString()}>{formatLocalDateTime(deadlineAt)}</time></span>
  </Badge>;
}

function CaseEditor({ label, trigger, triggerClass, disabled, initial, taskLink, save }: {
  label: string; trigger: ReactNode; triggerClass: string; disabled: boolean; initial?: InboxFields; taskLink?: boolean;
  save(fields: InboxFields, associate: boolean): Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const titleInput = useRef<HTMLInputElement>(null);
  const associateId = useId();
  const inputClass = 'mt-1.5 block h-9 rounded-md border-border bg-background text-sm font-normal dark:bg-background';
  const labelClass = 'block text-xs leading-4 font-semibold';
  const due = initial?.deadlineAt === undefined ? undefined : localDateTimeFields(initial.deadlineAt);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    setBusy(true);
    setError(undefined);
    try {
      const url = String(values.get('url')).trim() || undefined;
      const deadline = String(values.get('deadline'));
      const [date, time] = deadline.split('T');
      const deadlineAt = deadline ? parseLocalDateTime(date, time) : undefined;
      if (deadline && deadlineAt === undefined) throw new Error('Enter a valid deadline date and time.');
      const note = String(values.get('note')).trim() || undefined;
      await save({ title: String(values.get('title')), note, url, deadlineAt }, values.has('associate'));
      setOpen(false);
    } catch (error) { setError(displayError(error)); }
    finally { setBusy(false); }
  }
  function toggle(next: boolean) {
    if (busy) return;
    setOpen(next);
    setError(undefined);
  }
  return <Popover open={open} onOpenChange={toggle}>
    <PopoverTrigger asChild>
      <Button type="button" size={initial ? 'xs' : 'compact'} variant={initial ? 'compact-outline' : 'inbox-primary'} className={triggerClass} disabled={disabled}>{trigger}</Button>
    </PopoverTrigger>
    <PopoverContent unstyled className="inbox-popover inbox-add-popover" side="bottom" align="start" sideOffset={6} aria-label={label}
      onOpenAutoFocus={event => { event.preventDefault(); titleInput.current?.focus(); }}>
      <form className="inbox-form" onSubmit={event => void submit(event)}>
        <Label className={labelClass}>Title<Input className={inputClass} ref={titleInput} name="title" required maxLength={160} placeholder="What needs doing?" defaultValue={initial?.title} /></Label>
        <Label className={labelClass}>Note <span className="font-normal text-muted-foreground">(optional)</span>
          <Textarea className="mt-1.5 min-h-14 border-border bg-background text-sm font-normal dark:bg-background" name="note"
            rows={2} maxLength={inboxNoteMaxLength} placeholder="What should you remember?" defaultValue={initial?.note} />
        </Label>
        <Label className={labelClass}>Link <span className="font-normal text-muted-foreground">(optional)</span><Input className={inputClass} name="url" type="url" maxLength={2048} placeholder="https://…" defaultValue={initial?.url} /></Label>
        <Label className={labelClass}>Deadline <span className="font-normal text-muted-foreground">(optional)</span>
          <Input className={inputClass} type="datetime-local" name="deadline" defaultValue={due ? `${due.date}T${due.time}` : ''} />
        </Label>
        {taskLink && <div className="flex items-center gap-2">
          <Checkbox id={associateId} name="associate" defaultChecked
            className="size-[13px] rounded-[3px] border-muted-foreground [--primary:light-dark(#0075ff,#99c8ff)] [--primary-foreground:light-dark(white,#132a4d)] [&_[data-slot=checkbox-indicator]>svg]:size-3" />
          <Label htmlFor={associateId} className="text-xs leading-4 font-normal">Link to this task</Label>
        </div>}
        {error && <p role="alert" className="inbox-form-error">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="compact-outline" size="compact" disabled={busy} onClick={() => toggle(false)}>Cancel</Button>
          <Button type="submit" variant="inbox-primary" size="compact" disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button>
        </div>
      </form>
    </PopoverContent>
  </Popover>;
}

function InboxCard({ item, taskTitle, pending, error, onOpen, onEdit, onMoveToEnd, onToggleNow, onDelete, onUndoDelete, change }: {
  item: InboxItem; taskTitle?: string; pending: boolean; error?: string; onOpen(): void; onEdit(fields: InboxFields): Promise<void>;
  onMoveToEnd(): void; onToggleNow?(): void; onDelete(): void; onUndoDelete(): void; change(next: InboxDisposition): void;
}) {
  const { label, icon: Icon, tone } = providers[item.provider];
  const { disposition, stale, deleting } = item;
  const url = item.editable?.url;
  const context = item.conversationHref ? undefined : taskTitle || (!url && item.context) || item.taskId;
  const note = item.conversationHref ? taskTitle : item.note;
  return <li className="group/case inbox-card min-w-0" data-inbox-source={item.provider}>
    <Card size="sm" className={`gap-2 rounded-lg border border-border py-2 ring-0${deleting ? ' flex-row items-center justify-between gap-0 border-dashed bg-muted/40' : ''}`}>
      <CardContent className="min-w-0 px-(--inbox-card-inset)">
        {deleting ? <p role="status" className="wrap-anywhere text-xs text-muted-foreground">Removing “{item.title}”…</p> : <>
          <h3 className="wrap-anywhere text-[13px] leading-snug font-semibold">
            <span aria-hidden="true" className="mr-1.5" title={label}><Icon aria-hidden="true" className={`inline size-[1em] align-[-0.12em] ${tone}`} /></span>{item.conversationHref ? <a href={item.conversationHref} aria-disabled={pending || undefined}
              className="rounded-sm underline underline-offset-2 focus-visible:outline-2"
              onClick={event => { event.preventDefault(); if (!pending) onOpen(); }}>{item.title}</a> : item.title}
          </h3>
          {note && <p className="inbox-note mt-1 wrap-anywhere text-xs leading-snug whitespace-pre-wrap text-muted-foreground group-hover/case:text-foreground group-focus-within/case:text-foreground">{note}</p>}
          {(url || context || stale) && <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            {url && <a href={url} title={url} aria-disabled={pending || undefined}
              className="min-w-0 truncate rounded-sm text-[color:light-dark(#205ca6,#94c6ff)] underline underline-offset-2 focus-visible:outline-2"
              onClick={event => { event.preventDefault(); if (!pending) onOpen(); }}>{item.context || new URL(url).hostname}</a>}
            {context && <span className="min-w-0 truncate" title={context}>{context}</span>}
            {stale && <Badge variant="secondary" className="inbox-stale h-auto rounded bg-(--inbox-stale-background) px-1.5 py-px leading-none text-(--inbox-stale-foreground)">Source offline</Badge>}
          </div>}
          <p className="mt-1 wrap-anywhere text-xs leading-snug text-muted-foreground">
            Added <time dateTime={new Date(item.addedAt).toISOString()}>{formatLocalDateTime(item.addedAt)}</time>
          </p>
          {item.deadlineAt !== undefined && <div className="mt-1.5 flex">
            <DeadlineTag key={item.deadlineAt} deadlineAt={item.deadlineAt} />
          </div>}
          {disposition.kind === 'snoozed' && <p className="mt-1.5 text-xs text-muted-foreground">
            Returns <time dateTime={new Date(disposition.until).toISOString()}>{formatLocalDateTime(disposition.until)}</time>
          </p>}
        </>}
        {error && <p role="alert" className="mt-1.5 wrap-anywhere text-xs text-destructive">{error}</p>}
      </CardContent>
      <div className={`flex flex-wrap items-center justify-end gap-1.5 px-(--inbox-card-inset) ${deleting ? 'shrink-0 pl-0' : 'inbox-actions'}`}
        aria-label={`Actions for ${item.title}`} role="group">
        {!deleting && <>
          {item.editable && <CaseEditor label="Edit case" trigger={<><Pencil aria-hidden="true" /> Edit</>}
            triggerClass="inbox-edit mr-auto" disabled={pending} initial={{ title: item.title, note: item.note, url: item.editable.url, deadlineAt: item.deadlineAt }} save={onEdit} />}
          {item.provider === 'pi' && !item.conversationHref && <Button type="button" variant="inbox-open" size="xs" title="Open in Pi" disabled={pending} onClick={onOpen}>
            Open in Pi<ArrowUpRight aria-hidden="true" />
          </Button>}
          {disposition.kind === 'active' && onToggleNow && <Button type="button" variant="compact-outline" size="icon-xs" className="hover:bg-muted" disabled={pending} onClick={onToggleNow}
            aria-label={item.inNow ? 'Unpin from Now' : 'Pin to Now'} title={item.inNow ? 'Unpin from Now' : 'Pin to Now'}>
            {item.inNow ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}
          </Button>}
          {disposition.kind === 'active' && <Button type="button" variant="compact-outline" size="icon-xs" className="hover:bg-muted" disabled={pending} onClick={onMoveToEnd} aria-label="Move to end" title="Move to the end of the queue">
            <ArrowDownToLine aria-hidden="true" />
          </Button>}
          {disposition.kind !== 'active' && <Button type="button" variant="compact-outline" size="xs" className="hover:bg-muted" disabled={pending} onClick={() => change(active)}>{disposition.kind === 'snoozed' ? 'Wake now' : 'Reopen'}</Button>}
          {disposition.kind !== 'done' && <div className="flex shrink-0 gap-1.5">
            {disposition.kind === 'active' && <SnoozeButton title={item.title} disabled={pending} snooze={until => change({ kind: 'snoozed', until })} />}
            <Button type="button" variant="inbox-done" size="icon-xs" disabled={pending} onClick={() => change(done)} aria-label="Done" title="Mark as done">
              <Check aria-hidden="true" />
            </Button>
          </div>}
        </>}
        {disposition.kind === 'done' && <Button type="button" variant={deleting ? 'compact-outline' : 'destructive'} size={deleting ? 'xs' : 'icon-xs'}
          aria-disabled={pending || undefined} className="aria-disabled:opacity-50"
          onClick={() => { if (!pending) (deleting ? onUndoDelete : onDelete)(); }}
          aria-label={deleting ? `Undo deletion: ${item.title}` : 'Delete'} title={deleting ? 'Undo deletion' : 'Delete from Inbox'}>
          {deleting ? 'Undo' : <Trash2 aria-hidden="true" />}
        </Button>}
      </div>
    </Card>
  </li>;
}

export function InboxView() {
  const inbox = useContext(InboxContext);
  const { root, taskId } = inbox ?? {};
  const filterKey = `workspace-inbox-filters:v1:${JSON.stringify([root, 'sidebar'])}`;
  const [bucket, setBucket] = useState(() => restoreBucket(filterKey));
  const [undoChange, setUndoChange] = useState<InboxChange>();
  const [actionError, setActionError] = useState<{ occurrence?: string; text: string }>();
  const [pending, setPending] = useState(() => new Set<string>());
  useEffect(() => {
    try { localStorage.setItem(filterKey, JSON.stringify({ bucket })); } catch { /* Status filtering still works in this window. */ }
  }, [filterKey, bucket]);
  if (!inbox || !root) return null;

  const cases = inbox.snapshot?.items ?? [];
  const rows = {
    active: cases.filter(item => item.disposition.kind === 'active'),
    snoozed: cases.filter(item => item.disposition.kind === 'snoozed'),
    done: cases.filter(item => item.disposition.kind === 'done'),
  };
  const pinnedItems = rows.active.filter(item => item.inNow);
  const nowItems = bucket === 'active' ? pinnedItems : [];
  const canPinToNow = pinnedItems.length < (inbox.snapshot?.nowLimit ?? 0);
  const items = rows[bucket].filter(item => !item.inNow);

  async function runAction(ref: InboxRef, perform: () => Promise<void>, undo = false) {
    const { id } = ref;
    const occurrence = undo ? undefined : occurrenceKey(ref);
    setPending(previous => new Set(previous).add(id));
    setActionError(current => current?.occurrence === occurrence ? undefined : current);
    try { await perform(); }
    catch (error) {
      // A missed update can leave a resolved or replaced case on screen. Never retry against a newer occurrence.
      await inbox!.refresh().catch(() => {});
      setActionError({ occurrence, text: displayError(error) });
    }
    finally { setPending(previous => { const next = new Set(previous); next.delete(id); return next; }); }
  }
  function open({ id, version, conversationHref }: InboxItem) {
    return runAction({ id, version }, () => conversationHref ? inbox!.openConversation(conversationHref) : inbox!.open({ id, version }));
  }
  function moveToEnd({ id, version }: InboxRef) {
    return runAction({ id, version }, async () => { await window.workspace.moveInboxToEnd(root!, { id, version }); });
  }
  function deleteCase({ id, version }: InboxRef) {
    return runAction({ id, version }, async () => {
      await window.workspace.deleteInboxItem(root!, { id, version });
      setUndoChange(current => current?.id === id && current.version === version ? undefined : current);
    });
  }
  function undoDelete({ id, version }: InboxRef) {
    return runAction({ id, version }, () => window.workspace.undoInboxDelete(root!, { id, version }));
  }
  function apply(change: InboxChange, undo = false) {
    return runAction(change, async () => {
      await window.workspace.changeInbox(root!, change);
      setUndoChange(current => undo
        ? current === change ? undefined : current
        : { ...change, disposition: change.expected, expected: change.disposition });
      // Render the saved status even if the change notification was missed.
      await inbox!.refresh().catch(() => {});
    }, undo);
  }
  async function add(fields: InboxFields, associate: boolean) {
    await window.workspace.addInboxItem(root!, { ...fields, taskId: associate ? taskId : undefined });
    setBucket('active');
  }
  async function edit({ id, version }: InboxRef, fields: InboxFields) {
    await window.workspace.editInboxItem(root!, { id, version, ...fields });
  }
  function renderCard(item: InboxItem) {
    const taskTitle = item.taskId ? inbox!.taskTitles.get(item.taskId)?.title : undefined;
    const occurrence = occurrenceKey(item);
    return <InboxCard key={occurrence} item={item} taskTitle={taskTitle}
      pending={pending.has(item.id)} error={actionError?.occurrence === occurrence ? actionError.text : undefined} onOpen={() => void open(item)}
      onEdit={fields => edit(item, fields)} onMoveToEnd={() => void moveToEnd(item)}
      onDelete={() => void deleteCase(item)} onUndoDelete={() => void undoDelete(item)}
      onToggleNow={item.inNow || canPinToNow ? () => void runAction(item, () => window.workspace.setInboxNow(root!, {
        id: item.id, version: item.version, pinned: !item.inNow,
      })) : undefined}
      change={disposition => void apply({ id: item.id, version: item.version, expected: item.disposition, disposition })} />;
  }

  return <section aria-label="Inbox" className="inbox-view">
    <div className="inbox-inner">
      <div className="inbox-controls">
        <div className="inbox-toolbar-filters">
          <ToggleGroup type="single" size="sm" spacing={0.5} aria-label="Inbox status" value={bucket}
            className="max-w-full flex-wrap bg-muted p-0.5"
            onValueChange={value => {
              const next = buckets.find(([id]) => id === value)?.[0];
              if (next) setBucket(next);
            }}>
            {buckets.map(([id, label, Icon]) => <ToggleGroupItem key={id} value={id} title={label} aria-label={`${label} ${rows[id].length}`}
              className="h-7 cursor-pointer gap-1.5 rounded-md border border-transparent text-xs text-muted-foreground data-[state=on]:border-border data-[state=on]:bg-background data-[state=on]:font-semibold data-[state=on]:text-foreground">
              <Icon aria-hidden="true" /><Badge variant="secondary" className="h-auto min-w-4 rounded bg-muted px-1 py-px text-[10px] leading-none text-inherit tabular-nums">{rows[id].length}</Badge>
            </ToggleGroupItem>)}
          </ToggleGroup>
        </div>
        <div className="ml-auto flex min-w-0 items-center gap-1.5">
          {actionError && !actionError.occurrence && <span role="alert" className="wrap-anywhere text-xs text-destructive">{actionError.text}</span>}
          {undoChange && <Button type="button" variant="compact-outline" size="icon" aria-label="Undo" title="Undo last status change"
            disabled={pending.has(undoChange.id)} onClick={() => void apply(undoChange, true)}><Undo2 aria-hidden="true" /></Button>}
          <CaseEditor label="Add case" trigger={<><Plus aria-hidden="true" /> Add</>} triggerClass="ml-auto"
            disabled={!!inbox.error || !inbox.snapshot} taskLink={!!taskId} save={add} />
        </div>
      </div>
      {inbox.error || !inbox.snapshot ? <Empty className="inbox-empty">
        {inbox.error ? <EmptyDescription role="alert" className="text-destructive">{inbox.error}</EmptyDescription>
          : <EmptyDescription role="status">Loading Inbox…</EmptyDescription>}
      </Empty> : nowItems.length || items.length ? <>
        {!!nowItems.length && <section aria-label="Now" className="mt-3 border-b border-border pb-3">
          <h2 className="flex items-center gap-1.5 text-xs font-semibold"><Pin aria-hidden="true" className="size-3.5" />Now</h2>
          <ul aria-label="Pinned cases" className="inbox-list">{nowItems.map(renderCard)}</ul>
        </section>}
        {!!items.length && <ul aria-label="Cases" className="inbox-list">{items.map(renderCard)}</ul>}
      </> : <Empty className="inbox-empty">
          <EmptyHeader>
            <EmptyMedia variant="icon" className="mb-1 size-11 rounded-full text-muted-foreground" aria-hidden="true">
              {bucket === 'snoozed' ? <Clock3 className="size-[22px]" /> : bucket === 'done' ? <Check className="size-[22px]" /> : <Inbox className="size-[22px]" />}
            </EmptyMedia>
            <h3 className="font-semibold">{bucket === 'snoozed' ? 'Nothing snoozed' : bucket === 'done' ? 'Nothing marked done' : 'You’re all caught up'}</h3>
            <EmptyDescription className="max-w-xs leading-normal">{bucket === 'snoozed' ? 'Snoozed cases return to Needs attention when it’s time to act.' : bucket === 'done' ? 'Completed cases appear here.' : 'Pi questions and completed turns appear automatically. Add a case to follow up on anything else.'}</EmptyDescription>
          </EmptyHeader>
        </Empty>}
    </div>
  </section>;
}
