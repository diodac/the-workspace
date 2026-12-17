import { randomUUID } from 'node:crypto';
import { constants, linkSync, lstatSync, realpathSync, unlinkSync, type BigIntStats } from 'node:fs';
import { lstat, open, opendir, realpath, type FileHandle } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { FileDirectory, TextFile } from '../shared/desktop-api';
import { maxDroppedFiles, type FileDropResult } from '../shared/workspace-file-drop';
import type { WorkspaceReader } from './workspace-cli';

const maxBytes = 512 * 1024;
const maxEntries = 3000;

function contained(root: string, target: string) {
  const path = relative(root, target);
  return path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

function workspaceTarget(root: string, path: string) {
  if (path.length > 4096 || path.includes('\0') || isAbsolute(path)) throw new Error('Invalid workspace path.');
  const target = resolve(root, path);
  if (!contained(root, target)) throw new Error('Path is outside the workspace.');
  if (relative(root, target).split(sep).includes('.git')) throw new Error('Git metadata is not available in the file browser.');
  return target;
}

async function requireRealPath(target: string) {
  // The browser lists regular files and directories only, not links.
  if (await realpath(target) !== target) throw new Error('Symbolic links are not available in the file browser.');
  return target;
}

const resolveEntry = (root: string, path: string) => requireRealPath(workspaceTarget(root, path));
const fileVersion = (info: BigIntStats) => `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
const stagingName = /^\.workspace-drop-[a-f0-9-]{36}\.tmp$/;
const sameEntry = (a: BigIntStats, b: BigIntStats | undefined) => a.dev === b?.dev && a.ino === b.ino;
const regularEntry = (path: string) => lstatSync(path, { bigint: true, throwIfNoEntry: false });
const errorCode = (error: unknown) => (error as NodeJS.ErrnoException)?.code;
function reservedDropName(name: string) {
  const normalized = name.toLowerCase();
  return normalized === '.git' || normalized === '.the-workspace' || stagingName.test(normalized)
    || (process.platform === 'win32' && (/[.: ]$/.test(name) || name.includes(':')));
}

async function copyDroppedFiles(root: string, path: string, sources: unknown, checkScope: () => void): Promise<FileDropResult> {
  if (!Array.isArray(sources) || !sources.length || sources.length > maxDroppedFiles || !sources.every(source => typeof source === 'string'
    && isAbsolute(source) && source.length <= 4096 && !source.includes('\0'))) throw new Error('Invalid dropped files.');
  const directory = workspaceTarget(root, path);
  if (relative(root, directory).split(sep).some(reservedDropName)) throw new Error('Cannot copy into Workspace or Git metadata.');
  checkScope();
  const initialDirectory = regularEntry(directory);
  if (!initialDirectory?.isDirectory() || realpathSync(directory) !== directory) throw new Error('The destination must be a regular workspace directory without symbolic links.');
  const sameDirectory = () => sameEntry(initialDirectory, regularEntry(directory)) && realpathSync(directory) === directory;
  function checkDestination() {
    checkScope();
    if (!sameDirectory()) throw new Error('The destination directory changed during the copy.');
  }
  const result: FileDropResult = { copied: [], skipped: [] };
  for (const source of sources) {
    checkDestination();
    const name = basename(source);
    if (!name || name === '.' || name === '..' || reservedDropName(name)) { result.skipped.push({ name, reason: 'reserved' }); continue; }
    const destination = join(directory, name);
    const staging = join(directory, `.workspace-drop-${randomUUID()}.tmp`);
    let input: FileHandle | undefined;
    let output: FileHandle | undefined;
    let staged: BigIntStats | undefined;
    try {
      const info = await lstat(source, { bigint: true });
      if (!info.isFile()) { result.skipped.push({ name, reason: 'not-file' }); continue; }
      if (regularEntry(destination)) { result.skipped.push({ name, reason: 'exists' }); continue; }
      input = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const opened = await input.stat({ bigint: true });
      if (!opened.isFile() || !sameEntry(info, opened)) throw new Error('The source file changed.');
      checkDestination();
      output = await open(staging, 'wx', 0o600);
      staged = await output.stat({ bigint: true });
      checkDestination();
      await pipeline(input.createReadStream(), output.createWriteStream());
      checkDestination();
      if (!sameEntry(staged, regularEntry(staging))) throw new Error('The staged file changed.');
      // Publish the completed copy in one operation. Unlike rename(), a hard link
      // fails if another writer created this name while the data was being copied.
      linkSync(staging, destination);
      result.copied.push(name);
    } catch (error) {
      checkDestination();
      result.skipped.push({ name, reason: errorCode(error) === 'EEXIST' ? 'exists' : 'failed' });
    } finally {
      await Promise.allSettled([input?.close(), output?.close()]);
      if (staged) {
        try {
          if (sameDirectory() && sameEntry(staged, regularEntry(staging))) unlinkSync(staging);
        } catch { /* Never follow or remove a replacement path while cleaning up. */ }
      }
    }
  }
  return result;
}

export async function resolveDefaultAppFile(root: string, path: string) {
  const target = await resolveEntry(root, path);
  const info = await lstat(target);
  if (!info.isFile()) throw new Error('Only regular files can be opened.');
  // openPath can launch programs as well as open documents.
  if ((process.platform !== 'win32' && (info.mode & 0o111)) ||
    /\.(?:app|bat|cmd|com|command|cpl|desktop|exe|hta|lnk|msi|pif|ps1|scr|url|vbs|webloc|wsf)$/i.test(target)) {
    throw new Error('Opening executables or shortcuts from Files is not supported.');
  }
  return target;
}

export function createWorkspaceFiles(workspace: WorkspaceReader) {
  return {
    copyDroppedFiles,
    async resolveRelativeLink(root: string, cwd: string, href: string): Promise<string | undefined> {
      // Do not reinterpret web URLs, absolute paths or fragment-only links as files.
      const encoded = href.split(/[?#]/, 1)[0];
      const nonRelative = /^(?:[a-z][a-z0-9+.-]*:|[~/])/i;
      if (!encoded || nonRelative.test(encoded)) return;
      let local: string;
      try { local = decodeURIComponent(encoded); } catch { return; }
      if (nonRelative.test(local) || /[\\\p{Cc}]/u.test(local)) return;
      if (!contained(root, cwd)) throw new Error('The Pi directory is outside the workspace.');
      const path = relative(root, resolve(cwd, local));
      if (path.split(sep).some(reservedDropName)) throw new Error('Workspace metadata is not available in file links.');
      const target = await resolveEntry(root, path);
      if (!(await lstat(target)).isFile()) throw new Error('This link does not point to a regular file.');
      return path;
    },
    async list(root: string, taskId: string | null, path: string | null): Promise<FileDirectory> {
      if (path === null) {
        path = taskId === null ? '' : relative(root, (await workspace.readTask(root, taskId)).directory);
      }
      const target = await resolveEntry(root, path);
      const directory = await opendir(target);
      const entries: FileDirectory['entries'] = [];
      let truncated = false;
      for await (const entry of directory) {
        if (entry.name === '.git' || stagingName.test(entry.name) || (!entry.isDirectory() && !entry.isFile())) continue;
        if (entries.length === maxEntries) { truncated = true; break; }
        entries.push({ name: entry.name, path: relative(root, resolve(target, entry.name)), kind: entry.isDirectory() ? 'directory' : 'file' });
      }
      entries.sort((a, b) => Number(b.kind === 'directory') - Number(a.kind === 'directory') || a.name.localeCompare(b.name));
      return { path: relative(root, target), entries, truncated };
    },
    async draftFile(root: string, path: string) {
      const target = workspaceTarget(root, path);
      if (/[\p{Cc}\p{Cf}]/u.test(target) || relative(root, target).split(sep).some(reservedDropName)) throw new Error('This workspace file cannot be attached.');
      const info = await lstat(await requireRealPath(target), { bigint: true });
      if (!info.isFile()) throw new Error('Only regular workspace files can be attached.');
      return { path: target, version: fileVersion(info) };
    },
    async version(root: string, path: string): Promise<string | null> {
      const target = workspaceTarget(root, path);
      const [state, archive] = relative(root, target).split(sep);
      if (state === '.the-workspace' && archive === 'archive') return null;
      const file = await lstat(await requireRealPath(target), { bigint: true });
      if (!file.isFile()) throw new Error('Not a regular file.');
      return fileVersion(file);
    },
    async read(root: string, path: string): Promise<TextFile> {
      const target = await resolveEntry(root, path);
      const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const info = await file.stat();
        if (!info.isFile()) throw new Error('Not a regular file.');
        if (info.size > maxBytes) throw new Error('Preview is limited to 512 KiB.');
        const bytes = Buffer.allocUnsafe(maxBytes + 1);
        let length = 0;
        while (length < bytes.length) {
          const { bytesRead } = await file.read(bytes, length, bytes.length - length, length);
          if (!bytesRead) break;
          length += bytesRead;
        }
        if (length > maxBytes) throw new Error('Preview is limited to 512 KiB.');
        const content = bytes.subarray(0, length);
        if (content.includes(0)) throw new Error('This file is not UTF-8 text.');
        try { return { path: relative(root, target), text: new TextDecoder('utf-8', { fatal: true }).decode(content) }; }
        catch { throw new Error('This file is not UTF-8 text.'); }
      } finally {
        await file.close();
      }
    },
  };
}
