import { createHash } from 'node:crypto';
import { mkdir, open, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { browserUrl, type BrowserVisit } from '../shared/browser';

const maxEntries = 200;
const maxAge = 30 * 24 * 60 * 60 * 1000;
const maxBytes = 128 * 1024;

export function readBrowserHistoryRoot(activeRoot: string | undefined, requestedRoot: unknown): string {
  if (!activeRoot || requestedRoot !== activeRoot) throw new Error('Invalid Browser history workspace.');
  return activeRoot;
}

function originOf(value: unknown) {
  const origin = browserUrl(value)?.origin;
  return origin && origin.length <= 320 ? origin : undefined;
}

function retained(input: unknown, now: number): BrowserVisit[] {
  if (!Array.isArray(input)) return [];
  const entries = input.filter((item): item is BrowserVisit => item !== null && typeof item === 'object'
    && typeof item.origin === 'string' && originOf(item.origin) === item.origin
    && Number.isSafeInteger(item.visitedAt) && item.visitedAt > now - maxAge && item.visitedAt <= now);
  entries.sort((a, b) => b.visitedAt - a.visitedAt);
  const seen = new Set<string>();
  return entries.filter(({ origin }) => !seen.has(origin) && seen.add(origin)).slice(0, maxEntries)
    .map(({ origin, visitedAt }) => ({ origin, visitedAt }));
}

// One writer per Electron profile. Every operation for a root (including clear)
// is ordered, so an already queued write can't resurrect cleared history.
export function createBrowserHistoryStore(directory: string, clock = Date.now) {
  const pending = new Map<string, Promise<unknown>>();
  function queue<T>(root: string, operation: (file: string) => Promise<T>): Promise<T> {
    const file = join(directory, `${createHash('sha256').update(root).digest('hex')}.json`);
    const run = () => operation(file);
    const result = (pending.get(root) ?? Promise.resolve()).then(run, run);
    pending.set(root, result);
    const done = () => { if (pending.get(root) === result) pending.delete(root); };
    void result.then(done, done);
    return result;
  }

  async function read(file: string) {
    // A process interrupted before rename may leave a private staging file.
    await rm(`${file}.next`, { force: true });
    try {
      const handle = await open(file, 'r');
      try { return (await handle.stat()).size <= maxBytes ? await handle.readFile('utf8') : ''; }
      finally { await handle.close(); }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  async function save(file: string, entries: BrowserVisit[]) {
    if (!entries.length) { await rm(file, { force: true }); return; }
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const temporary = `${file}.next`;
    try {
      await writeFile(temporary, JSON.stringify(entries), { flag: 'wx', mode: 0o600, flush: true });
      await rename(temporary, file);
    } finally { await rm(temporary, { force: true }); }
  }

  function parse(raw: string | undefined): unknown {
    if (raw === undefined) return [];
    try { return JSON.parse(raw); } catch { return []; }
  }

  return {
    list(root: string) {
      return queue(root, async file => {
        const raw = await read(file);
        const entries = retained(parse(raw), clock());
        if (raw !== undefined && raw !== JSON.stringify(entries)) await save(file, entries);
        return entries;
      });
    },
    record(root: string, url: string) {
      const origin = originOf(url);
      if (!origin) return Promise.resolve(false);
      const visitedAt = clock();
      return queue(root, async file => {
        const entries = retained(parse(await read(file)), visitedAt);
        await save(file, [{ origin, visitedAt }, ...entries.filter(entry => entry.origin !== origin)].slice(0, maxEntries));
        return true;
      });
    },
    clear(root: string) {
      return queue(root, async file => {
        await rm(`${file}.next`, { force: true });
        await rm(file, { force: true });
      });
    },
    get busy() { return pending.size > 0; },
    async flush() { await Promise.allSettled(pending.values()); },
  };
}
