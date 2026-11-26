import { Badge } from '@/ui/shadcn/badge';
import { Button } from '@/ui/shadcn/button';
import { Card, CardContent, CardFooter } from '@/ui/shadcn/card';
import { Checkbox } from '@/ui/shadcn/checkbox';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia } from '@/ui/shadcn/empty';
import { Input } from '@/ui/shadcn/input';
import { Label } from '@/ui/shadcn/label';
import { NativeSelect, NativeSelectOption } from '@/ui/shadcn/native-select';
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/shadcn/popover';
import { ToggleGroup, ToggleGroupItem } from '@/ui/shadcn/toggle-group';
import { ArrowDownToLine, ArrowUpRight, CalendarClock, Check, Clock3, ClipboardList, GitPullRequest, Inbox, Link2, ListFilter, MessageCircle, Pencil, Plus, Terminal, Undo2 } from 'lucide-react';
import { createContext, useContext, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { InboxChange, InboxDisposition, InboxFields, InboxItem, InboxProvider, InboxRef, InboxSnapshot } from '../../shared/inbox';
import { formatLocalDateTime, localDateTimeFields, parseLocalDateTime } from '../../shared/local-date-time';
import { inboxDeadlinePhase } from '../../shared/inbox-deadline';
import { tagPreset } from '../../shared/tag-palette';
import { displayError } from './display-error';
import { SnoozeButton } from './inbox-snooze';

const providers = {
  pi: { label: 'Pi', icon: Terminal, tone: 'inbox-source-pi', action: 'Open in Pi' },
  slack: { label: 'Slack', icon: MessageCircle, tone: 'inbox-source-slack', action: 'Open Slack' },
  github: { label: 'GitHub', icon: GitPullRequest, tone: 'inbox-source-github', action: 'Open PR' },
  link: { label: 'Web link', icon: Link2, tone: 'inbox-source-link', action: 'Open link' },
  manual: { label: 'Manual', icon: ClipboardList, tone: 'inbox-source-manual', action: undefined },
} as const;
const buckets = [['active', 'Needs attention', Inbox], ['snoozed', 'Snoozed', Clock3], ['done', 'Done', Check]] as const;
const active = { kind: 'active' } as const;
const done = { kind: 'done' } as const;
const filterClass = 'min-w-0 max-w-full [&>select]:cursor-pointer [&>select]:rounded-md [&>select]:border-border [&>select]:bg-background [&>select]:text-xs [&>select]:font-medium dark:[&>select]:bg-background dark:[&>select:hover]:bg-background';

type InboxContextValue = {
  root?: string;
  snapshot?: InboxSnapshot;
  error?: string;
  taskTitles: ReadonlyMap<string, { title: string }>;
  open(ref: InboxRef): Promise<void>;
};
export const InboxContext = createContext<InboxContextValue | null>(null);

export function useInboxSnapshot(root?: string) {
  const [state, setState] = useState<{ snapshot?: InboxSnapshot; error?: string }>({});
  useEffect(() => {
    if (!root) return;
    let alive = true;
    const accept = (snapshot: InboxSnapshot) => {
      if (!alive || snapshot.root !== root) return;
      setState(current => current.snapshot?.root === root && current.snapshot.revision >= snapshot.revision ? current : { snapshot });
    };
    const unsubscribe = window.workspace.onInboxChanged(accept);
    void window.workspace.getInbox(root).then(accept, error => { if (alive) setState(current => current.snapshot?.root === root ? current : { error: displayError(error) }); });
    return () => { alive = false; unsubscribe(); };
  }, [root]);
  return state.snapshot && state.snapshot.root !== root ? {} : state;
}

type Filters = { source: InboxProvider | 'all'; scope: 'workspace' | 'task'; bucket: InboxDisposition['kind'] };
function restoreFilters(key: string, taskId?: string): Filters {
  const initial: Filters = { source: 'all', scope: taskId ? 'task' : 'workspace', bucket: 'active' };
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (saved?.source && Object.hasOwn(providers, saved.source)) initial.source = saved.source;
    if (saved?.scope === 'workspace') initial.scope = saved.scope;
    if (buckets.some(([id]) => id === saved?.bucket)) initial.bucket = saved.bucket;
  } catch { /* Invalid or unavailable preferences do not hide the inbox. */ }
  return initial;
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
    <span>{overdue ? 'Overdue' : 'Due'} <time dateTime={new Date(deadlineAt).toISOString()}>{formatLocalDateTime(deadlineAt)}</time></span>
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
      await save({ title: String(values.get('title')), url, deadlineAt }, values.has('associate'));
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
    <PopoverContent unstyled className="inbox-popover inbox-add-popover" side="bottom" align={initial ? 'start' : 'end'} sideOffset={6} aria-label={label}
      onOpenAutoFocus={event => { event.preventDefault(); titleInput.current?.focus(); }}>
      <form className="inbox-form" onSubmit={event => void submit(event)}>
        <Label className={labelClass}>Title<Input className={inputClass} ref={titleInput} name="title" required maxLength={160} placeholder="What needs doing?" defaultValue={initial?.title} /></Label>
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

function InboxCard({ item, taskTitle, pending, error, onOpen, onEdit, onMoveToEnd, change }: {
  item: InboxItem; taskTitle?: string; pending: boolean; error?: string; onOpen(): void; onEdit(fields: InboxFields): Promise<void>;
  onMoveToEnd?(): void; change(next: InboxDisposition): void;
}) {
  const { label, icon: Icon, tone, action } = providers[item.provider];
  const { disposition, stale } = item;
  const context = taskTitle || item.context || item.taskId;
  return <li className="inbox-card min-w-0" data-inbox-source={item.provider}>
    <Card size="sm" className="gap-0 overflow-visible rounded-t-lg rounded-b-[var(--inbox-card-bottom-radius,var(--radius-lg))] border border-border py-0 ring-0">
      <CardContent className="flex min-w-0 items-center gap-3 px-(--inbox-card-inset) py-3">
        <div className={`inbox-source ${tone}`} aria-hidden="true"><Icon size={20} strokeWidth={1.8} /></div>
        <div className="min-w-0 flex-1">
          <div className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <span className="font-semibold text-foreground">{label}</span>
            {context && <span className="min-w-0 truncate" title={context}>· {context}</span>}
            {stale && <Badge variant="secondary" className="inbox-stale h-auto rounded bg-(--inbox-stale-background) px-1.5 py-px leading-none text-(--inbox-stale-foreground)">Source offline</Badge>}
          </div>
          <h3 className="wrap-anywhere text-[0.925rem] leading-tight font-semibold">{item.title}</h3>
          {item.deadlineAt !== undefined && <div className="mt-1.5">
            <DeadlineTag key={item.deadlineAt} deadlineAt={item.deadlineAt} />
          </div>}
          {disposition.kind === 'snoozed' && <p className="mt-1.5 text-xs text-muted-foreground">
            Returns <time dateTime={new Date(disposition.until).toISOString()}>{formatLocalDateTime(disposition.until)}</time>
          </p>}
          {error && <p role="alert" className="mt-1.5 wrap-anywhere text-xs text-destructive">{error}</p>}
        </div>
      </CardContent>
      <CardFooter className="inbox-card-actions flex-wrap justify-end gap-1.5 rounded-b-lg border-border bg-[color-mix(in_srgb,var(--muted)_30%,var(--card))] px-(--inbox-card-inset) py-2" aria-label={`Actions for ${item.title}`} role="group">
        {item.editable && <CaseEditor label="Edit case" trigger={<><Pencil aria-hidden="true" /> Edit</>}
          triggerClass="mr-auto" disabled={pending} initial={{ title: item.title, url: item.editable.url, deadlineAt: item.deadlineAt }} save={onEdit} />}
        {action && <Button type="button" variant="inbox-open" size="xs" title={action} disabled={pending} onClick={onOpen}>
          {action}<ArrowUpRight aria-hidden="true" />
        </Button>}
        {disposition.kind === 'active' && onMoveToEnd && <Button type="button" variant="compact-outline" size="icon-xs" className="hover:bg-muted" disabled={pending} onClick={onMoveToEnd} aria-label="Move to end" title="Move to the end of the queue">
          <ArrowDownToLine aria-hidden="true" />
        </Button>}
        {disposition.kind !== 'done' && <div className="flex shrink-0 gap-1.5">
          {disposition.kind === 'active' && <SnoozeButton title={item.title} disabled={pending} snooze={until => change({ kind: 'snoozed', until })} />}
          <Button type="button" variant="inbox-done" size="icon-xs" disabled={pending} onClick={() => change(done)} aria-label="Done" title="Mark as done">
            <Check aria-hidden="true" />
          </Button>
        </div>}
        {disposition.kind !== 'active' && <Button type="button" variant="compact-outline" size="xs" className="hover:bg-muted" disabled={pending} onClick={() => change(active)}>{disposition.kind === 'snoozed' ? 'Wake now' : 'Reopen'}</Button>}
      </CardFooter>
    </Card>
  </li>;
}

export function InboxView({ moduleId, taskId }: { moduleId: string; taskId?: string }) {
  const inbox = useContext(InboxContext);
  const root = inbox?.root;
  const filterKey = `workspace-inbox-filters:v1:${JSON.stringify([root, moduleId])}`;
  const [filters, setFilters] = useState(() => restoreFilters(filterKey, taskId));
  const [undoChange, setUndoChange] = useState<InboxChange>();
  const [actionError, setActionError] = useState<{ id?: string; text: string }>();
  const [pending, setPending] = useState(() => new Set<string>());
  useEffect(() => {
    try { localStorage.setItem(filterKey, JSON.stringify(filters)); } catch { /* Filters still work for the current view. */ }
  }, [filterKey, filters]);
  if (!inbox || !root) return null;

  const scoped = (inbox.snapshot?.items ?? []).filter(item => (!taskId || filters.scope !== 'task' || item.taskId === taskId)
    && (filters.source === 'all' || item.provider === filters.source));
  const counts = { active: 0, snoozed: 0, done: 0 };
  for (const item of scoped) counts[item.disposition.kind]++;
  const items = scoped.filter(item => item.disposition.kind === filters.bucket);

  async function runAction(id: string, perform: () => Promise<void>, undo = false) {
    const errorId = undo ? undefined : id;
    setPending(previous => new Set(previous).add(id));
    setActionError(current => current?.id === errorId ? undefined : current);
    try { await perform(); }
    catch (error) { setActionError({ id: errorId, text: displayError(error) }); }
    finally { setPending(previous => { const next = new Set(previous); next.delete(id); return next; }); }
  }
  function open({ id, version }: InboxRef) {
    return runAction(id, () => inbox!.open({ id, version }));
  }
  function moveToEnd({ id, version }: InboxRef) {
    return runAction(id, async () => { await window.workspace.moveInboxToEnd(root!, { id, version }); });
  }
  function apply(change: InboxChange, undo = false) {
    return runAction(change.id, async () => {
      await window.workspace.changeInbox(root!, change);
      setUndoChange(current => undo
        ? current === change ? undefined : current
        : { ...change, disposition: change.expected, expected: change.disposition });
    }, undo);
  }
  async function add(fields: InboxFields, associate: boolean) {
    await window.workspace.addInboxItem(root!, { ...fields, taskId: associate ? taskId : undefined });
    setFilters(current => ({ ...current, source: 'all', bucket: 'active', scope: taskId && !associate ? 'workspace' : current.scope }));
  }
  async function edit({ id, version }: InboxRef, fields: InboxFields) {
    await window.workspace.editInboxItem(root!, { id, version, ...fields });
  }

  return <section aria-label="Inbox" className="inbox-view">
    <div className="inbox-inner">
      <div className="inbox-controls">
        <div className="inbox-toolbar-filters">
          <ToggleGroup type="single" size="sm" spacing={0.5} aria-label="Inbox status" value={filters.bucket}
            className="max-w-full flex-wrap bg-muted p-0.5"
            onValueChange={value => {
              const bucket = buckets.find(([id]) => id === value)?.[0];
              if (bucket) setFilters(current => ({ ...current, bucket }));
            }}>
            {buckets.map(([id, label, Icon]) => <ToggleGroupItem key={id} value={id} title={label} aria-label={`${label} ${counts[id]}`}
              className="h-7 cursor-pointer gap-1.5 rounded-md border border-transparent text-xs text-muted-foreground data-[state=on]:border-border data-[state=on]:bg-background data-[state=on]:font-semibold data-[state=on]:text-foreground">
              <Icon aria-hidden="true" /><Badge variant="secondary" className="h-auto min-w-4 rounded bg-muted px-1 py-px text-[10px] leading-none text-inherit tabular-nums">{counts[id]}</Badge>
            </ToggleGroupItem>)}
          </ToggleGroup>
          <div className="relative max-w-full min-w-0">
            <NativeSelect className={`${filterClass} [&>select]:pl-7 [&>svg]:right-2 [&>svg]:size-3.5`} aria-label="Source filter" value={filters.source} onChange={event => {
              const value = event.target.value;
              setFilters(current => ({ ...current, source: Object.hasOwn(providers, value) ? value as InboxProvider : 'all' }));
            }}>
              <NativeSelectOption value="all">All sources</NativeSelectOption>
              {Object.entries(providers).map(([id, { label }]) => <NativeSelectOption key={id} value={id}>{label}</NativeSelectOption>)}
            </NativeSelect>
            <ListFilter size={14} className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          </div>
          {taskId && <NativeSelect className={`${filterClass} [&>select]:pr-5 [&>select]:pl-2 [&>svg]:right-1 [&>svg]:size-3.5`} aria-label="Task filter" value={filters.scope} onChange={event => {
            const scope = event.target.value === 'task' ? 'task' : 'workspace';
            setFilters(current => ({ ...current, scope }));
          }}>
            <NativeSelectOption value="task">This task</NativeSelectOption>
            <NativeSelectOption value="workspace">All workspace</NativeSelectOption>
          </NativeSelect>}
        </div>
        <div className="ml-auto flex min-w-0 items-center gap-1.5">
          {actionError && !actionError.id && <span role="alert" className="wrap-anywhere text-xs text-destructive">{actionError.text}</span>}
          {undoChange && <Button type="button" variant="compact-outline" size="icon" aria-label="Undo" title="Undo last status change"
            disabled={pending.has(undoChange.id)} onClick={() => void apply(undoChange, true)}><Undo2 aria-hidden="true" /></Button>}
          <CaseEditor label="Add case" trigger={<><Plus aria-hidden="true" /> Add</>} triggerClass="ml-auto"
            disabled={!!inbox.error || !inbox.snapshot} taskLink={!!taskId} save={add} />
        </div>
      </div>
      {inbox.error || !inbox.snapshot ? <Empty className="inbox-empty">
        {inbox.error ? <EmptyDescription role="alert" className="text-destructive">{inbox.error}</EmptyDescription>
          : <EmptyDescription role="status">Loading Inbox…</EmptyDescription>}
      </Empty> : items.length ? <ul aria-label="Cases" className="inbox-list">
          {items.map((item, index) => <InboxCard key={`${item.id}:${item.version}`} item={item} taskTitle={item.taskId ? inbox.taskTitles.get(item.taskId)?.title : undefined}
            pending={pending.has(item.id)} error={actionError?.id === item.id ? actionError.text : undefined} onOpen={() => void open(item)} onEdit={fields => edit(item, fields)} onMoveToEnd={index < items.length - 1 ? () => void moveToEnd(item) : undefined}
            change={disposition => void apply({ id: item.id, version: item.version, expected: item.disposition, disposition })} />)}
        </ul> : <Empty className="inbox-empty">
          <EmptyHeader>
            <EmptyMedia variant="icon" className="mb-1 size-11 rounded-full text-muted-foreground" aria-hidden="true">
              {filters.bucket === 'snoozed' ? <Clock3 className="size-[22px]" /> : filters.bucket === 'done' ? <Check className="size-[22px]" /> : <Inbox className="size-[22px]" />}
            </EmptyMedia>
            <h3 className="font-semibold">{filters.bucket === 'snoozed' ? 'Nothing snoozed' : filters.bucket === 'done' ? 'Nothing marked done' : filters.source !== 'all' || filters.scope === 'task' ? 'No matching cases' : 'You’re all caught up'}</h3>
            <EmptyDescription className="max-w-xs leading-normal">{filters.bucket === 'snoozed' ? 'Snoozed cases return to Needs attention when it’s time to act.' : filters.bucket === 'done' ? 'Cases you mark done appear here. Reopen any that need another look.' : 'Pi questions appear automatically. Add a case to follow up on anything else.'}</EmptyDescription>
          </EmptyHeader>
        </Empty>}
    </div>
  </section>;
}
