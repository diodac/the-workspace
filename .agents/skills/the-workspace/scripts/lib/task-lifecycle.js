import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { findActiveTask, hasTaskChildren, resolveWorkDir, resolveReposDir, validateTask } from './paths.js';
import { assertWorktreeRemovable, getMainRepoFromWorktree, getWorktreeCurrentBranch } from './git.js';
import { listWorktreeRepoDirs } from './worktrees.js';

export const ARCHIVE_MANIFEST = '.task-archive.json';
export const inside = (root, target) => target.startsWith(`${root}${path.sep}`);
export function archiveDirectory(tasksDir) { return path.join(path.dirname(tasksDir), '.the-workspace/archive/tasks'); }
export function lifecyclePaths({ tasksDir = resolveWorkDir(), workspaceRoot = path.dirname(tasksDir), reposDir = resolveReposDir() } = {}) {
  return { tasksDir: fs.realpathSync(tasksDir), workspaceRoot: fs.realpathSync(workspaceRoot), reposDir: path.resolve(reposDir), archiveDir: archiveDirectory(fs.realpathSync(tasksDir)) };
}
export function taskLocation(task, options = {}) {
  validateTask(task);
  const paths = lifecyclePaths(options);
  const entry = findActiveTask(task, paths.tasksDir);
  const active = entry?.directory ?? path.join(paths.tasksDir, task);
  const archive = path.join(paths.archiveDir, task);
  const exists = (file) => Boolean(fs.lstatSync(file, { throwIfNoEntry: false }));
  if (exists(active) && exists(archive)) throw new Error(`Task exists in both active tasks and archive: ${task}`);
  const archived = !exists(active);
  const directory = archived ? archive : active;
  if (!exists(directory)) throw new Error(`Task directory does not exist: ${task}`);
  if (!fs.lstatSync(directory).isDirectory() || fs.realpathSync(directory) !== directory) throw new Error('Task directory must be a real directory inside this workspace.');
  const ancestors = entry?.ancestors ?? [];
  return { ...paths, directory, archived, active, archive, ancestors, parent: ancestors.length ? path.basename(ancestors.at(-1)) : null };
}
export function archiveGit(directory, args) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  for (const key of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[key];
  try { return execFileSync('git', args, { cwd: directory, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000, maxBuffer: 1024 * 1024 }).trim(); }
  catch (error) { throw new Error(error.stderr?.toString().trim() || error.message); }
}
export function readArchiveManifest(directory, task) {
  const file = path.join(directory, ARCHIVE_MANIFEST);
  if (!fs.lstatSync(file).isFile()) throw new Error('Archive manifest must be a regular file.');
  const value = JSON.parse(fs.readFileSync(file, 'utf8'));
  const names = new Set();
  if (value.parent !== undefined) {
    validateTask(value.parent);
    if (value.parent === task) throw new Error('Invalid parent in archive manifest.');
  }
  if (value.version !== 1 || value.task !== task || typeof value.archivedAt !== 'string' || !Number.isFinite(Date.parse(value.archivedAt)) || !Array.isArray(value.repositories)) throw new Error('Invalid task archive manifest.');
  for (const repo of value.repositories) {
    if (typeof repo.directory !== 'string' || !/^(?:[a-zA-Z0-9][a-zA-Z0-9._-]*|worktrees\/[a-zA-Z0-9][a-zA-Z0-9._-]*\/[a-zA-Z0-9][a-zA-Z0-9._-]*)$/.test(repo.directory) || repo.directory.includes('..') || names.has(repo.directory) ||
        typeof repo.repository !== 'string' || path.isAbsolute(repo.repository) || repo.repository.split('/').some((part) => !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(part) || part.includes('..')) ||
        !/^[a-f0-9]{40,64}$/.test(repo.commit) || (repo.branch !== null && typeof repo.branch !== 'string') || repo.ref !== `refs/the-workspace/archive/${task}/${repo.directory}`) throw new Error('Invalid repository snapshot in task archive.');
    names.add(repo.directory);
  }
  return value;
}

/** Inventory materials without following symlinks or scanning repository build output. */
function materials(directory, excluded, relative = '') {
  return fs.readdirSync(path.join(directory, relative)).sort().flatMap((name) => {
    const file = path.join(relative, name);
    if (excluded.has(file)) return [];
    const stat = fs.lstatSync(path.join(directory, file));
    return stat.isDirectory() ? [[file, 'directory'], ...materials(directory, excluded, file)]
      : [[file, stat.isSymbolicLink() ? fs.readlinkSync(path.join(directory, file)) : `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`]];
  });
}

/** Read-only plan used by both CLI and application before permanent deletion. */
export function inspectTaskRemoval({ task, ...options }) {
  const location = taskLocation(task, options);
  if (hasTaskChildren(location.directory)) {
    const blockers = ['Task has active children. Archive or remove them separately first.'];
    return { task, directory: location.directory, archived: location.archived, worktrees: [], materials: [], blockers, fingerprint: null };
  }
  const blockers = [];
  const worktrees = [];
  for (const tree of listWorktreeRepoDirs(location.directory)) {
    try {
      const mainRepo = assertWorktreeRemovable(tree);
      worktrees.push({ directory: path.relative(location.directory, tree), mainRepo, branch: getWorktreeCurrentBranch(tree), commit: archiveGit(tree, ['rev-parse', 'HEAD']), path: tree });
    } catch (error) { blockers.push(error.message); }
  }
  const inventory = materials(location.directory, new Set(listWorktreeRepoDirs(location.directory).map((tree) => path.relative(location.directory, tree))));
  const fingerprint = createHash('sha256').update(JSON.stringify({ directory: location.directory, worktrees, inventory, blockers })).digest('hex');
  return { task, directory: location.directory, archived: location.archived, worktrees, materials: inventory.map(([file]) => file), blockers, fingerprint };
}

export function archiveSnapshots(task, options) {
  const location = taskLocation(task, options);
  if (location.archived) throw new Error('Task is already archived.');
  const reposRoot = fs.realpathSync(location.reposDir);
  const snapshots = listWorktreeRepoDirs(location.directory).map((tree) => {
    assertWorktreeRemovable(tree);
    const source = fs.realpathSync(getMainRepoFromWorktree(tree));
    if (!inside(reposRoot, source)) throw new Error(`Worktree source is outside repos/: ${source}`);
    const directory = path.relative(location.directory, tree).split(path.sep).join('/');
    return { directory, repository: path.relative(reposRoot, source).split(path.sep).join('/'), commit: archiveGit(tree, ['rev-parse', 'HEAD']), branch: getWorktreeCurrentBranch(tree), ref: `refs/the-workspace/archive/${task}/${directory}` };
  });
  return { location, snapshots };
}
