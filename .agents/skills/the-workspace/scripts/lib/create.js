import fs from 'node:fs';
import { withWorkspaceLock } from './conversation-workspaces.js';
import { archiveDirectory } from './task-lifecycle.js';
import path from 'node:path';
import { applyArtifacts } from './artifacts.js';
import { ensureTaskBriefingOnCreate, mergeTaskBriefingOnAdopt, renderTaskBriefing, taskBriefingPath } from './briefing.js';
import { isPlaceholder, validateBriefing } from './briefing-validation.js';
import { loadProcessComposeSource, writeTaskProcessCompose } from './compose.js';
import { die } from './errors.js';
import {
  addWorktree,
  addWorktreeOnExistingBranch,
  assertBranchDoesNotExist,
  assertGitRepo,
  branchExists,
  deleteUnusedBranch,
  prepareWorktreeSource,
  initSubmodules,
  removeWorktree,
  resolveWorktreeStartRef,
} from './git.js';
import { filterAndRewriteLaunchConfig } from './launch.js';
import {
  findActiveTask,
  loadConfig,
  resolveWorkDir,
  resolveRepoPaths,
  resolveRootLaunchJson,
  resolveSourceRepo,
  resolveTaskDir,
  resolveTaskLaunchJson,
  resolveTaskProcessCompose,
  resolveTaskRepoDir,
  validateBranch,
  validateTask,
} from './paths.js';
import { addTaskToWorkspace, removeTaskFromWorkspace } from './workspace.js';
import { initTaskBriefing } from './briefing.js';
import { addReposToTaskSpace } from './add.js';

function rollbackCreatedWorktrees(created) {
  let allRemoved = true;
  for (const { worktreePath, sourceRepo, createdBranch, startRef } of [...created].reverse()) {
    try {
      removeWorktree(worktreePath, { rollback: true });
    } catch (error) {
      console.error(`Rollback kept worktree ${worktreePath}: ${error.message}`);
      allRemoved = false;
      continue;
    }
    if (createdBranch) {
      try {
        deleteUnusedBranch(sourceRepo, createdBranch, startRef);
      } catch {
        // Best-effort rollback.
      }
    }
  }
  return allRemoved;
}

function cleanupPartialTaskDir(taskDir, createdWorktrees) {
  if (!rollbackCreatedWorktrees(createdWorktrees)) {
    return;
  }
  if (fs.existsSync(taskDir)) {
    fs.rmSync(taskDir, { recursive: true, force: true });
  }
}

/**
 * Adoption rollback must leave tasks/<task>/ standing: the briefing there predates
 * this run and is the only copy.
 */
function rollbackAdoption(
  task,
  createdWorktrees,
  { vscodeDirExisted, processComposeExisted, workspaceEntryAdded },
) {
  rollbackCreatedWorktrees(createdWorktrees);

  if (!vscodeDirExisted) {
    const vscodeDir = path.dirname(resolveTaskLaunchJson(task));
    fs.rmSync(vscodeDir, { recursive: true, force: true });
  }

  if (!processComposeExisted) {
    fs.rmSync(resolveTaskProcessCompose(task), { force: true });
  }

  if (workspaceEntryAdded) {
    try {
      removeTaskFromWorkspace(task);
    } catch {
      // Best-effort rollback.
    }
  }
}

export function createTaskSpace(args) {
  const { task, repoArgs = [], dryRun } = args;
  const directory = resolveTaskDir(task);
  if (dryRun || (fs.existsSync(directory) && repoArgs.length)) return createTaskSpaceUnlocked(args);
  return withWorkspaceLock({ directory, workspaceRoot: path.dirname(resolveWorkDir()) }, () => createTaskSpaceUnlocked(args, true));
}

function createTaskSpaceUnlocked({
  task,
  branch = task,
  fromBranch,
  repoArgs = [],
  title,
  goal,
  vscode = false,
  composeSource,
  environment = composeSource !== undefined,
  dryRun = false,
  useExistingBranch = false,
  adopt = false,
  deferVscode = false,
}, locked = false) {
  validateTask(task);
  validateBranch(branch);
  if (fromBranch && useExistingBranch) die('--from cannot be combined with --use-existing-branch.');
  const config = loadConfig();
  const repoPaths = repoArgs.length ? resolveRepoPaths(repoArgs) : [];
  const taskDir = resolveTaskDir(task);
  const archived = path.join(archiveDirectory(resolveWorkDir()), task);
  if (repoPaths.some((repo) => path.basename(repo) === 'tasks')) die('The name tasks is reserved for child tasks.');
  if (findActiveTask(task)?.ancestors.length && (vscode || environment)) die('Editor and runtime generators do not support nested tasks yet.');
  if (fs.lstatSync(archived, { throwIfNoEntry: false })) die(`Task is archived: ${task}. Restore it or choose another ID.`);
  const taskDirExists = fs.existsSync(taskDir);
  if (!taskDirExists || (!repoPaths.length && !fs.existsSync(taskBriefingPath(task)))) {
    if (title !== undefined && (typeof title !== 'string' || !title.trim() || /[\r\n]/.test(title))) die('--title must be one non-empty line.');
    if (typeof goal !== 'string' || isPlaceholder(goal) || /(?:^|\n)#{1,2}\s/.test(goal)) {
      die('A meaningful --goal without section headings is required.');
    }
    const rendered = renderTaskBriefing(task, { title, goal, basedOn: fromBranch, repos: repoPaths });
    const { ok, findings } = validateBriefing(rendered, { task });
    if (!ok) die(findings.filter(({ severity }) => severity === 'fail').map(({ detail }) => detail).join(' '));
  }

  if (!repoPaths.length) {
    if (environment) die('Environment generation with create requires --repo. Use compose for an existing task.');
    if (dryRun) { console.log(`[dry-run] Initialize task: ${taskDir}`); return; }
    fs.mkdirSync(taskDir, { recursive: true });
    const result = initTaskBriefing(task, { title, goal });
    console.log(`Task: ${result.briefingPath}`);
    return result;
  }
  if (taskDirExists) {
    if (locked) die(`Task appeared during creation: ${task}. Retry with add.`);
    return addReposToTaskSpace({ task, branch, fromBranch, useExistingBranch, repoArgs, dryRun, vscode, environment, composeSource, deferVscode });
  }
  if (adopt) die(`--adopt requires an existing task directory: ${taskDir}`);
  if (vscode && !fs.existsSync(resolveRootLaunchJson())) die(`Root launch.json not found: ${resolveRootLaunchJson()}`);

  const source = environment ? loadProcessComposeSource(composeSource) : null;
  const createdWorktrees = [];
  const vscodeDirExisted = fs.existsSync(path.dirname(resolveTaskLaunchJson(task)));
  const processComposeExisted = fs.existsSync(resolveTaskProcessCompose(task));
  let workspaceEntryAdded = false;

  const baseLabel = fromBranch ?? 'origin default branch';
  const branchLabel =
    branch === task
      ? `branch "${branch}"`
      : `branch "${branch}" (task folder "${task}")`;
  console.log(
    `${adopt ? 'Materializing existing task space' : 'Creating task space'} "${task}" on ${branchLabel} from ${baseLabel}`,
  );

  try {
    for (const repoPath of repoPaths) {
      const sourceRepo = resolveSourceRepo(repoPath);
      assertGitRepo(sourceRepo);

      const worktreePath = resolveTaskRepoDir(task, repoPath);
      console.log(`\nRepo: repos/${repoPath}`);

      if (dryRun) {
        console.log(`[dry-run] Prepare source in ${sourceRepo} (fetch origin when configured)`);
        if (useExistingBranch) {
          console.log(`[dry-run] Attach existing branch "${branch}" at ${worktreePath}`);
        } else {
          const { label: startLabel } = resolveWorktreeStartRef(sourceRepo, fromBranch);
          console.log(
            `[dry-run] Create worktree at ${worktreePath} from ${startLabel}`,
          );
        }
        console.log(`[dry-run] Init submodules in ${worktreePath}`);
        applyArtifacts(sourceRepo, worktreePath, config, true);
        createdWorktrees.push({ worktreePath, sourceRepo });
        continue;
      }

      prepareWorktreeSource(sourceRepo, fromBranch, { useExistingBranch });
      let createdBranch;
      let startRef;
      if (useExistingBranch) {
        if (branchExists(sourceRepo, branch) !== 'local') {
          die(`--use-existing-branch: branch "${branch}" not found locally in ${sourceRepo}.`);
        }
        addWorktreeOnExistingBranch(sourceRepo, worktreePath, branch);
      } else {
        assertBranchDoesNotExist(sourceRepo, branch);
        startRef = resolveWorktreeStartRef(sourceRepo, fromBranch).ref;
        addWorktree(sourceRepo, worktreePath, branch, startRef);
        createdBranch = branch;
      }
      createdWorktrees.push({ worktreePath, sourceRepo, createdBranch, startRef });

      initSubmodules(worktreePath);
      applyArtifacts(sourceRepo, worktreePath, config, false);
    }

    const launchCount = vscode ? filterAndRewriteLaunchConfig(
      resolveRootLaunchJson(),
      repoPaths,
      resolveTaskLaunchJson(task),
      dryRun,
      { taskFolderName: task, launchOptions: config.launch },
    ) : 0;

    const compose = source ? writeTaskProcessCompose(
      source,
      repoPaths,
      resolveTaskProcessCompose(task),
      dryRun,
      { task },
    ) : null;

    workspaceEntryAdded = vscode && addTaskToWorkspace(task, dryRun, { defer: deferVscode });

    const warnings = adopt
      ? mergeTaskBriefingOnAdopt({ task, branch, fromBranch, repoPaths, dryRun })
      : (ensureTaskBriefingOnCreate({ task, title, goal, fromBranch, repoPaths, dryRun }), []);

    const composeNote = compose
      ? `, process-compose: ${compose.local.length} of ${compose.total} from worktrees`
      : '';
    console.log(
      `\nDone. Task space ready at tasks/${task} (${launchCount} launch configuration(s)${composeNote}).`,
    );

    for (const warning of warnings) {
      console.log(`Warning: ${warning}`);
    }

    if (!dryRun) {
      console.log(`Verify with: node .agents/skills/the-workspace/scripts/task.mjs doctor ${task}`);
    }
  } catch (error) {
    if (!dryRun) {
      if (adopt) {
        rollbackAdoption(task, createdWorktrees, {
          vscodeDirExisted,
          processComposeExisted,
          workspaceEntryAdded,
        });
      } else {
        cleanupPartialTaskDir(taskDir, createdWorktrees);
      }
    }
    throw error;
  }
}
