import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { TerminalProgram } from '../../shared/desktop-api';
import { findExecutable } from './executable';
import { allocatePiChannel, discardPiChannel, piChannelLabel, piSocket } from './pi-channel';

import { piNotifyLabel } from './notify-endpoint';

export type PiExtensions = { questions?: string; preview?: string; delegation?: string; browser?: string; notify?: { extension: string; locator: string } };
export const piBrowserLabel = 'workspace-pi-browser';
type LaunchPlan = {
  argv: string[];
  env: Record<string, string>;
  labels: Record<string, string>;
  piChannel?: string;
  discard(): Promise<void>;
};

export function piChannelFromLabels(labels: Record<string, unknown>): string | undefined {
  return piSocket(labels[piChannelLabel]);
}

export function findPiExecutable(): Promise<string> {
  return findExecutable('pi', process.env.WORKSPACE_PI_BIN, [join(homedir(), '.pi/agent/bin')]);
}

export async function prepareLaunch(program: TerminalProgram, taskKey: string | undefined, profileKey: string, extensions: PiExtensions): Promise<LaunchPlan> {
  if (program === 'shell') return { argv: [process.env.SHELL || '/bin/sh'], env: {}, labels: {}, discard: async () => {} };
  const executable = await findPiExecutable();
  const browser = taskKey && extensions.browser;
  const notify = extensions.notify;
  const notifyToken = notify && randomUUID();
  const argv = [executable, ...[extensions.questions, extensions.preview, extensions.delegation, browser, notify?.extension].flatMap((extension) => extension ? ['-e', extension] : [])];
  const directory = extensions.preview || extensions.delegation || browser ? await allocatePiChannel().catch(() => undefined) : undefined;
  const piChannel = piSocket(directory);
  return {
    argv,
    env: {
      PI_IMAGE_PROTOCOL: 'kitty',
      ...(notify && notifyToken && { WORKSPACE_NOTIFY_ENDPOINT: notify.locator, WORKSPACE_NOTIFY_EXTENSION: notify.extension, WORKSPACE_NOTIFY_TOKEN: notifyToken }),
      ...(piChannel && { WORKSPACE_PI_PREVIEW_SOCKET: piChannel, PI_HYPERLINKS: '1' }),
      ...(extensions.delegation && {
        ...(taskKey && { WORKSPACE_DELEGATION_TASK: taskKey }),
        WORKSPACE_DELEGATION_PROFILE: profileKey, WORKSPACE_DELEGATION_PI: executable,
      }),
    },
    labels: { ...(directory && { [piChannelLabel]: directory, ...(browser && { [piBrowserLabel]: '1' }) }), ...(notifyToken && { [piNotifyLabel]: notifyToken }) },
    piChannel,
    async discard() { if (directory) await discardPiChannel(directory); },
  };
}
