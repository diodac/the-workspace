import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rmdir } from 'node:fs/promises';
import { basename, join } from 'node:path';

// This module ships beside the Pi extensions and runs in Electron and Pi.
export const piProfileFile = 'workspace-pi-launch.json';
const features = ['preview', 'delegation', 'browser', 'notify'] as const;
type PiFeature = typeof features[number];
export type PiExtensionSpec = { file: string; feature?: PiFeature; taskOnly?: boolean; leadOnly?: boolean };
export type PiLaunchProfile = { directory: string; extensions: readonly PiExtensionSpec[] };
export type PiIntegrationPlan = {
  args: string[];
  env: Record<string, string>;
  labels: Record<string, string>;
  piChannel?: string;
  discard(): Promise<void>;
};

// Keep the labels and socket naming compatible with live sessions.
export const piChannelLabel = 'workspace-pi-preview';
export const piBrowserLabel = 'workspace-pi-browser';
export const piNotifyLabel = 'workspace-app-notify-token';

export const formatPiSessionReference = (address: string, coreId: string) => `Pi session: Herdr terminal ${address} (core ID: ${coreId})`;

export function parsePiSessionReference(input: unknown) {
  const match = typeof input === 'string' && input.length <= 128
    ? /^Pi session: Herdr terminal (t[a-z0-9]{1,31}) \(core ID: ([a-f0-9]{32})\)$/.exec(input.trim()) : undefined;
  if (!match) throw new Error('Provide the full reference from Copy Pi session reference.');
  return { address: match[1], coreId: match[2] };
}

export function piChannelFromLabels(labels: Record<string, unknown>): string | undefined {
  const directory = labels[piChannelLabel];
  if (typeof directory === 'string' && /^workspace-pi-[a-zA-Z0-9]{6}$/.test(directory)) return join('/tmp', directory, 'pi.sock');
}

export function hasPiFeature(profile: PiLaunchProfile | undefined, feature: PiFeature): boolean {
  return profile?.extensions.some(extension => extension.feature === feature) ?? false;
}

export async function readPiLaunchProfile(directory: string): Promise<PiLaunchProfile> {
  try {
    const entries: unknown = JSON.parse(await readFile(join(directory, piProfileFile), 'utf8'));
    if (!Array.isArray(entries)) throw new Error('Expected a list of extensions.');
    const files = new Set<string>();
    const extensions = entries.map((value: unknown): PiExtensionSpec => {
      if (!value || typeof value !== 'object') throw new Error('Invalid extension.');
      const { file, feature, taskOnly, leadOnly } = value as Partial<PiExtensionSpec>;
      if (typeof file !== 'string' || !/^[a-z0-9][a-z0-9-]*\.ts$/.test(file) || files.has(file)
        || (feature !== undefined && !features.includes(feature))
        || (taskOnly !== undefined && typeof taskOnly !== 'boolean') || (leadOnly !== undefined && typeof leadOnly !== 'boolean')) {
        throw new Error('Invalid extension.');
      }
      files.add(file);
      return { file, feature, taskOnly, leadOnly };
    });
    return { directory, extensions };
  } catch (cause) {
    throw new Error('The Workspace Pi launch profile is unavailable or invalid. Restart The Workspace before starting another Pi.', { cause });
  }
}

export async function preparePiIntegration(profile: PiLaunchProfile | undefined, { role, task, notifyEndpoint, settingsFile }: {
  role: 'lead' | 'subagent'; task: boolean; notifyEndpoint?: string; settingsFile?: string;
}): Promise<PiIntegrationPlan> {
  const selected = profile?.extensions.filter(({ taskOnly, leadOnly }) => (!taskOnly || task) && (!leadOnly || role === 'lead')) ?? [];
  const needsChannel = selected.some(({ feature }) => feature === 'preview' || feature === 'browser' || (feature === 'delegation' && role === 'lead'));
  const directory = needsChannel && process.platform !== 'win32' ? await mkdtemp('/tmp/workspace-pi-') : undefined;
  const piChannel = directory && join(directory, 'pi.sock');
  const notifyToken = notifyEndpoint && process.platform !== 'win32' && selected.some(({ feature }) => feature === 'notify') ? randomUUID() : undefined;
  const args = profile ? selected.flatMap(({ file, feature }) => {
    if ((feature === 'preview' || feature === 'browser') && !piChannel) return [];
    if (feature === 'notify' && !notifyToken) return [];
    return ['-e', join(profile.directory, file)];
  }) : [];
  return {
    args, piChannel,
    env: {
      PI_IMAGE_PROTOCOL: 'kitty',
      ...(piChannel && { WORKSPACE_PI_PREVIEW_SOCKET: piChannel, PI_HYPERLINKS: '1' }),
      ...(piChannel && settingsFile && { WORKSPACE_SETTINGS_FILE: settingsFile }),
      ...(notifyEndpoint && notifyToken && { WORKSPACE_NOTIFY_ENDPOINT: notifyEndpoint, WORKSPACE_NOTIFY_TOKEN: notifyToken }),
    },
    labels: {
      ...(directory && { [piChannelLabel]: basename(directory), ...(selected.some(({ feature }) => feature === 'browser') && { [piBrowserLabel]: '1' }) }),
      ...(notifyToken && { [piNotifyLabel]: notifyToken }),
    },
    async discard() { if (directory) await rmdir(directory).catch(() => {}); },
  };
}
