import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execute = promisify(execFile);

async function git(directory, args) {
  const env = { ...process.env };
  for (const key of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[key];
  const result = await execute('git', args, { cwd: directory, env, encoding: 'utf8', timeout: 5000, maxBuffer: 64 * 1024 });
  return result.stdout.trim();
}

async function readRepository(directory, name) {
  try {
    await fs.lstat(path.join(directory, '.git'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  const result = { name, path: directory, branch: null, head: null, detached: false, error: null };
  try {
    try {
      result.branch = await git(directory, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
    } catch (error) {
      if (error.code !== 1) throw error;
      result.head = await git(directory, ['rev-parse', '--short', 'HEAD']);
      result.detached = true;
    }
  } catch (error) {
    result.error = error.stderr?.trim() || error.message;
  }
  return result;
}

/** Snapshot immediate repositories without changing Git state or consulting a briefing branch. */
export async function readRepositoryStates(workspaceDirectory) {
  const entries = await fs.readdir(workspaceDirectory, { withFileTypes: true });
  const states = await Promise.all(entries.filter((entry) => entry.isDirectory()).map((entry) =>
    readRepository(path.join(workspaceDirectory, entry.name), entry.name)));
  return states.filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
}
