import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { canonical, canvasFileNameError, canvasPathError, isCanvasFileName, isCanvasPath, validate, type CanvasDiagram } from '../shared/canvas.mts';

type CreatedFolder = { path: string; dev: number; ino: number };
function scopedPath(directory: string, name: unknown, create?: CreatedFolder[]) {
  if (!isCanvasPath(name)) throw new Error(canvasPathError);
  const segments = name.split('/');
  let parent = directory;
  for (const segment of segments.slice(0, -1)) {
    const child = join(parent, segment);
    const entry = readdirSync(parent, { withFileTypes: true }).find(({ name }) => name === segment);
    if (!entry) {
      if (lstatSync(child, { throwIfNoEntry: false })) throw new Error('Canvas folders must match their on-disk spelling.');
      if (!create) break; // Read paths may name a file in a directory that was removed.
      mkdirSync(child);
      const { dev, ino } = lstatSync(child);
      create.push({ path: child, dev, ino });
    } else if (!entry.isDirectory()) {
      throw new Error('Canvas folders must be regular directories without symbolic links.');
    }
    if (realpathSync(child) !== child) throw new Error('Canvas folders must be regular directories without symbolic links.');
    parent = child;
  }
  return join(directory, ...segments);
}

export const canvasPath = (directory: string, name: unknown) => scopedPath(directory, name);

export function createCanvasFile(directory: string, name: unknown, diagram: CanvasDiagram): FileSnapshot {
  const folders: CreatedFolder[] = [];
  try { return save(scopedPath(directory, name, folders), null, diagram); }
  catch (error) {
    for (const { path, dev, ino } of folders.reverse()) {
      try {
        const info = lstatSync(path);
        if (info.isDirectory() && info.dev === dev && info.ino === ino && realpathSync(path) === path) rmdirSync(path);
      } catch { /* Leave any folders that another writer has populated or moved. */ }
    }
    throw error;
  }
}

function checkPath(file: string) {
  if (!isCanvasFileName(basename(file))) throw new Error(canvasFileNameError);
  const directory = dirname(file);
  if (!isAbsolute(file) || join(directory, basename(file)) !== file || realpathSync(directory) !== directory) {
    throw new Error('A canvas must be in a regular directory, without symbolic links.');
  }
}

const limit = 512 * 1024;
const changed = 'The canvas changed on disk. Your edits have not been saved.';
const hasCode = (error: unknown, code: string) => (error as NodeJS.ErrnoException)?.code === code;

function snapshot(bytes: Buffer, diagram: CanvasDiagram, mode?: number) {
  return { bytes, diagram, mode, etag: `"${createHash('sha256').update(bytes).digest('hex')}"` };
}

type FileSnapshot = ReturnType<typeof snapshot>;

export function loadCanvas(file: string): FileSnapshot | null {
  try { checkPath(file); }
  catch (error) { if (hasCode(error, 'ENOENT')) return null; throw error; }
  let fd: number;
  try { fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) {
    if (hasCode(error, 'ENOENT')) return null;
    if (hasCode(error, 'ELOOP')) throw new Error('The canvas cannot be a symbolic link.');
    throw error;
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile()) throw new Error('The canvas must be a regular file.');
    // On case-insensitive filesystems, the opened entry may spell a different name.
    if (!readdirSync(dirname(file)).includes(basename(file))) throw new Error('The canvas filename must match its on-disk spelling.');
    if (info.size > limit) throw new Error('The canvas is limited to 512 KiB.');
    const buffer = Buffer.allocUnsafe(limit + 1);
    let size = 0;
    while (size < buffer.length) {
      const count = readSync(fd, buffer, size, buffer.length - size, size);
      if (!count) break;
      size += count;
    }
    if (size > limit) throw new Error('The canvas is limited to 512 KiB.');
    const bytes = buffer.subarray(0, size);
    const json: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes), (_key, value: unknown) => {
      if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('The canvas contains an out-of-range JSON number.');
      return value;
    });
    return snapshot(bytes, validate(json), info.mode & 0o777);
  } finally { closeSync(fd); }
}

export function load(file: string) {
  const current = loadCanvas(file);
  if (!current) throw new Error('The canvas file does not exist.');
  return current;
}

export function save(file: string, previous: FileSnapshot | null, diagram: CanvasDiagram): FileSnapshot {
  checkPath(file);
  const lock = `${file}.lock`;
  let fd: number;
  try { fd = openSync(lock, 'wx', 0o600); }
  catch (error) {
    if (hasCode(error, 'EEXIST')) throw new Error('Another canvas write is in progress. Try again.');
    throw error;
  }
  try {
    const current = loadCanvas(file);
    if (current?.etag !== previous?.etag) throw new Error(changed);
    const next = canonical(diagram);
    if (current && next === canonical(current.diagram)) return current;
    const bytes = Buffer.from(next);
    if (bytes.length > limit) throw new Error('The canvas is limited to 512 KiB.');
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, bytes, { flag: 'wx', mode: current?.mode });
      // App and CLI share the lock. Recheck before replacement for non-cooperating editors too.
      if (current) {
        if (loadCanvas(file)?.etag !== current.etag) throw new Error(changed);
        renameSync(temporary, file);
      } else {
        try { linkSync(temporary, file); }
        catch (error) { if (hasCode(error, 'EEXIST')) throw new Error(changed); throw error; }
      }
    } finally {
      try { unlinkSync(temporary); } catch (error) { if (!hasCode(error, 'ENOENT')) throw error; }
    }
    return snapshot(bytes, diagram);
  } finally {
    closeSync(fd);
    unlinkSync(lock);
  }
}
