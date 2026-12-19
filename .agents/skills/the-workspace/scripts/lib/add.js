import { withWorkspaceLock } from './conversation-workspaces.js';
import { taskLocation } from './task-lifecycle.js';
import fs from 'node:fs';
import path from 'node:path';
import { applyArtifacts } from './artifacts.js';
import { ensureTaskBriefingOnAdd } from './briefing.js';
import { readTaskMeta } from './task-meta.js';
import { loadProcessComposeSource, writeTaskProcessCompose } from './compose.js';
import { die } from './errors.js';
import {
  addWorktreeForTask,
  assertGitRepo,
  initSubmodules,
  previewWorktreeForTask,
  removeWorktree,
} from './git.js';
import { filterAndRewriteLaunchConfig } from './launch.js';
import {
  assertRepoNotInTask,
  assertTaskDirExists,
  listTaskWorktreeDirs,
  loadConfig,
  normalizeRepoPath,
  resolveExistingTaskRepoPaths,
  resolveRepoPaths,
  resolveRootLaunchJson,
  resolveSourceRepo,
  resolveTaskLaunchJson,
  resolveTaskProcessCompose,
  resolveTaskRepoDir,
  validateTask,
  validateBranch,
} from './paths.js';
import { addTaskToWorkspace } from './workspace.js';

function rollbackCreatedWorktrees(createdWorktrees) {
  for (const worktreePath of [...createdWorktrees].reverse()) {
    try {
      removeWorktree(worktreePath, { rollback: true });
    } catch (error) {
      console.error(`Rollback kept worktree ${worktreePath}: ${error.message}`);
    }
  }
}

function assertExistingTaskRepositories(task) {
  const worktreeDirs = listTaskWorktreeDirs(task);

  for (const worktreeDir of worktreeDirs) {
    assertGitRepo(worktreeDir);
  }
}

export function addReposToTaskSpace(args) {
  const loc = taskLocation(args.task);
  return args.dryRun ? addReposToTaskSpaceUnlocked(args) : withWorkspaceLock(loc, () => addReposToTaskSpaceUnlocked(args));
}

function addReposToTaskSpaceUnlocked({
  task,
  branch = task,
  fromBranch,
  useExistingBranch = false,
  repoArgs,
  dryRun = false,
  vscode = false,
  composeSource,
  environment = composeSource !== undefined,
  deferVscode = false,
}) {
  validateTask(task);
  validateBranch(branch);
  if (fromBranch && useExistingBranch) die('--from cannot be combined with --use-existing-branch.');
  const taskDir = assertTaskDirExists(task);
  if (taskLocation(task).parent && (vscode || environment)) die('Editor and runtime generators do not support nested tasks yet.');
  readTaskMeta(task); // Reject unsupported or malformed briefings before touching Git.
  assertExistingTaskRepositories(task);

  const config = loadConfig();
  const newRepoPaths = resolveRepoPaths(repoArgs);
  const existingRepoPaths = (vscode || environment) ? resolveExistingTaskRepoPaths(task) : [];

  for (const repoPath of newRepoPaths) {
    if (path.basename(repoPath) === 'tasks') die('The name tasks is reserved for child tasks.');
    assertRepoNotInTask(task, repoPath);
  }

  if (vscode && !fs.existsSync(resolveRootLaunchJson())) {
    die(`Root launch.json not found: ${resolveRootLaunchJson()}`);
  }

  const source = environment ? loadProcessComposeSource(composeSource) : null;
  const taskBranch = branch;
  const createdWorktrees = [];
  const baseLabel = useExistingBranch ? 'explicitly reused local branch' : (fromBranch ?? 'latest origin default branch');

  console.log(
    `Adding to task "${task}" on branch "${taskBranch}" from ${baseLabel}`,
  );

  try {
    for (const repoPath of newRepoPaths) {
      const sourceRepo = resolveSourceRepo(repoPath);
      assertGitRepo(sourceRepo);

      const worktreePath = resolveTaskRepoDir(task, repoPath);
      if (fs.existsSync(worktreePath)) {
        die(`Worktree path already exists: ${worktreePath}`);
      }

      console.log(`\nRepo: repos/${repoPath}`);

      if (dryRun) {
        console.log(`[dry-run] Prepare source in ${sourceRepo} (fetch origin when configured)`);
        const preview = previewWorktreeForTask(sourceRepo, taskBranch, fromBranch, { useExistingBranch });
        const action =
          preview.mode === 'existing'
            ? `checkout existing branch ${preview.startLabel}`
            : `create branch from ${preview.startLabel}`;
        console.log(`[dry-run] Create worktree at ${worktreePath} (${action})`);
        console.log(`[dry-run] Init submodules in ${worktreePath}`);
        applyArtifacts(sourceRepo, worktreePath, config, true);
        createdWorktrees.push(worktreePath);
        continue;
      }

      const result = addWorktreeForTask(
        sourceRepo,
        worktreePath,
        taskBranch,
        fromBranch,
        { useExistingBranch },
      );
      console.log(
        result.mode === 'existing'
          ? `Checked out existing branch ${result.startLabel}`
          : `Created branch from ${result.startLabel}`,
      );
      createdWorktrees.push(worktreePath);

      initSubmodules(worktreePath);
      applyArtifacts(sourceRepo, worktreePath, config, false);
    }

    const allRepoPaths = [...existingRepoPaths, ...newRepoPaths].map(normalizeRepoPath);
    const launchCount = vscode ? filterAndRewriteLaunchConfig(
      resolveRootLaunchJson(),
      allRepoPaths,
      resolveTaskLaunchJson(task),
      dryRun,
      { taskFolderName: task, launchOptions: config.launch },
    ) : 0;

    const compose = source ? writeTaskProcessCompose(
      source,
      allRepoPaths,
      resolveTaskProcessCompose(task),
      dryRun,
      { task },
    ) : null;

    if (vscode) addTaskToWorkspace(task, dryRun, { defer: deferVscode });

    ensureTaskBriefingOnAdd({ task, newRepoPaths, dryRun });

    const composeNote = compose
      ? `, process-compose: ${compose.local.length} of ${compose.total} from worktrees`
      : '';
    console.log(
      `\nDone. Added ${newRepoPaths.length} repo(s) to ${taskDir} (${launchCount} launch configuration(s)${composeNote}).`,
    );
  } catch (error) {
    if (!dryRun) {
      rollbackCreatedWorktrees(createdWorktrees);
    }
    throw error;
  }
}
