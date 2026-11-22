import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const maxBytes = 512 * 1024;
const filename = 'open-tabs.json';

function validateIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 2000 || !value.every((id) => typeof id === 'string' && /^[a-z0-9][a-z0-9._-]{0,254}$/.test(id) && !id.includes('..'))) {
    throw new Error('Invalid open task tabs.');
  }
  return [...new Set(value as string[])];
}

async function stateDirectory(root: string, create: boolean) {
  let directory = root;
  for (const part of ['.the-workspace', 'app']) {
    directory = join(directory, part);
    if (create) await mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
    });
    if (!(await lstat(directory)).isDirectory()) throw new Error('Expected a workspace app-state directory, not a symbolic link.');
  }
  return directory;
}

export function createOpenTabsStore() {
  let queue = Promise.resolve();
  return {
    async load(root: string): Promise<string[]> {
      await queue;
      try {
        const directory = await stateDirectory(root, false);
        const file = await open(join(directory, filename), constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
        try {
          const stat = await file.stat();
          if (!stat.isFile() || stat.size > maxBytes) throw new Error('Invalid open-tabs file.');
          const buffer = Buffer.alloc(stat.size + 1);
          let length = 0;
          while (length < buffer.length) {
            const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
            if (!bytesRead) break;
            length += bytesRead;
          }
          if (length > stat.size) throw new Error('Open-tabs file changed while reading.');
          const saved = JSON.parse(buffer.toString('utf8', 0, length));
          if (saved?.version !== 1) throw new Error('Unsupported open-tabs version.');
          return validateIds(saved.taskIds);
        } finally { await file.close(); }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
      }
    },
    async save(root: string, value: unknown): Promise<void> {
      const taskIds = validateIds(value);
      const content = JSON.stringify({ version: 1, taskIds }) + '\n';
      if (Buffer.byteLength(content) > maxBytes) throw new Error('Open-tabs file is too large.');
      const next = queue.then(async () => {
        const directory = await stateDirectory(root, true);
        const file = join(directory, filename);
        const temporary = join(directory, `.open-tabs-${randomUUID()}.tmp`);
        await writeFile(temporary, content, { mode: 0o600, flag: 'wx' });
        try { await rename(temporary, file); }
        finally { await rm(temporary, { force: true }); }
      });
      queue = next.catch(() => {});
      return next;
    },
    flush: () => queue,
  };
}
