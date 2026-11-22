import { homedir } from 'node:os';
import { join } from 'node:path';
import type { TerminalProgram } from '../../shared/desktop-api';
import { findExecutable } from './executable';

export async function prepareLaunch(program: TerminalProgram, ...extensions: (string | undefined)[]): Promise<string[]> {
  if (program === 'shell') return [process.env.SHELL || '/bin/sh'];
  const executable = await findExecutable('pi', process.env.WORKSPACE_PI_BIN, [join(homedir(), '.pi/agent/bin')]);
  return [executable, ...extensions.flatMap((extension) => extension ? ['-e', extension] : [])];
}
