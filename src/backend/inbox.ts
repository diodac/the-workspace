import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { browserUrl } from '../shared/browser';
import { inboxSnoozeError, isInboxSnoozeTime } from '../shared/inbox-snooze';
import type { InboxChange, InboxDestination, InboxDisposition, InboxItem, InboxProvider, InboxRef, InboxSnapshot } from '../shared/inbox';

export const inboxKey = (...parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const idSchema = z.string().regex(/^[a-f0-9]{64}$/);
const refSchema = z.object({ id: idSchema, version: idSchema });
const dispositionSchema = z.discriminatedUnion('kind', [z.object({ kind: z.literal('active') }), z.object({ kind: z.literal('done') }),
  z.object({ kind: z.literal('snoozed'), until: z.number().int().nonnegative() })]);
const changeSchema = refSchema.extend({ disposition: dispositionSchema, expected: dispositionSchema });
const deadlineSchema = z.number().int().nonnegative().max(Date.UTC(10_000, 0, 1) - 1).optional();
const invalidFields = (error: z.ZodError) => new Error(error.issues.some(issue => issue.path[0] === 'deadlineAt')
  ? 'Enter a valid deadline date and time.' : 'Enter a title of 1 to 160 characters.');
const fieldsSchema = z.object({ title: z.string().trim().min(1).max(160), url: z.string().trim().max(2048).optional(), deadlineAt: deadlineSchema });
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
  taskId: draftSchema.shape.taskId, addedAt: z.number().int().nonnegative(), deadlineAt: deadlineSchema }).refine(({ url, title }) => !!url || !!title.trim());
const fileSchema = z.object({ format: z.literal(1), links: z.array(savedCaseSchema),
  decisions: z.array(refSchema.extend({ disposition: dispositionSchema })), queueTail: z.array(refSchema).optional() });
type FileState = z.infer<typeof fileSchema>;
type Item = Omit<InboxItem, 'disposition'> & { destination?: InboxDestination };
export type InboxSourceFact = { id: string; state: 'resolved' | 'unavailable' }
  | { state: 'needed'; item: Omit<Item, 'addedAt'> };
const active = { kind: 'active' } as const;
const empty = (): FileState => ({ format: 1, links: [], decisions: [] });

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
  let queueTail = new Map<string, InboxRef>();
  let manualItems = new Map<string, Item>();
  let savedItems: FileState['links'] = [];
  const ready = file.read(root).then((state) => {
    savedItems = state.links;
    manualItems = new Map(savedItems.map(entry => [entry.id, savedItem(entry)]));
    decisions = new Map(state.decisions.map(decision => [decision.id, decision]));
    queueTail = new Map(state.queueTail?.map(ref => [ref.id, ref]));
    if (!closed) changed();
  });
  void ready.catch(() => {}); // Surface a read error in Inbox requests, not as an unhandled rejection.
  let queue: Promise<unknown> = ready;

  function disposition({ id, version }: InboxRef): InboxDisposition {
    const decision = decisions.get(id);
    const status = decision?.version === version ? decision.disposition : active;
    return status.kind === 'snoozed' && status.until <= now() ? active : status;
  }
  function snapshot(): InboxSnapshot {
    const items = [...[...sources.values()].flatMap(entries => [...entries.values()]), ...manualItems.values()]
      .map(({ destination: _destination, ...item }) => ({ ...item, disposition: disposition(item) }));
    const ranks = new Map([...queueTail.values()].map(({ id, version }, index) => [id, { version, position: index + 1 }]));
    const rank = ({ id, version }: InboxItem) => {
      const entry = ranks.get(id);
      return entry?.version === version ? entry.position : 0;
    };
    const priority = (item: InboxItem) => Number(item.provider === 'pi' && !item.stale);
    const bucket = { active: 0, snoozed: 1, done: 2 };
    // A queue position belongs to an occurrence, not to the next request from the same source.
    items.sort((a, b) => {
      if (a.disposition.kind === 'snoozed' && b.disposition.kind === 'snoozed') return a.disposition.until - b.disposition.until;
      return bucket[a.disposition.kind] - bucket[b.disposition.kind]
        || (a.disposition.kind === 'active' ? rank(a) - rank(b) : 0)
        || priority(b) - priority(a) || b.addedAt - a.addedAt;
    });
    return { root, revision, items };
  }
  function changed() {
    if (closed) return;
    clearTimeout(timer);
    revision++;
    const next = snapshot();
    let wake = Infinity;
    for (const { disposition } of next.items) if (disposition.kind === 'snoozed') wake = Math.min(wake, disposition.until);
    if (Number.isFinite(wake)) timer = setTimeout(changed, Math.max(1, Math.min(wake - now(), 2_147_483_647))).unref();
    publish(next);
  }
  function checkOpen() { if (closed) throw new Error('The active workspace changed.'); }
  function mutate<T>(work: () => Promise<T>): Promise<T> {
    const next = queue.catch(() => {}).then(async () => { await ready; checkOpen(); return work(); });
    queue = next;
    return next;
  }
  async function save(entries: FileState['links'], newDecisions: typeof decisions, newTail = queueTail) {
    await file.save(root, { format: 1, links: entries, decisions: [...newDecisions.values()], queueTail: [...newTail.values()] });
    savedItems = entries;
    decisions = newDecisions;
    queueTail = newTail;
  }
  function observedItem(id: string) {
    for (const source of sources.values()) {
      const item = source.get(id);
      if (item) return item;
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

  function refresh() { void ready.then(changed, () => {}); }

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
          next.set(fact.item.id, { ...fact.item, addedAt: before?.version === fact.item.version ? before.addedAt : now() });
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
        const { title, taskId, deadlineAt } = parsed.data;
        const url = readDraftUrl(parsed.data.url);
        if (taskId) await verifyTask(taskId);
        checkOpen();
        assertLinkAvailable(url);
        // A manually entered case keeps its identity when its link changes.
        const id = inboxKey('manual', randomUUID());
        const entry = { id, version: id, url, title, taskId, addedAt: now(), ...(deadlineAt === undefined ? {} : { deadlineAt }) };
        await save([...savedItems, entry], decisions);
        manualItems.set(id, savedItem(entry));
        changed();
      });
    },
    edit(input: unknown) {
      return mutate(async () => {
        const parsed = editSchema.safeParse(input);
        if (!parsed.success) throw invalidFields(parsed.error);
        const { id, version, title, deadlineAt } = parsed.data;
        const previous = savedItems.find(entry => entry.id === id && entry.version === version);
        if (!previous) throw new Error('Only manually added cases can be edited.');
        const url = readDraftUrl(parsed.data.url);
        assertLinkAvailable(url, id);
        if (previous.title === title && previous.url === url && previous.deadlineAt === deadlineAt) return;
        const entry = { ...previous, title, url, deadlineAt };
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
        const current = disposition(item);
        if (current.kind !== expected.kind || (current.kind === 'snoozed' && expected.kind === 'snoozed' && current.until !== expected.until)) {
          throw new Error('This case already changed in another view.');
        }
        if (next.kind === 'snoozed' && !isInboxSnoozeTime(next.until, now())) throw new Error(inboxSnoozeError);
        const updated = new Map(decisions);
        if (next.kind === 'active') updated.delete(id);
        else updated.set(id, { id, version, disposition: next });
        await save(savedItems, updated);
        changed();
      });
    },
    moveToEnd(input: unknown) {
      return mutate(async () => {
        const parsed = refSchema.safeParse(input);
        if (!parsed.success) throw new Error('Invalid Inbox case.');
        const ref = parsed.data;
        if (disposition(itemFor(ref)).kind !== 'active') throw new Error('Only cases that need attention can move to the end of the queue.');
        const updated = new Map(queueTail);
        updated.delete(ref.id);
        updated.set(ref.id, ref);
        await save(savedItems, decisions, updated);
        changed();
      });
    },
    async destination(input: unknown): Promise<InboxDestination> {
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
