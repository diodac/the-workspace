import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { browserUrl } from '../shared/browser';
import { inboxDeadlinePhase, lastInboxDeadlineThreshold } from '../shared/inbox-deadline';
import { inboxSnoozeError, isInboxSnoozeTime } from '../shared/inbox-snooze';
import { defaultInboxNowLimit, inboxNoteMaxLength, maxInboxNowLimit } from '../shared/inbox';
import type { InboxChange, InboxDestination, InboxDisposition, InboxItem, InboxProvider, InboxRef, InboxSnapshot } from '../shared/inbox';

export const inboxKey = (...parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const idSchema = z.string().regex(/^[a-f0-9]{64}$/);
const refSchema = z.object({ id: idSchema, version: idSchema });
const dispositionSchema = z.discriminatedUnion('kind', [z.object({ kind: z.literal('active') }), z.object({ kind: z.literal('done') }),
  z.object({ kind: z.literal('snoozed'), until: z.number().int().nonnegative() })]);
const changeSchema = refSchema.extend({ disposition: dispositionSchema, expected: dispositionSchema });
const deadlineSchema = z.number().int().nonnegative().max(Date.UTC(10_000, 0, 1) - 1).optional();
const noteSchema = z.string().trim().max(inboxNoteMaxLength).transform(note => note || undefined).optional();
const invalidFields = (error: z.ZodError) => new Error(error.issues.some(issue => issue.path[0] === 'deadlineAt')
  ? 'Enter a valid deadline date and time.' : error.issues.some(issue => issue.path[0] === 'note')
    ? `Enter a note of up to ${inboxNoteMaxLength} characters.` : 'Enter a title of 1 to 160 characters.');
const fieldsSchema = z.object({ title: z.string().trim().min(1).max(160), note: noteSchema, url: z.string().trim().max(2048).optional(), deadlineAt: deadlineSchema });
const agentDeadline = z.iso.datetime({ offset: true }).transform(value => Date.parse(value)).pipe(deadlineSchema.unwrap());
const agentFields = fieldsSchema.omit({ deadlineAt: true }).extend({ deadline: agentDeadline.optional() }).strict();

export function readAgentInboxFields(input: unknown) {
  const parsed = agentFields.safeParse(input);
  if (!parsed.success) {
    if (parsed.error.issues.some(issue => issue.path[0] === 'deadline')) throw new Error('Use an ISO 8601 deadline with an explicit UTC offset.');
    if (parsed.error.issues.some(issue => issue.code === 'unrecognized_keys')) throw new Error('Only title, note, url and deadline are accepted. The task is determined by the Pi session.');
    throw invalidFields(parsed.error);
  }
  const { deadline, ...fields } = parsed.data;
  return { ...fields, deadlineAt: deadline };
}

const draftSchema = fieldsSchema.extend({ taskId: z.string().min(1).max(1024).optional() });
const editSchema = fieldsSchema.extend(refSchema.shape);
function readDraftUrl(input: string | undefined) {
  if (!input) return undefined;
  const url = browserUrl(input)?.href;
  if (!url || url.length > 2048) throw new Error('Enter a valid HTTP(S) link or leave it blank.');
  return url;
}
// Retain the existing on-disk key and accept older link entries without a title.
const savedCaseSchema = refSchema.extend({ url: z.string().max(2048).refine(value => !!browserUrl(value)).optional(), title: z.string().max(160),
  note: noteSchema, taskId: draftSchema.shape.taskId, addedAt: z.number().int().nonnegative(), deadlineAt: deadlineSchema }).refine(({ url, title }) => !!url || !!title.trim());
const nowLimitSchema = z.number().int().min(0).max(maxInboxNowLimit);
const nowChangeSchema = refSchema.extend({ pinned: z.boolean() });
const pendingDeleteSchema = refSchema.extend({ deleteAt: z.number().int().nonnegative() });
const fileSchema = z.object({ format: z.literal(1), nowLimit: nowLimitSchema.optional(), nowPins: z.array(refSchema).optional(), links: z.array(savedCaseSchema),
  decisions: z.array(refSchema.extend({ disposition: dispositionSchema })), queueTail: z.array(refSchema.extend({ movedAt: z.number().int().nonnegative().optional() })).optional(),
  deletedSources: z.array(refSchema).optional(), pendingDeletes: z.array(pendingDeleteSchema).optional() });
type FileState = z.infer<typeof fileSchema>;
type ItemDestination = Exclude<InboxDestination, { kind: 'pi-conversation' }> | { kind: 'pi-conversation'; sessionId: string };
type Item = Omit<InboxItem, 'disposition' | 'deleting'> & { destination?: ItemDestination };
export type InboxSourceFact = { id: string; state: 'resolved' | 'unavailable' }
  | { state: 'needed'; item: Omit<Item, 'addedAt'> & { addedAt?: number } };
const active = { kind: 'active' } as const;
const empty = (): FileState => ({ format: 1, links: [], decisions: [] });
const occurrenceKey = ({ id, version }: InboxRef) => `${id}:${version}`;
const deleteUndoMs = 5_000;

export function inboxFile(profile?: string) {
  const memory = new Map<string, FileState>();
  const pending = new Map<string, Promise<unknown>>();
  function serial<T>(root: string, work: () => Promise<T>): Promise<T> {
    const next = (pending.get(root) ?? Promise.resolve()).catch(() => {}).then(work);
    pending.set(root, next);
    return next.finally(() => { if (pending.get(root) === next) pending.delete(root); });
  }
  const pathFor = (root: string) => join(profile!, 'inbox', `${inboxKey(root)}.json`);
  return {
    read: (root: string) => serial(root, async () => {
      if (!profile) return memory.get(root) ?? empty();
      let raw: string;
      try { raw = await readFile(pathFor(root), 'utf8'); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return empty(); throw error; }
      const parsed = fileSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) throw new Error('Could not read the saved Inbox. The original file was not changed.');
      return parsed.data;
    }),
    save: (root: string, state: FileState) => serial(root, async () => {
      if (!profile) { memory.set(root, state); return; }
      const path = pathFor(root);
      await mkdir(dirname(path), { mode: 0o700, recursive: true });
      const temporary = `${path}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, JSON.stringify(state), { mode: 0o600, flag: 'wx' });
        await rename(temporary, path);
      } finally { await rm(temporary, { force: true }); }
    }),
  };
}

function savedItem({ url, ...saved }: FileState['links'][number]): Item {
  if (!url) return { ...saved, provider: 'manual', editable: {} };
  const { hostname, pathname } = new URL(url);
  const provider: InboxProvider = hostname === 'slack.com' || hostname.endsWith('.slack.com') ? 'slack'
    : hostname === 'github.com' && /^\/[^/]+\/[^/]+\/pull\/\d+(?:\/|$)/.test(pathname) ? 'github' : 'link';
  return { ...saved, title: saved.title || (provider === 'slack' ? 'Follow up on Slack' : provider === 'github'
    ? `Review ${pathname.split('/')[2]} #${pathname.split('/')[4]}` : `Follow up on ${hostname}`), provider, context: hostname,
    editable: { url }, destination: { kind: 'web', url } };
}

export function createInbox(root: string, file: ReturnType<typeof inboxFile>, publish: (snapshot: InboxSnapshot) => void, now = Date.now) {
  let closed = false;
  let revision = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const sources = new Map<string, Map<string, Item>>();
  let decisions = new Map<string, FileState['decisions'][number]>();
  let queueTail = new Map<string, NonNullable<FileState['queueTail']>[number]>();
  let deletedSources = new Map<string, InboxRef>();
  let pendingDeletes = new Map<string, z.infer<typeof pendingDeleteSchema>>();
  const isDeleted = (ref: InboxRef) => deletedSources.has(occurrenceKey(ref));
  const isDeleting = (ref: InboxRef) => pendingDeletes.has(occurrenceKey(ref));
  let nowLimit = defaultInboxNowLimit;
  let nowPins: InboxRef[] = [];
  let manualItems = new Map<string, Item>();
  let savedItems: FileState['links'] = [];
  const ready = file.read(root).then(async (state) => {
    nowLimit = state.nowLimit ?? defaultInboxNowLimit;
    nowPins = (state.nowPins ?? []).slice(0, nowLimit);
    savedItems = state.links;
    manualItems = new Map(savedItems.map(entry => [entry.id, savedItem(entry)]));
    decisions = new Map(state.decisions.map(decision => [decision.id, decision]));
    deletedSources = new Map(state.deletedSources?.map(ref => [occurrenceKey(ref), ref]));
    pendingDeletes = new Map(state.pendingDeletes?.map(ref => [occurrenceKey(ref), ref]));
    // Older queue entries have no timestamp. Retain their position until the next threshold crossing.
    const restoredAt = now();
    queueTail = new Map(state.queueTail?.map(ref => [ref.id, { ...ref, movedAt: ref.movedAt ?? restoredAt }]));
    if (!closed) await expireAndPublish();
  });
  void ready.catch(() => {}); // Surface a read error in Inbox requests, not as an unhandled rejection.
  let queue: Promise<unknown> = ready;

  function savedDisposition({ id, version }: InboxRef): InboxDisposition {
    const decision = decisions.get(id);
    return decision?.version === version ? decision.disposition : active;
  }
  function disposition(ref: InboxRef, time = now()): InboxDisposition {
    const status = savedDisposition(ref);
    return status.kind === 'snoozed' && status.until <= time ? active : status;
  }
  function snapshot(time = now()): InboxSnapshot {
    const pinRanks = new Map(nowPins.map(({ id, version }, index) => [id, { version, index }]));
    const pinRank = (item: InboxItem) => {
      const pin = pinRanks.get(item.id);
      return item.disposition.kind === 'active' && pin?.version === item.version ? pin.index : Infinity;
    };
    const items: InboxItem[] = [...[...sources.values()].flatMap(entries => [...entries.values()].filter(item => !isDeleted(item))), ...[...manualItems.values()].reverse()]
      .map(({ destination: _destination, ...item }) => {
        const result: InboxItem = { ...item, disposition: disposition(item, time) };
        if (isDeleting(item)) result.deleting = true;
        return Number.isFinite(pinRank(result)) ? { ...result, inNow: true } : result;
      });
    const ranks = new Map([...queueTail.values()].map((entry, index) => [entry.id, { ...entry, position: index + 1 }]));
    const ordering = new Map(items.map(item => {
      const status = savedDisposition(item);
      const deadline = item.deadlineAt === undefined ? -Infinity : lastInboxDeadlineThreshold(item.deadlineAt, time);
      const wake = status.kind === 'snoozed' && status.until <= time ? status.until : -Infinity;
      const tail = ranks.get(item.id);
      // A later deadline crossing or snooze return supersedes a manual move to the end.
      const rank = tail?.version === item.version && Math.max(deadline, wake) <= (tail.movedAt ?? item.addedAt) ? tail.position : 0;
      return [item, { rank, bumpedAt: Math.max(item.addedAt, deadline, wake) }];
    }));
    const bucket = { active: 0, snoozed: 1, done: 2 };
    items.sort((a, b) => {
      if (a.disposition.kind === 'snoozed' && b.disposition.kind === 'snoozed') return a.disposition.until - b.disposition.until;
      const order = bucket[a.disposition.kind] - bucket[b.disposition.kind];
      if (order) return order;
      if (a.disposition.kind !== 'active') return b.addedAt - a.addedAt;
      const left = ordering.get(a)!;
      const right = ordering.get(b)!;
      return pinRank(a) - pinRank(b) || left.rank - right.rank || right.bumpedAt - left.bumpedAt || b.addedAt - a.addedAt;
    });
    return { root, revision, items, nowLimit };
  }
  function changed(deleteRetryMs = 0) {
    if (closed) return;
    clearTimeout(timer);
    revision++;
    const time = now();
    const next = snapshot(time);
    let wake = Infinity;
    for (const { disposition, deadlineAt } of next.items) {
      if (disposition.kind === 'snoozed') wake = Math.min(wake, disposition.until);
      if (disposition.kind === 'active' && deadlineAt !== undefined) wake = Math.min(wake, inboxDeadlinePhase(deadlineAt, time).next ?? Infinity);
    }
    for (const { deleteAt } of pendingDeletes.values()) wake = Math.min(wake, Math.max(deleteAt, time + deleteRetryMs));
    if (Number.isFinite(wake)) timer = setTimeout(refresh, Math.max(1, Math.min(wake - time, 2_147_483_647))).unref();
    publish(next);
  }
  function checkOpen() { if (closed) throw new Error('The active workspace changed.'); }
  function mutate<T>(work: () => Promise<T>): Promise<T> {
    const next = queue.catch(() => {}).then(async () => { await ready; checkOpen(); return work(); });
    queue = next;
    return next;
  }
  async function save(entries: FileState['links'], newDecisions: typeof decisions, {
    tail = queueTail, pins = nowPins, limit = nowLimit, deleted = deletedSources, removals = pendingDeletes,
  }: { tail?: typeof queueTail; pins?: InboxRef[]; limit?: number; deleted?: typeof deletedSources; removals?: typeof pendingDeletes } = {}) {
    await file.save(root, { format: 1, links: entries, decisions: [...newDecisions.values()], queueTail: [...tail.values()], nowPins: pins, nowLimit: limit,
      deletedSources: deleted.size ? [...deleted.values()] : undefined, pendingDeletes: removals.size ? [...removals.values()] : undefined });
    savedItems = entries;
    decisions = newDecisions;
    queueTail = tail;
    nowPins = pins;
    nowLimit = limit;
    deletedSources = deleted;
    pendingDeletes = removals;
  }
  async function expireDeletes() {
    const time = now();
    const due = [...pendingDeletes.values()].filter(ref => ref.deleteAt <= time);
    if (!due.length) return;
    const updated = new Map(decisions);
    const tail = new Map(queueTail);
    const deleted = new Map(deletedSources);
    const removals = new Map(pendingDeletes);
    const manual = new Set<string>();
    const occurrences = new Set(due.map(occurrenceKey));
    for (const { id, version } of due) {
      const ref = { id, version };
      const key = occurrenceKey(ref);
      removals.delete(key);
      if (updated.get(id)?.version === version) updated.delete(id);
      if (tail.get(id)?.version === version) tail.delete(id);
      if (manualItems.get(id)?.version === version) manual.add(id);
      // Refreshes may report the source again, or a newer occurrence may already be present.
      else deleted.set(key, ref);
    }
    const pins = nowPins.filter(pin => !occurrences.has(occurrenceKey(pin)));
    await save(savedItems.filter(item => !manual.has(item.id)), updated, { tail, pins, deleted, removals });
    for (const id of manual) manualItems.delete(id);
  }
  async function expireAndPublish() {
    try { await expireDeletes(); }
    catch (error) {
      if (!closed) console.error('Could not finalize Inbox deletions; retrying:', error);
      changed(5_000);
      return;
    }
    changed();
  }
  const unpin = (id: string) => nowPins.filter(pin => pin.id !== id);
  function observedItem(id: string) {
    for (const source of sources.values()) {
      const item = source.get(id);
      if (item && !isDeleted(item)) return item;
    }
  }
  function assertLinkAvailable(url?: string, except?: string) {
    if (!url) return;
    const entry = savedItems.find(entry => entry.id !== except && entry.url === url);
    if (!entry) return;
    const status = disposition(entry).kind;
    throw new Error(`This link is already in ${status === 'active' ? 'Inbox' : status === 'snoozed' ? 'Snoozed' : 'Done'}.`);
  }
  function itemFor(ref: InboxRef) {
    const item = manualItems.get(ref.id) ?? observedItem(ref.id);
    if (!item || item.version !== ref.version) throw new Error('This case changed or is no longer available.');
    return item;
  }

  function refresh() { return mutate(expireAndPublish).catch(() => {}); }

  return {
    close() { closed = true; clearTimeout(timer); },
    refresh,
    async snapshot() { await ready; checkOpen(); return snapshot(); },
    reconcile(source: string, facts: readonly InboxSourceFact[]) {
      if (closed) return;
      const previous = sources.get(source) ?? new Map<string, Item>();
      const next = new Map<string, Item>();
      for (const fact of facts) {
        if (fact.state === 'needed') {
          const before = previous.get(fact.item.id);
          next.set(fact.item.id, { ...fact.item, addedAt: fact.item.addedAt ?? (before?.version === fact.item.version ? before.addedAt : now()) });
        } else if (fact.state === 'unavailable') {
          const before = previous.get(fact.id);
          if (before) next.set(fact.id, { ...before, stale: true });
        }
      }
      if (next.size === previous.size && [...next].every(([id, item]) => isDeepStrictEqual(item, previous.get(id)))) return;
      sources.set(source, next);
      refresh();
    },
    add(input: unknown, verifyTask: (id: string) => Promise<void>) {
      return mutate(async () => {
        const parsed = draftSchema.safeParse(input);
        if (!parsed.success) throw invalidFields(parsed.error);
        const { title, note, taskId, deadlineAt } = parsed.data;
        const url = readDraftUrl(parsed.data.url);
        if (taskId) await verifyTask(taskId);
        checkOpen();
        assertLinkAvailable(url);
        // A manually entered case keeps its identity when its link changes.
        const id = inboxKey('manual', randomUUID());
        const entry = { id, version: id, url, title, ...(note === undefined ? {} : { note }), taskId, addedAt: now(), ...(deadlineAt === undefined ? {} : { deadlineAt }) };
        await save([...savedItems, entry], decisions);
        manualItems.set(id, savedItem(entry));
        changed();
      });
    },
    edit(input: unknown) {
      return mutate(async () => {
        const parsed = editSchema.safeParse(input);
        if (!parsed.success) throw invalidFields(parsed.error);
        const { id, version, title, note, deadlineAt } = parsed.data;
        const previous = savedItems.find(entry => entry.id === id && entry.version === version);
        if (!previous) throw new Error('Only manually added cases can be edited.');
        if (isDeleting(previous)) throw new Error('Undo the deletion before editing this case.');
        const url = readDraftUrl(parsed.data.url);
        assertLinkAvailable(url, id);
        if (previous.title === title && previous.note === note && previous.url === url && previous.deadlineAt === deadlineAt) return;
        const entry = { ...previous, title, url, deadlineAt };
        if (note === undefined) delete entry.note;
        else entry.note = note;
        await save(savedItems.map(item => item.id === id ? entry : item), decisions);
        manualItems.set(id, savedItem(entry));
        changed();
      });
    },
    change(input: unknown) {
      return mutate(async () => {
        const parsed = changeSchema.safeParse(input);
        if (!parsed.success) throw new Error('Invalid Inbox action.');
        const { id, version, disposition: next, expected }: InboxChange = parsed.data;
        const item = itemFor({ id, version });
        if (isDeleting(item)) throw new Error('Undo the deletion before changing this case.');
        const current = disposition(item);
        if (current.kind !== expected.kind || (current.kind === 'snoozed' && expected.kind === 'snoozed' && current.until !== expected.until)) {
          throw new Error('This case already changed in another view.');
        }
        if (next.kind === 'snoozed' && !isInboxSnoozeTime(next.until, now())) throw new Error(inboxSnoozeError);
        const updated = new Map(decisions);
        if (next.kind === 'active') updated.delete(id);
        else updated.set(id, { id, version, disposition: next });
        await save(savedItems, updated, { pins: next.kind === 'active' ? nowPins : unpin(id) });
        changed();
      });
    },
    delete(input: unknown) {
      return mutate(async () => {
        const parsed = refSchema.safeParse(input);
        if (!parsed.success) throw new Error('Invalid Inbox case.');
        const ref = parsed.data;
        if (disposition(itemFor(ref)).kind !== 'done') throw new Error('Only completed cases can be deleted.');
        if (isDeleting(ref)) return;
        const removals = new Map(pendingDeletes).set(occurrenceKey(ref), { ...ref, deleteAt: now() + deleteUndoMs });
        await save(savedItems, decisions, { removals });
        changed();
      });
    },
    undoDelete(input: unknown) {
      return mutate(async () => {
        const parsed = refSchema.safeParse(input);
        if (!parsed.success) throw new Error('Invalid Inbox case.');
        const removals = new Map(pendingDeletes);
        if (!removals.delete(occurrenceKey(parsed.data))) throw new Error('This case is no longer waiting to be deleted.');
        await save(savedItems, decisions, { removals });
        changed();
      });
    },
    setNowLimit(input: unknown) {
      return mutate(async () => {
        const parsed = nowLimitSchema.safeParse(input);
        if (!parsed.success) throw new Error(`Choose a whole number between 0 and ${maxInboxNowLimit}.`);
        if (parsed.data === nowLimit) return;
        await save(savedItems, decisions, { pins: nowPins.slice(0, parsed.data), limit: parsed.data });
        changed();
      });
    },
    setNow(input: unknown) {
      return mutate(async () => {
        const parsed = nowChangeSchema.safeParse(input);
        if (!parsed.success) throw new Error('Invalid Now action.');
        const { id, version, pinned } = parsed.data;
        if (disposition(itemFor({ id, version })).kind !== 'active') throw new Error('Only active cases can be in Now.');
        if (pinned === nowPins.some(pin => pin.id === id && pin.version === version)) return;
        const pins = unpin(id).filter(pin => {
          const item = manualItems.get(pin.id) ?? observedItem(pin.id);
          return item?.version === pin.version && disposition(item).kind === 'active';
        });
        if (pinned && pins.length >= nowLimit) throw new Error(nowLimit ? 'Now is full. Unpin a case first or increase the limit in Settings.' : 'Enable Now in Settings first.');
        await save(savedItems, decisions, { pins: pinned ? [...pins, { id, version }] : unpin(id) });
        changed();
      });
    },
    moveToEnd(input: unknown) {
      return mutate(async () => {
        const parsed = refSchema.safeParse(input);
        if (!parsed.success) throw new Error('Invalid Inbox case.');
        const ref = parsed.data;
        const item = itemFor(ref);
        if (disposition(item).kind !== 'active') throw new Error('Only cases that need attention can move to the end of the queue.');
        const updated = new Map(queueTail);
        updated.delete(ref.id);
        updated.set(ref.id, { ...ref, movedAt: now() });
        await save(savedItems, decisions, { tail: updated, pins: unpin(ref.id) });
        changed();
      });
    },
    async destination(input: unknown): Promise<ItemDestination> {
      await ready;
      checkOpen();
      const parsed = refSchema.safeParse(input);
      if (!parsed.success) throw new Error('Invalid Inbox case.');
      const destination = itemFor(parsed.data).destination;
      if (!destination) throw new Error('This case has no source to open.');
      return destination;
    },
    piSource(id: string, version: string) {
      const entry = observedItem(id);
      return !closed && entry?.version === version && entry.destination?.kind === 'pi' ? entry.destination.source : undefined;
    },
  };
}
