import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { isPiSessionKey, isTerminalKey } from '../../shared/desktop-api';
import { isPiLinkId } from '../../shared/workspace-links';

export type PiSleepPoint = { sessionId: string; sessionFile: string; leafId: string; cwd: string; title: string };
export type SleepingPi = PiSleepPoint & { key: string; terminalKey: string; coreId: string; address: string }
  & ({ taskId: string; workspaceTabId?: never } | { taskId?: never; workspaceTabId: string });

export function readPiSleepPoint(value: unknown): PiSleepPoint | undefined {
  const point = value as Partial<PiSleepPoint> | undefined;
  if (point && isPiLinkId(point.sessionId) && isPiLinkId(point.leafId)
    && typeof point.sessionFile === 'string' && isAbsolute(point.sessionFile) && point.sessionFile.endsWith('.jsonl') && !point.sessionFile.includes('\0')
    && typeof point.cwd === 'string' && isAbsolute(point.cwd) && !point.cwd.includes('\0')
    && typeof point.title === 'string' && point.title.length <= 120) {
    return { sessionId: point.sessionId, sessionFile: point.sessionFile, leafId: point.leafId, cwd: point.cwd, title: point.title };
  }
}

export function createPiSleepStore(profile: string, root: string) {
  const directory = join(profile, 'sleeping-pi', createHash('sha256').update(root).digest('hex'));
  const pathFor = (key: string) => {
    if (!isPiSessionKey(key)) throw new Error('Invalid Pi sleep record key.');
    return join(directory, `${key}.json`);
  };
  async function get(key: string): Promise<SleepingPi | undefined> {
    const text = await readFile(pathFor(key), 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (text === undefined) return;
    const value = JSON.parse(text) as Partial<SleepingPi>;
    const point = readPiSleepPoint(value);
    const context = typeof value.taskId === 'string' && value.taskId && value.workspaceTabId === undefined ? { taskId: value.taskId }
      : value.taskId === undefined && isTerminalKey(value.workspaceTabId) ? { workspaceTabId: value.workspaceTabId } : undefined;
    if (!point || !context || value.key !== key || !isTerminalKey(value.terminalKey)
      || typeof value.coreId !== 'string' || typeof value.address !== 'string' || !/^t\w+$/.test(value.address)) {
      throw new Error('The saved Pi sleep record could not be verified.');
    }
    return { ...point, ...context, key, terminalKey: value.terminalKey, coreId: value.coreId, address: value.address };
  }
  return {
    get,
    async list() {
      const files = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return [];
        throw error;
      });
      const records = await Promise.all(files.map(async name => {
        const key = name.slice(0, -5);
        return name.endsWith('.json') && isPiSessionKey(key) ? get(key).catch(() => undefined) : undefined;
      }));
      return records.filter(record => record !== undefined);
    },
    async put(record: SleepingPi) {
      const path = pathFor(record.key);
      const temporary = `${path}.${randomUUID()}.tmp`;
      await mkdir(directory, { recursive: true, mode: 0o700 });
      try {
        await writeFile(temporary, JSON.stringify(record), { flag: 'wx', mode: 0o600, flush: true });
        await rename(temporary, path);
      } finally { await rm(temporary, { force: true }).catch(() => {}); }
    },
    remove: (key: string) => rm(pathFor(key), { force: true }),
  };
}

export async function readPiSavedLeaf(sessionFile: string, identity: Pick<PiSleepPoint, 'sessionId' | 'cwd'>): Promise<string> {
  const file = await open(sessionFile, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => undefined);
  if (!file) throw new Error('The saved Pi conversation file is no longer available.');
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw new Error('Not a session file.');
    const head = Buffer.alloc(16 * 1024);
    const { bytesRead } = await file.read(head, 0, head.length, 0);
    const newline = head.subarray(0, bytesRead).indexOf(10);
    const header = newline > 0 ? JSON.parse(head.toString('utf8', 0, newline)) : null;
    if (header?.type !== 'session' || header.id !== identity.sessionId || header.cwd !== identity.cwd) throw new Error('Mismatched session.');
    const length = Math.min(stat.size, 1024 * 1024);
    const tail = Buffer.alloc(length);
    const offset = stat.size - length;
    const result = await file.read(tail, 0, length, offset);
    if (result.bytesRead !== length || tail[length - 1] !== 10) throw new Error('Incomplete session.');
    const start = tail.lastIndexOf(10, length - 2);
    if (start < 0) throw new Error('No complete final entry.');
    const entry = JSON.parse(tail.toString('utf8', start + 1, length - 1));
    const current = await file.stat();
    if (!isPiLinkId(entry?.id) || current.size !== stat.size || current.mtimeMs !== stat.mtimeMs) throw new Error('The last saved entry changed.');
    return entry.id;
  } catch { throw new Error('The last saved position in this Pi conversation could not be verified.'); }
  finally { await file.close(); }
}

// Pi resumes at the last record in the file, not at an unsaved /tree selection.
export async function verifyPiSleepPoint(point: PiSleepPoint): Promise<void> {
  if (await readPiSavedLeaf(point.sessionFile, point) !== point.leafId) throw new Error('Pi is not at the last saved position in this conversation.');
}
