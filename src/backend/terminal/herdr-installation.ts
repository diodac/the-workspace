import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { findExecutable } from './executable';

const run = promisify(execFile);
export type HerdrInstallation = 'ready' | 'missing' | 'unusable';

export function resolveHerdrExecutable(override = process.env.WORKSPACE_HC_BIN) {
  // Electron launched from Finder may not have the login shell's PATH.
  const homebrew = process.platform === 'darwin' ? ['/opt/homebrew/bin', '/usr/local/bin'] : [];
  return findExecutable('hc', override, homebrew);
}

export async function checkHerdrInstallation(override?: string): Promise<HerdrInstallation> {
  const executable = await resolveHerdrExecutable(override).catch(() => undefined);
  if (!executable) return 'missing';
  try {
    // Check that the CLI runs without starting or connecting to the user's core.
    const { stdout } = await run(executable, ['--version'], { encoding: 'utf8', timeout: 3000, killSignal: 'SIGKILL', maxBuffer: 4096 });
    return /^hc \d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(stdout.trim()) ? 'ready' : 'unusable';
  } catch {
    return 'unusable';
  }
}
