import { execFile } from 'node:child_process';
import { lstat, readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { promisify } from 'node:util';
import type { RepositoryEntry, RepositoryStatus } from '../shared/runtime-status';

import { checkForkReleases } from './fork-releases';

const execute = promisify(execFile);
const ignored = new Set(['node_modules', 'dist', 'build', 'coverage', 'vendor']);
const interrupted = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer', 'BISECT_LOG'];
const gitEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', LC_ALL: 'C' };
for (const key of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE']) delete gitEnv[key as keyof typeof gitEnv];

async function* discover(dir: string, signal: AbortSignal): AsyncGenerator<string> {
  signal.throwIfAborted();
  const entries = await readdir(dir, { withFileTypes: true });
  const metadata = entries.find((entry) => entry.name === '.git');
  if (metadata) {
    // Linked worktrees and submodules use a .git pointer file and are not reference clones.
    if (metadata.isDirectory()) yield dir;
    return;
  }
  for (const entry of entries) {
    if (entry.isDirectory() && !entry.name.startsWith('.') && !ignored.has(entry.name)) yield* discover(join(dir, entry.name), signal);
  }
}

export function createRepositorySync(root: string, onChanged: (status: RepositoryStatus) => void, interval = 3_600_000) {
  const controller = new AbortController();
  const signal = controller.signal;
  const repos = join(root, 'repos');
  let entries: RepositoryEntry[] = [];
  let forks: RepositoryEntry[] = [];
  let running = false;
  let timer: NodeJS.Timeout | undefined;
  let nextCheck: number | null = null;
  const snapshot = (): RepositoryStatus => ({ root, running, entries: [...forks, ...entries].map((entry) => ({ ...entry })), nextCheck });
  const changed = () => { if (!signal.aborted) onChanged(snapshot()); };
  const git = async (cwd: string, ...args: string[]) => {
    const { stdout } = await execute('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'maintenance.auto=false', '-c', 'gc.auto=0', ...args], {
      cwd, signal, timeout: 120_000, maxBuffer: 1024 * 1024, env: gitEnv,
    });
    return stdout.trim();
  };

  async function refresh() {
    if (running || signal.aborted) return;
    clearTimeout(timer);
    running = true;
    nextCheck = null;
    changed();
    const releases = checkForkReleases(root, signal).then((results) => {
      forks = results;
      changed();
    }).catch(() => {
      if (!signal.aborted) forks = [{ name: 'Fork monitoring', state: 'error', lastFetched: null }];
    });
    try {
      const paths: string[] = [];
      const dir = await lstat(repos).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (dir?.isDirectory()) for await (const path of discover(repos, signal)) paths.push(path);
      const previous = new Map(entries.map((entry) => [entry.name, entry.lastFetched]));
      entries = paths.sort().map((path) => {
        const name = relative(repos, path) || '.';
        return { name, state: 'pending', lastFetched: previous.get(name) ?? null };
      });
      changed();
      for (const [index, path] of paths.entries()) {
        if (signal.aborted) return;
        const entry = entries[index];
        function set(state: RepositoryEntry['state'], detail?: string) {
          entry.state = state; entry.detail = detail; changed();
        }
        try {
          set('checking');
          const editable = await git(path, 'config', '--local', '--bool', '--get', 'workspace.editable').catch((error: NodeJS.ErrnoException) => {
            if (Number(error.code) === 1) return 'false'; // Git exits 1 for an unset key.
            throw error;
          });
          if (editable === 'true') { set('local', 'Editable checkout; automatic sync is disabled.'); continue; }
          if (!(await git(path, 'remote')).split(/\s+/).includes('origin')) { set('local'); continue; }
          set('fetching');
          await git(path, 'fetch', '--no-recurse-submodules', 'origin');
          entry.lastFetched = Date.now();
          const origin = await git(path, 'ls-remote', '--symref', 'origin', 'HEAD');
          const defaultBranch = origin.match(/^ref: refs\/heads\/(\S+)\s+HEAD$/m)?.[1];
          const expected = origin.match(/^([a-f0-9]+)\s+HEAD$/m)?.[1];
          if (!defaultBranch || !expected) { set('blocked', 'Origin default branch is unknown.'); continue; }
          const remoteRef = `refs/remotes/origin/${defaultBranch}`;
          const branch = await git(path, 'symbolic-ref', '--quiet', 'HEAD').catch(() => '');
          const upstream = await git(path, 'rev-parse', '--symbolic-full-name', '@{upstream}').catch(() => '');
          if (branch !== `refs/heads/${defaultBranch}` || upstream !== remoteRef) { set('blocked', 'Not tracking the origin default branch.'); continue; }
          const target = await git(path, 'rev-parse', '--verify', `${remoteRef}^{commit}`).catch(() => '');
          if (target !== expected) { set('blocked', 'Origin changed during synchronization.'); continue; }
          const head = await git(path, 'rev-parse', 'HEAD');
          const metadata = await readdir(join(path, '.git'));
          const status = await git(path, 'status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none');
          if (status || interrupted.some((name) => metadata.includes(name))) { set('blocked', 'Checkout has local changes or a Git operation in progress.'); continue; }
          if (head !== target) {
            const ancestor = await git(path, 'merge-base', '--is-ancestor', head, target).then(() => true, () => false);
            if (!ancestor) { set('blocked', 'Local branch is ahead of or diverged from origin.'); continue; }
            set('updating');
            await git(path, 'merge', '--ff-only', '--no-edit', '--no-overwrite-ignore', target);
          }
          set('updated');
        } catch {
          set('error', 'Git could not complete this update. Check the repository and origin credentials.');
        }
      }
    } catch {
      if (!signal.aborted) entries = [{ name: 'repos/', state: 'error', lastFetched: null, detail: 'Could not scan reference repositories.' }];
    } finally {
      await releases;
      running = false;
      if (!signal.aborted) {
        nextCheck = Date.now() + interval;
        timer = setTimeout(() => void refresh(), interval);
        timer.unref();
        changed();
      }
    }
  }

  return { snapshot, refresh, close() { controller.abort(); clearTimeout(timer); } };
}
