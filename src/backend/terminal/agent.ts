import { homedir } from 'node:os';
import { join } from 'node:path';
import type { TerminalProgram } from '../../shared/desktop-api';
import { findExecutable } from './executable';
import { allocatePiChannel, discardPiChannel, piChannelLabel, piSocket } from './pi-channel';

export type PiExtensions = { questions?: string; preview?: string; delegation?: string };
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

export async function prepareLaunch(program: TerminalProgram, task: { key: string; tasksDir: string } | undefined, profileKey: string, extensions: PiExtensions): Promise<LaunchPlan> {
  if (program === 'shell') return { argv: [process.env.SHELL || '/bin/sh'], env: {}, labels: {}, discard: async () => {} };
  const executable = await findExecutable('pi', process.env.WORKSPACE_PI_BIN, [join(homedir(), '.pi/agent/bin')]);
  const argv = [executable, ...[extensions.questions, extensions.preview, extensions.delegation].flatMap((extension) => extension ? ['-e', extension] : [])];
  const directory = extensions.preview || extensions.delegation ? await allocatePiChannel().catch(() => undefined) : undefined;
  const piChannel = piSocket(directory);
  return {
    argv,
    env: {
      PI_IMAGE_PROTOCOL: 'kitty',
      ...(piChannel && { WORKSPACE_PI_PREVIEW_SOCKET: piChannel, PI_HYPERLINKS: '1' }),
      ...(extensions.delegation && {
        ...(task && { WORKSPACE_DELEGATION_TASK: task.key, WORKSPACE_DELEGATION_TASKS_DIR: task.tasksDir }),
        WORKSPACE_DELEGATION_PROFILE: profileKey, WORKSPACE_DELEGATION_PI: executable,
      }),
    },
    labels: directory ? { [piChannelLabel]: directory } : {},
    piChannel,
    async discard() { if (directory) await discardPiChannel(directory); },
  };
}
