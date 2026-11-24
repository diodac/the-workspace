import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseJiraCredentials, publicJiraSettings } from '../shared/jira-config';
import type { JiraCredentials } from '../shared/jira-config';

type Protection = {
  available(): Promise<boolean>;
  encrypt(value: string): Promise<Buffer>;
  decrypt(value: Buffer): Promise<string>;
};

const maxBytes = 32_768;

async function readPrivateFile(path: string): Promise<Buffer | undefined> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!file) return;
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > maxBytes || (info.mode & 0o077)) throw new Error('Invalid private file.');
    const bytes = Buffer.alloc(maxBytes + 1);
    const { bytesRead } = await file.read(bytes);
    if (bytesRead > maxBytes) throw new Error('Invalid private file.');
    return bytes.subarray(0, bytesRead);
  } finally { await file.close(); }
}

export function createJiraCredentialStore(profile: string, protection: Protection) {
  const path = join(profile, 'jira-credentials.enc');
  let writes: Promise<unknown> = Promise.resolve();

  function write<T>(action: () => Promise<T>): Promise<T> {
    const pending = writes.then(action);
    writes = pending.catch(() => {});
    return pending;
  }

  async function requireProtection() {
    if (!await protection.available().catch(() => false)) throw new Error('macOS Keychain protection is unavailable.');
  }

  async function readCredentials(): Promise<JiraCredentials | undefined> {
    await writes;
    const encrypted = await readPrivateFile(path).catch(() => { throw new Error('Could not open saved Jira credentials.'); });
    if (!encrypted) return;
    await requireProtection();
    try { return parseJiraCredentials(JSON.parse(await protection.decrypt(encrypted))); }
    catch { throw new Error('Could not unlock Jira credentials. Check Keychain access or save a new token.'); }
  }

  return {
    readCredentials,
    async readSettings() {
      const credentials = await readCredentials();
      return credentials ? publicJiraSettings(credentials) : null;
    },
    save: (input: unknown) => write(async () => {
      const credentials = parseJiraCredentials(input);
      await requireProtection();
      const encrypted = await protection.encrypt(JSON.stringify(credentials)).catch(() => {
        throw new Error('Could not protect the Jira token with macOS Keychain.');
      });
      if (!encrypted.length || encrypted.length > maxBytes) throw new Error('Invalid encrypted Jira credentials.');
      const temporary = `${path}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, encrypted, { flag: 'wx', mode: 0o600 });
        await rename(temporary, path);
      } catch { throw new Error('Could not save Jira credentials.'); }
      finally { await rm(temporary, { force: true }).catch(() => {}); }
      return publicJiraSettings(credentials);
    }),
    remove: () => write(() => rm(path, { force: true })),
  };
}
