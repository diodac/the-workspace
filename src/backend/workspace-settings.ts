import { unwatchFile, watchFile } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tagSettingsFromWorkspace } from '../shared/tag-colors';
import { defaultMarkdownTextWidthCh, defaultPiScrollSensitivity, defaultWorkspaceSettings, type WorkspaceSettings } from '../shared/workspace-settings';
import { parseAgentDelegationPresets } from './terminal/agent-delegation-presets';
import { parseIgnoredMcpApps } from './terminal/pi-mcp-settings';

export const workspaceSettingsPath = (root: string) => join(root, '.the-workspace', 'settings.json');

export function watchWorkspaceSettings(root: string, changed: () => void): () => void {
  const file = workspaceSettingsPath(root);
  watchFile(file, { persistent: false, interval: 1000 }, changed);
  return () => unwatchFile(file, changed);
}

function readNumber(app: Record<string, unknown>, key: string, fallback: number, min: number, max: number, errors: string[]): number | undefined {
  const value = app[key];
  if (value === undefined) return fallback;
  if (typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max) return value;
  errors.push(`app.${key} must be a number between ${min} and ${max}.`);
}

export async function readWorkspaceSettings(root: string): Promise<WorkspaceSettings> {
  let settings;
  try {
    settings = JSON.parse(await readFile(workspaceSettingsPath(root), 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return defaultWorkspaceSettings;
    throw error;
  }
  if (settings?.version !== 1) throw new Error('Unsupported workspace settings version.');

  const result: WorkspaceSettings = { tagRules: defaultWorkspaceSettings.tagRules };
  if (Object.hasOwn(settings, 'tagSettings') || Object.hasOwn(settings, 'tagColors')) {
    try { result.tagRules = tagSettingsFromWorkspace(settings); }
    catch (error) {
      result.tagRules = [];
      result.tagError = error instanceof Error ? error.message : String(error);
    }
  }

  const errors: string[] = [];
  try { parseIgnoredMcpApps(settings.mcp); }
  catch (error) { errors.push(error instanceof Error ? error.message : String(error)); }
  const app: unknown = settings.app === undefined ? {} : settings.app;
  if (app === null || typeof app !== 'object' || Array.isArray(app)) {
    return { ...result, appErrors: [...errors, 'The app settings must be an object.'] };
  }
  result.piScrollSensitivity = readNumber(app as Record<string, unknown>, 'piScrollSensitivity', defaultPiScrollSensitivity, 0.25, 20, errors);
  result.markdownTextWidthCh = readNumber(app as Record<string, unknown>, 'markdownTextWidthCh', defaultMarkdownTextWidthCh, 20, 300, errors);
  try { parseAgentDelegationPresets((app as Record<string, unknown>).agentDelegationPresets); }
  catch (error) { errors.push(error instanceof Error ? error.message : String(error)); }
  if (errors.length) result.appErrors = errors;
  return result;
}
