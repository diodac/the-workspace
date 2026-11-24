import { constants } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { FileDirectory, TextFile } from '../shared/desktop-api';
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

export function createWorkspaceFiles(workspace: WorkspaceReader) {
  return {
    async list(root: string, taskId: string | null, path: string | null): Promise<FileDirectory> {
      if (path === null) {
        path = taskId === null ? '' : relative(root, (await workspace.readTask(root, taskId)).directory);
      }
      const target = await resolveEntry(root, path);
      const directory = await opendir(target);
      const entries: FileDirectory['entries'] = [];
      let truncated = false;
      for await (const entry of directory) {
        if (entry.name === '.git' || (!entry.isDirectory() && !entry.isFile())) continue;
        if (entries.length === maxEntries) { truncated = true; break; }
        entries.push({ name: entry.name, path: relative(root, resolve(target, entry.name)), kind: entry.isDirectory() ? 'directory' : 'file' });
      }
      entries.sort((a, b) => Number(b.kind === 'directory') - Number(a.kind === 'directory') || a.name.localeCompare(b.name));
      return { path: relative(root, target), entries, truncated };
    },
    async version(root: string, path: string): Promise<string | null> {
      const target = workspaceTarget(root, path);
      const [state, archive] = relative(root, target).split(sep);
      if (state === '.the-workspace' && archive === 'archive') return null;
      const file = await lstat(await requireRealPath(target), { bigint: true });
      if (!file.isFile()) throw new Error('Not a regular file.');
      return `${file.dev}:${file.ino}:${file.size}:${file.mtimeNs}:${file.ctimeNs}`;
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
