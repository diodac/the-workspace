import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

export async function findExecutable(name: string, override: string | undefined, extraPaths: string[] = []): Promise<string> {
  const folders = [...(process.env.PATH ?? '').split(delimiter).filter(Boolean), join(homedir(), '.local/bin'), ...extraPaths];
  for (const candidate of override ? [override] : folders.map((folder) => join(folder, name))) {
    try { await access(candidate, constants.X_OK); return candidate; }
    catch { /* Try the next executable. */ }
  }
  throw new Error(`${name} is unavailable. Install it before opening a terminal.`);
}
