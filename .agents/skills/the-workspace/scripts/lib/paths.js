import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { die } from './errors.js';

const TASK_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TOOL_ROOT = path.resolve(__dirname, '..');
export const WORKSPACE_ROOT = path.resolve(TOOL_ROOT, '../../../..');

function validateTaskName(name, label) {
  if (!name || typeof name !== 'string') {
    die(`Task ${label} is required.`);
  }
  if (name.includes('/') || name.includes('\\') || name.includes('..')) {
    die(`Invalid ${label} "${name}": must not contain path separators or "..".`);
  }
  if (!TASK_NAME_PATTERN.test(name)) {
    die(`Invalid ${label} "${name}": must match [a-z0-9][a-z0-9._-]*.`);
  }
}

export function validateTask(task) {
  validateTaskName(task, 'task');
}

export function validateBranch(branch) {
  validateTaskName(branch, 'branch');
}

export function normalizeRepoPath(repoPath) {
  return repoPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

export function repoBasename(repoPath) {
  const normalized = normalizeRepoPath(repoPath);
  const parts = normalized.split('/');
  return parts[parts.length - 1];
}

export function resolveReposDir() {
  // Isolated tests can supply their own canonical repositories.
  return process.env.THE_WORKSPACE_REPOS_DIR ?? process.env.WORK_SPACE_REPOS_DIR ?? path.join(WORKSPACE_ROOT, 'repos');
}

export function resolveWorkDir() {
  // WORK_SPACE_WORK_DIR keeps tests from creating and deleting task folders in the real work/.
  return process.env.THE_WORKSPACE_TASKS_DIR ?? process.env.WORK_SPACE_WORK_DIR ?? path.join(WORKSPACE_ROOT, 'tasks');
}

export const CHILD_TASKS_DIR = 'tasks';

function taskId(name) {
  return TASK_NAME_PATTERN.test(name) && !name.includes('..');
}

/** Discover only explicit child containers; never descend into a Git checkout or symlink. */
export function discoverActiveTasks(tasksDir = resolveWorkDir()) {
  const entries = [];
  const pending = [{ directory: tasksDir, ancestors: [] }];
  while (pending.length) {
    const { directory, ancestors } = pending.pop();
    let candidates;
    try { candidates = fs.readdirSync(directory, { withFileTypes: true }); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    for (const entry of candidates) {
      if (!entry.isDirectory() || !taskId(entry.name)) continue;
      const taskDir = path.join(directory, entry.name);
      entries.push({ id: entry.name, directory: taskDir, ancestors });
      const container = path.join(taskDir, CHILD_TASKS_DIR);
      if (fs.lstatSync(container, { throwIfNoEntry: false })?.isDirectory() && !fs.lstatSync(path.join(container, '.git'), { throwIfNoEntry: false })) {
        pending.push({ directory: container, ancestors: [...ancestors, taskDir] });
      }
    }
  }
  return entries;
}

export function findActiveTask(task, tasksDir = resolveWorkDir(), entries = discoverActiveTasks(tasksDir)) {
  validateTask(task);
  const matches = entries.filter(({ id }) => id === task);
  if (matches.length > 1) throw new Error(`Duplicate task ID "${task}": ${matches.map(({ directory }) => directory).join(', ')}`);
  if (matches.length && fs.lstatSync(path.join(tasksDir, task), { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error(`Task ID "${task}" also exists as a symlink at the root.`);
  }
  return matches[0] ?? null;
}

export function resolveTaskDir(task, tasksDir = resolveWorkDir()) {
  validateTask(task);
  return findActiveTask(task, tasksDir)?.directory ?? path.join(tasksDir, task);
}

/** Only creation and restore may write into this reserved container. */
export function childTasksContainer(parentDir) {
  const directory = path.join(parentDir, CHILD_TASKS_DIR);
  const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (stat && (!stat.isDirectory() || fs.lstatSync(path.join(directory, '.git'), { throwIfNoEntry: false }))) {
    throw new Error(`Child tasks path must be a real directory, not a worktree: ${directory}`);
  }
  return directory;
}

export function hasTaskChildren(directory) {
  const container = path.join(directory, CHILD_TASKS_DIR);
  const stat = fs.lstatSync(container, { throwIfNoEntry: false });
  // An existing worktree named tasks is not a child container. Treat an
  // unexpected entry in a real container as a blocker, not disposable content.
  if (!stat?.isDirectory() || fs.lstatSync(path.join(container, '.git'), { throwIfNoEntry: false })) return false;
  return fs.readdirSync(container).length > 0;
}

export function resolveTaskRepoDir(task, repoPath) {
  return path.join(resolveTaskDir(task), repoBasename(repoPath));
}

export function resolveSourceRepo(repoPath) {
  const normalized = normalizeRepoPath(repoPath);
  const absolute = path.join(resolveReposDir(), normalized);
  if (!fs.existsSync(absolute)) {
    die(`Repository not found: repos/${normalized}`);
  }
  if (!fs.statSync(absolute).isDirectory()) {
    die(`Repository path is not a directory: repos/${normalized}`);
  }
  return absolute;
}


export const resolveTasksDir = resolveWorkDir;

const SKILL_SCRIPTS = TOOL_ROOT;

export function resolveRootLaunchJson() {
  return path.join(WORKSPACE_ROOT, '.vscode', 'launch.json');
}

export function resolveTaskLaunchJson(task) {
  return path.join(resolveTaskDir(task), '.vscode', 'launch.json');
}

export const DEFAULT_PROCESS_COMPOSE_SOURCE = path.join(WORKSPACE_ROOT, 'environments/process-compose.yaml');

export function resolveComposeDefaults({ compose = {} } = loadConfig()) {
  return {
    source: path.resolve(WORKSPACE_ROOT, compose.source ?? DEFAULT_PROCESS_COMPOSE_SOURCE),
    port: compose.port,
  };
}

export function resolveProcessComposeSource(source, defaults = resolveComposeDefaults()) {
  return path.resolve(source ?? process.env.WORK_SPACE_PROCESS_COMPOSE ?? defaults.source);
}

export function resolveTaskProcessCompose(task) {
  return path.join(resolveTaskDir(task), 'process-compose.yaml');
}

export function resolveCodeWorkspaceFile() {
  // WORK_SPACE_CODE_WORKSPACE keeps tests off the file the running VS Code window owns.
  return (
    process.env.WORK_SPACE_CODE_WORKSPACE ??
    path.join(WORKSPACE_ROOT, 'the-workspace.code-workspace')
  );
}

export function taskWorkspaceFolderEntry(task) {
  if (findActiveTask(task)?.ancestors.length) die('Editor registration does not support nested tasks yet.');
  return { path: `./tasks/${task}` };
}

export function loadConfig() {
  const configPath = path.join(SKILL_SCRIPTS, 'task.config.json');
  const raw = fs.readFileSync(configPath, 'utf8');
  const config = JSON.parse(raw);
  validateIntegrations(config);
  return config;
}

export function validateIntegrations({ compose = {}, launch = {} }) {
  for (const [key, value] of Object.entries({ compose, launch })) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${key} must be an object.`);
  }
  const nonempty = value => typeof value === 'string' && value.trim().length > 0;
  if (compose.source !== undefined && !nonempty(compose.source)) throw new Error('compose.source must be a non-empty path.');
  if (compose.port !== undefined && (!Number.isInteger(compose.port) || compose.port < 1 || compose.port > 65535)) {
    throw new Error('compose.port must be an integer from 1 to 65535.');
  }
  if (launch.compounds !== undefined && (!Array.isArray(launch.compounds) || !launch.compounds.every(nonempty))) {
    throw new Error('launch.compounds must be an array of names.');
  }
  if (launch.stopAll !== undefined && typeof launch.stopAll !== 'boolean') throw new Error('launch.stopAll must be a boolean.');
}

export function resolveRepoPaths(repoArgs) {
  const seen = new Set();
  const resolved = [];

  for (const arg of repoArgs) {
    const normalized = normalizeRepoPath(arg);
    if (seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    resolved.push(normalized);
  }

  if (resolved.length === 0) {
    die('At least one --repo is required.');
  }

  return resolved;
}

const PRUNE_DIR_NAMES = new Set(['node_modules', '.terraform', 'vendor']);

export function assertTaskDirExists(task) {
  const taskDir = resolveTaskDir(task);
  if (!fs.existsSync(taskDir)) {
    die(`Task directory does not exist: ${taskDir}`);
  }
  return taskDir;
}

export function listTaskWorktreeDirs(task) {
  const taskDir = assertTaskDirExists(task);
  return fs
    .readdirSync(taskDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== '.vscode')
    .map((entry) => path.join(taskDir, entry.name))
    // Only real git worktrees have a `.git` entry at their root; non-repo folders
    // (attachments, scratch dirs, ...) sit alongside them under tasks/<task>/.
    .filter((dir) => fs.existsSync(path.join(dir, '.git')));
}

export function findRepoPathByBasename(basename) {
  const reposDir = resolveReposDir();
  const matches = [];

  function walk(currentDir, relativeParts) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || PRUNE_DIR_NAMES.has(entry.name)) {
        continue;
      }

      const nextRelative = [...relativeParts, entry.name];
      const candidate = path.join(reposDir, ...nextRelative);
      if (entry.name === basename && fs.existsSync(path.join(candidate, '.git'))) {
        matches.push(normalizeRepoPath(nextRelative.join('/')));
      }
      walk(candidate, nextRelative);
    }
  }

  walk(reposDir, []);
  return matches;
}

export function resolveExistingTaskRepoPaths(task) {
  const worktreeDirs = listTaskWorktreeDirs(task);
  const repoPaths = [];

  for (const worktreeDir of worktreeDirs) {
    const basename = path.basename(worktreeDir);
    const matches = findRepoPathByBasename(basename);
    if (matches.length === 0) {
      die(`Could not map worktree "${basename}" to a repository under repos/.`);
    }
    if (matches.length > 1) {
      die(
        `Ambiguous worktree "${basename}" matches multiple repos: ${matches.join(', ')}`,
      );
    }
    repoPaths.push(matches[0]);
  }

  return repoPaths;
}

export function assertRepoNotInTask(task, repoPath) {
  const target = path.join(resolveTaskDir(task), repoBasename(repoPath));
  if (fs.existsSync(target)) die(`Repository already in task "${task}": ${target}`);
}
