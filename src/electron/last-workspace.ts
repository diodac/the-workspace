import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';

export function createLastWorkspaceStore(file: string) {
  return {
    async read(): Promise<string | null> {
      let content: string;
      try { content = await readFile(file, 'utf8'); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
      const root: unknown = JSON.parse(content);
      if (typeof root !== 'string' || !isAbsolute(root) || root.includes('\0')) {
        throw new Error('Invalid saved workspace path.');
      }
      return root;
    },
    async save(root: string): Promise<void> {
      await mkdir(dirname(file), { recursive: true });
      const temporary = `${file}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, JSON.stringify(root) + '\n', { flag: 'wx', mode: 0o600 });
        await rename(temporary, file);
      } finally {
        await rm(temporary, { force: true });
      }
    },
  };
}
