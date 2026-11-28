import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

export async function findExecutable(name: string, override: string | undefined, extraPaths: string[] = []): Promise<string> {
  const folders = [...(process.env.PATH ?? '').split(delimiter).filter(Boolean), join(homedir(), '.local/bin'), ...extraPaths];
  for (const candidate of override ? [override] : folders.map((folder) => join(folder, name))) {
    try {
      if (!(await stat(candidate)).isFile()) continue;
      await access(candidate, constants.X_OK);
      return resolve(candidate);
    }
    catch { /* Try the next executable. */ }
  }
  throw new Error(`${name} is unavailable. Install it before opening a terminal.`);
}
