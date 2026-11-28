import { execFile } from 'node:child_process';
import { lstat, readdir, realpath } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import type { ChangedFile, ChangedRepo, PatchRequest } from '../shared/git-changes';
import type { WorkspaceReader } from './workspace-cli';
import { createWorkspaceFiles } from './workspace-files';

const run = promisify(execFile);
async function git(cwd: string, ...args: string[]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const { stdout } = await run('git', ['--git-dir=.git', '--work-tree=.', '--no-pager', '--no-optional-locks', '--literal-pathspecs', '-c', 'core.fsmonitor=false', ...args], {
    cwd, env: { ...env, GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' }, timeout: 8000, maxBuffer: 1024 * 1024,
  });
  return stdout;
}
async function directories(dir: string) {
  return (await readdir(dir, { withFileTypes: true })).filter(e => e.isDirectory()).map(e => e.name).sort();
}
async function checkoutIds(task: string) {
  const top = await directories(task);
  const candidates = top.filter(id => id !== 'worktrees');
  if (top.includes('worktrees')) for (const space of await directories(join(task, 'worktrees'))) {
    for (const repo of await directories(join(task, 'worktrees', space))) candidates.push(join('worktrees', space, repo));
  }
  const ids: string[] = [];
  for (const id of candidates) {
    const marker = await lstat(join(task, id, '.git')).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
    if ((marker?.isFile() || marker?.isDirectory()) && await realpath(join(task, id)) === join(task, id)) ids.push(id);
  }
  return ids;
}
async function changes(cwd: string): Promise<ChangedFile[]> {
  // Renames are represented as delete/add so each selectable path has an independent patch.
  const output = await git(cwd, 'status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all', '--ignore-submodules=dirty');
  return output.split('\0').filter(Boolean).map(row => ({ path: row.slice(3), index: row[0], working: row[1] }));
}
export function createGitChanges(workspace: WorkspaceReader) {
  const files = createWorkspaceFiles(workspace);
  async function scope(root: string, id: string) {
    const { tasks } = await workspace.listTasks(root);
    const activeTasks = tasks.filter(task => !task.archived && !task.error);
    const directory = activeTasks.find(task => task.id === id)?.directory;
    if (!directory || !relative(root, directory).startsWith('tasks' + sep) || await realpath(directory) !== directory) throw new Error('Invalid Git task directory.');

    // Only physical descendants belong here, not tasks linked by briefing metadata.
    const descendants = activeTasks.flatMap(({ directory: dir }) =>
      dir && relative(directory, dir).startsWith('tasks' + sep) ? [dir] : []).sort();
    const checkouts = new Map<string, string>();
    for (const dir of [directory, ...descendants]) {
      if (dir !== directory && await realpath(dir).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; }) !== dir) continue;
      for (const repo of await checkoutIds(dir)) {
        const cwd = join(dir, repo);
        checkouts.set(relative(directory, cwd), cwd);
      }
    }
    return checkouts;
  }
  return {
    async list(root: string, id: string): Promise<ChangedRepo[]> {
      const checkouts = await scope(root, id);
      const result: ChangedRepo[] = [];
      for (const [repo, cwd] of checkouts) {
        try { result.push({ id: repo, files: await changes(cwd) }); }
        catch { result.push({ id: repo, files: [], error: 'Could not read Git status (8 s / 1 MiB limit).' }); }
      }
      return result;
    },
    async patch(root: string, id: string, request: PatchRequest) {
      const cwd = (await scope(root, id)).get(request.repo);
      if (!cwd) throw new Error('Unknown task checkout.');
      const entry = (await changes(cwd)).find(item => item.path === request.path);
      if (!entry || entry[request.side] === ' ') throw new Error('Change no longer present. Refresh the list.');
      if (entry.working === '?') {
        const { text } = await files.read(root, relative(root, join(cwd, entry.path)));
        if (!text) return '';
        const lines = text.replace(/\n$/, '').split('\n');
        const name = (prefix: string) => JSON.stringify(`${prefix}/${entry.path}`);
        return [`diff --git ${name('a')} ${name('b')}`, '--- /dev/null', `+++ ${name('b')}`,
          `@@ -0,0 +1,${lines.length} @@`, ...lines.map(line => `+${line}`), ...(text.endsWith('\n') ? [] : ['\\ No newline at end of file']), ''].join('\n');
      }
      return git(cwd, 'diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--submodule=short', ...(request.side === 'index' ? ['--cached'] : []), '--', entry.path);
    },
  };
}
