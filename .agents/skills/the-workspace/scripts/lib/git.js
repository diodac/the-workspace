import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { die } from './errors.js';

const GIT_REMOTE = 'origin';

function git(cwd, args, { allowFailure = false } = {}) {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (error) {
    if (allowFailure) {
      return null;
    }
    const stderr = error.stderr?.toString?.().trim() ?? error.message;
    die(`git ${args.join(' ')} failed in ${cwd}: ${stderr}`);
  }
}

export function isGitRepo(repoPath) {
  const result = git(repoPath, ['rev-parse', '--git-dir'], { allowFailure: true });
  return Boolean(result);
}

export function assertGitRepo(repoPath) {
  if (!isGitRepo(repoPath)) {
    die(`Not a git repository: ${repoPath}`);
  }
}

export function fetchOrigin(repoPath) {
  assertGitRepo(repoPath);
  git(repoPath, ['fetch', '--prune', GIT_REMOTE, `+refs/heads/*:refs/remotes/${GIT_REMOTE}/*`]);
}

/** Local-only repositories require an explicit local base or branch to resume. */
export function prepareWorktreeSource(repoPath, fromBranch, { useExistingBranch = false } = {}) {
  const remotes = git(repoPath, ['remote']).split('\n');
  if (!remotes.includes(GIT_REMOTE)) {
    const explicitLocal = typeof fromBranch === 'string'
      && (fromBranch.startsWith('refs/') || /^[0-9a-f]{7,64}$/i.test(fromBranch));
    if (useExistingBranch || explicitLocal) return;
    die(`Repository has no origin: ${repoPath}. Use --from refs/heads/<branch> for an intentional local base or --use-existing-branch to resume a local branch.`);
  }
  fetchOrigin(repoPath);
}

export function getDefaultBranch(repoPath) {
  const head = git(repoPath, ['ls-remote', '--symref', GIT_REMOTE, 'HEAD']);
  const match = head.match(/^ref: refs\/heads\/(\S+)\s+HEAD$/m);
  if (match) return match[1];

  die(`Could not resolve default branch for ${repoPath}.`);
}

export function branchExists(repoPath, branch) {
  const local = git(repoPath, ['show-ref', '--verify', `refs/heads/${branch}`], {
    allowFailure: true,
  });
  if (local) {
    return 'local';
  }

  const remote = git(
    repoPath,
    ['show-ref', '--verify', `refs/remotes/${GIT_REMOTE}/${branch}`],
    { allowFailure: true },
  );
  if (remote) {
    return 'remote';
  }

  return null;
}

export function assertBranchDoesNotExist(repoPath, branch) {
  const existing = branchExists(repoPath, branch);
  if (existing === 'local') {
    die(`Branch "${branch}" already exists locally in ${repoPath}. Use --use-existing-branch only to resume it explicitly.`);
  }
  if (existing === 'remote') {
    die(`Branch "${branch}" already exists on ${GIT_REMOTE} in ${repoPath}.`);
  }
}

export function resolveWorktreeStartRef(repoPath, fromBranch) {
  if (!fromBranch) {
    const defaultBranch = getDefaultBranch(repoPath);
    return resolveWorktreeStartRef(repoPath, `${GIT_REMOTE}/${defaultBranch}`);
  }

  // Full refs and commit IDs explicitly request a local or historical revision.
  if (fromBranch.startsWith('refs/')) {
    const commit = git(repoPath, ['rev-parse', '--verify', '--end-of-options', `${fromBranch}^{commit}`], { allowFailure: true });
    if (commit) return { ref: commit, label: fromBranch };
    die(`Source ref "${fromBranch}" does not resolve to a commit in ${repoPath}.`);
  }

  const branch = fromBranch.startsWith(`${GIT_REMOTE}/`)
    ? fromBranch.slice(GIT_REMOTE.length + 1)
    : fromBranch;
  const remoteRef = `refs/remotes/${GIT_REMOTE}/${branch}`;
  if (git(repoPath, ['show-ref', '--verify', remoteRef], { allowFailure: true })) {
    return {
      ref: remoteRef,
      label: `${GIT_REMOTE}/${branch}`,
    };
  }
  if (/^[0-9a-f]{7,64}$/i.test(fromBranch)) {
    const commit = git(repoPath, ['rev-parse', '--verify', '--end-of-options', `${fromBranch}^{commit}`], { allowFailure: true });
    if (commit) return { ref: commit, label: fromBranch };
  }

  die(
    `Source branch "${fromBranch}" not found on ${GIT_REMOTE} in ${repoPath}. For an intentional local base, use --from refs/heads/<branch>; for a historical base, use a commit SHA or refs/tags/<tag>.`,
  );
}

export function getWorktreeCurrentBranch(worktreePath) {
  assertGitRepo(worktreePath);
  return git(worktreePath, ['branch', '--show-current']);
}

export function addWorktree(sourceRepo, worktreePath, branch, startRef) {
  assertGitRepo(sourceRepo);
  fs.mkdirSync(path.dirname(worktreePath), { recursive: true });

  git(sourceRepo, [
    'worktree',
    'add',
    '-b',
    branch,
    worktreePath,
    startRef,
  ]);
}

export function addWorktreeOnExistingBranch(sourceRepo, worktreePath, branch) {
  assertGitRepo(sourceRepo);
  fs.mkdirSync(path.dirname(worktreePath), { recursive: true });
  git(sourceRepo, ['worktree', 'add', worktreePath, branch]);
}

export function addWorktreeForTask(sourceRepo, worktreePath, taskBranch, fromBranch, { useExistingBranch = false } = {}) {
  prepareWorktreeSource(sourceRepo, fromBranch, { useExistingBranch });
  const preview = previewWorktreeForTask(sourceRepo, taskBranch, fromBranch, { useExistingBranch });
  if (preview.mode === 'existing') {
    addWorktreeOnExistingBranch(sourceRepo, worktreePath, taskBranch);
    return preview;
  }

  addWorktree(sourceRepo, worktreePath, taskBranch, preview.ref);
  return preview;
}

export function previewWorktreeForTask(sourceRepo, taskBranch, fromBranch, { useExistingBranch = false } = {}) {
  if (useExistingBranch) {
    if (fromBranch) die('--from cannot be combined with --use-existing-branch.');
    if (branchExists(sourceRepo, taskBranch) !== 'local') {
      die(`--use-existing-branch: branch "${taskBranch}" not found locally in ${sourceRepo}.`);
    }
    return { mode: 'existing', startLabel: taskBranch };
  }

  assertBranchDoesNotExist(sourceRepo, taskBranch);
  const { ref, label } = resolveWorktreeStartRef(sourceRepo, fromBranch);
  return { mode: 'new', ref, startLabel: label };
}

export function initSubmodules(worktreePath) {
  if (!isGitRepo(worktreePath)) {
    return;
  }

  const gitmodules = path.join(worktreePath, '.gitmodules');
  if (!fs.existsSync(gitmodules)) {
    return;
  }

  git(worktreePath, ['submodule', 'update', '--init', '--recursive']);
}

export function getMainRepoFromWorktree(worktreePath) {
  const commonGitDir = git(worktreePath, ['rev-parse', '--git-common-dir']);
  const absoluteGitDir = path.isAbsolute(commonGitDir)
    ? commonGitDir
    : path.resolve(worktreePath, commonGitDir);
  const configuredWorktree = git(worktreePath, ['config', '--local', '--path', '--get', 'core.worktree'], { allowFailure: true });
  return configuredWorktree ? path.resolve(absoluteGitDir, configuredWorktree) : path.dirname(absoluteGitDir);
}

function getRegisteredWorktreeRepo(worktreePath) {
  let gitEntry;
  try {
    gitEntry = fs.lstatSync(path.join(worktreePath, '.git'));
  } catch (error) {
    die(`Cannot inspect worktree ${worktreePath}: ${error.message}`);
  }
  if (!gitEntry.isFile()) {
    die(`Not a linked git worktree: ${worktreePath}`);
  }

  const mainRepo = getMainRepoFromWorktree(worktreePath);
  const canonicalPath = git(worktreePath, ['rev-parse', '--show-toplevel']);
  const records = git(mainRepo, ['worktree', 'list', '--porcelain', '-z'])
    .split('\0\0')
    .map((record) => record.split('\0'));
  const record = records.find((fields) => fields[0] === `worktree ${canonicalPath}`);
  if (!record) {
    die(`Worktree is not registered in ${mainRepo}: ${worktreePath}`);
  }
  if (record.some((field) => field === 'locked' || field.startsWith('locked '))) {
    die(`Worktree is locked: ${worktreePath}`);
  }
  if (record.some((field) => field === 'prunable' || field.startsWith('prunable '))) {
    die(`Worktree registration is invalid: ${worktreePath}`);
  }
  return mainRepo;
}

export function assertWorktreeRemovable(worktreePath) {
  const mainRepo = getRegisteredWorktreeRepo(worktreePath);
  const status = git(worktreePath, [
    'status',
    '--porcelain=v1',
    '--untracked-files=all',
    '--ignore-submodules=none',
  ]);
  if (status) {
    die(`Refusing to remove worktree with modified or untracked files: ${worktreePath}\n${status}`);
  }
  return mainRepo;
}

export function removeWorktree(worktreePath, { rollback = false } = {}) {
  const mainRepo = rollback
    ? getRegisteredWorktreeRepo(worktreePath)
    : assertWorktreeRemovable(worktreePath);
  const args = ['worktree', 'remove'];
  // Only create/add rollback may discard artifacts copied by the failed operation.
  if (rollback) {
    args.push('--force');
  }
  args.push(worktreePath);
  git(mainRepo, args);
}

/**
 * Rollback helper: drop a branch this run created, but only while it still points at the
 * ref it was created from. A moved tip means someone already committed to it — keep it.
 */
export function deleteUnusedBranch(mainRepo, branch, startRef) {
  if (branchExists(mainRepo, branch) !== 'local') {
    return false;
  }

  const tip = git(mainRepo, ['rev-parse', branch], { allowFailure: true });
  const base = git(mainRepo, ['rev-parse', startRef], { allowFailure: true });
  if (!tip || !base || tip !== base) {
    console.log(
      `Keep branch "${branch}" in ${mainRepo}: it no longer points at ${startRef}.`,
    );
    return false;
  }

  const deleted = git(mainRepo, ['branch', '-D', branch], { allowFailure: true });
  if (deleted === null) {
    console.log(`Keep branch "${branch}" in ${mainRepo}: delete failed.`);
    return false;
  }

  console.log(`Delete branch "${branch}" in ${mainRepo} (rollback)`);
  return true;
}

export function renameLocalBranch(mainRepo, oldName, newName, { dryRun = false } = {}) {
  assertGitRepo(mainRepo);
  if (branchExists(mainRepo, oldName) !== 'local') {
    die(`Cannot rename "${oldName}": branch not found locally in ${mainRepo}.`);
  }
  if (branchExists(mainRepo, newName)) {
    die(`Cannot rename to "${newName}": branch already exists in ${mainRepo}.`);
  }

  console.log(
    dryRun
      ? `[dry-run] Rename branch ${oldName} → ${newName} in ${mainRepo}`
      : `Rename branch ${oldName} → ${newName} in ${mainRepo}`,
  );

  if (!dryRun) {
    git(mainRepo, ['branch', '-m', oldName, newName]);
  }
}

export function deleteLocalBranch(mainRepo, branch, { dryRun = false } = {}) {
  assertGitRepo(mainRepo);

  if (branchExists(mainRepo, branch) !== 'local') {
    console.log(`Skip branch delete: no local branch "${branch}" in ${mainRepo}`);
    return { deleted: false, reason: 'not-found' };
  }

  const current = git(mainRepo, ['branch', '--show-current']);
  if (current === branch) {
    die(`Cannot delete "${branch}": still checked out in ${mainRepo}`);
  }

  console.log(
    dryRun
      ? `[dry-run] Delete merged branch ${branch} in ${mainRepo}`
      : `Delete merged branch ${branch} in ${mainRepo}`,
  );

  if (dryRun) {
    return { deleted: true, dryRun: true };
  }

  fetchOrigin(mainRepo);
  const deleted = git(mainRepo, ['branch', '-d', branch], { allowFailure: true });
  if (deleted === null) {
    console.log(
      `Keep branch "${branch}" in ${mainRepo}: not fully merged (delete manually with git branch -D if intentional)`,
    );
    return { deleted: false, reason: 'not-merged' };
  }

  return { deleted: true };
}

export function deleteLocalMergedBranch(mainRepo, branch, options = {}) {
  return deleteLocalBranch(mainRepo, branch, options);
}

export function listSubmodulePaths(repoPath) {
  if (!isGitRepo(repoPath)) {
    return [];
  }

  const gitmodules = path.join(repoPath, '.gitmodules');
  if (!fs.existsSync(gitmodules)) {
    return [];
  }

  const output = git(repoPath, ['config', '--file', '.gitmodules', '--get-regexp', 'path'], {
    allowFailure: true,
  });
  if (!output) {
    return [];
  }

  return output
    .split('\n')
    .map((line) => {
      const parts = line.trim().split(/\s+/);
      return parts[parts.length - 1];
    })
    .filter(Boolean);
}
