import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tagSettingsFromWorkspace } from '../shared/tag-colors';

export const tagSettingsPath = (root: string) => join(root, '.the-workspace', 'settings.json');

export async function readTagSettings(root: string) {
  try {
    const settings = JSON.parse(await readFile(tagSettingsPath(root), 'utf8'));
    if (settings?.version !== 1) throw new Error('Unsupported workspace settings version.');
    return tagSettingsFromWorkspace(settings);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}
