import { homedir } from 'node:os';
import { join } from 'node:path';
import type { TerminalProgram } from '../../shared/desktop-api';
import { findExecutable } from './executable';
import { hasPiFeature, preparePiIntegration, type PiIntegrationPlan, type PiLaunchProfile } from './pi-launch';

type LaunchPlan = Omit<PiIntegrationPlan, 'args'> & { argv: string[] };

export function findPiExecutable(): Promise<string> {
  return findExecutable('pi', process.env.WORKSPACE_PI_BIN, [join(homedir(), '.pi/agent/bin')]);
}

export async function prepareLaunch(program: TerminalProgram, taskKey: string | undefined, profileKey: string,
  extensions: PiLaunchProfile | undefined, settingsFile: string, notifyEndpoint?: string, inbox?: { directory: string; taskId?: string; tabId?: string }): Promise<LaunchPlan> {
  if (program === 'shell') return { argv: [process.env.SHELL || '/bin/sh'], env: {}, labels: {}, discard: async () => {} };
  const executable = await findPiExecutable();
  const { args, env, ...integration } = await preparePiIntegration(extensions, { role: 'lead', task: Boolean(taskKey), notifyEndpoint, settingsFile });
  return {
    ...integration,
    argv: [executable, ...args],
    env: { ...env, ...(inbox && integration.piChannel && {
      WORKSPACE_INBOX_RESPONSES: inbox.directory, ...(inbox.taskId && { WORKSPACE_INBOX_TASK: inbox.taskId }),
      ...(inbox.tabId && { WORKSPACE_INBOX_TAB: inbox.tabId }),
    }), ...(hasPiFeature(extensions, 'delegation') && {
      ...(taskKey && { WORKSPACE_DELEGATION_TASK: taskKey, WORKSPACE_DELEGATION_SETTINGS: settingsFile }),
      WORKSPACE_DELEGATION_PROFILE: profileKey, WORKSPACE_DELEGATION_PI: executable,
    }) },
  };
}
