import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isTerminalKey } from '../shared/desktop-api';
import { isScreenTitle, screenTabKey } from '../shared/screen-tabs';
import type { OpenTab, OpenTabsState } from '../shared/screen-tabs';

const maxBytes = 512 * 1024;
const filename = 'open-tabs.json';

function validateTabs(value: unknown): OpenTab[] {
  if (!Array.isArray(value) || value.length > 2000) throw new Error('Invalid open tabs.');
  const result = new Map<string, OpenTab>();
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') throw new Error('Invalid open tab.');
    const { kind, id, title } = entry;
    let tab: OpenTab;
    if (kind === 'task' && typeof id === 'string' && /^[a-z0-9][a-z0-9._-]{0,254}$/.test(id) && !id.includes('..')) tab = { kind, id };
    else if (kind === 'general' && isTerminalKey(id) && isScreenTitle(title)) tab = { kind, id, title };
    else throw new Error('Invalid open tab.');
    const key = screenTabKey(tab);
    if (!result.has(key)) result.set(key, tab);
  }
  return [...result.values()];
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
    async load(root: string): Promise<OpenTabsState> {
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
          const legacy = saved?.version === 1;
          if (!legacy && saved?.version !== 2) throw new Error('Unsupported open-tabs version.');
          const openTabs = validateTabs(legacy && Array.isArray(saved.taskIds)
            ? saved.taskIds.map((id: unknown) => ({ kind: 'task', id })) : legacy ? undefined : saved.tabs);
          const selected = legacy && typeof saved.selectedTaskId === 'string' ? screenTabKey({ kind: 'task', id: saved.selectedTaskId }) : saved.selectedTab;
          return { openTabs, selectedTab: openTabs.some((tab) => screenTabKey(tab) === selected) ? selected : null };
        } finally { await file.close(); }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { openTabs: [], selectedTab: null };
        throw error;
      }
    },
    async save(root: string, value: unknown, selectedTab: unknown): Promise<void> {
      const tabs = validateTabs(value);
      const selected = tabs.find((tab) => screenTabKey(tab) === selectedTab);
      if (selectedTab !== null && !selected) throw new Error('The selected tab must be open.');
      // Keep task-only workspaces readable by older builds.
      const content = JSON.stringify(tabs.some(({ kind }) => kind !== 'task')
        ? { version: 2, tabs, selectedTab }
        : { version: 1, taskIds: tabs.map(({ id }) => id), selectedTaskId: selected?.id ?? null }) + '\n';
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
