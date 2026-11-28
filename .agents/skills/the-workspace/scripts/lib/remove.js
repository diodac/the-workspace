import { withWorkspaceLock } from './conversation-workspaces.js';
import fs from 'node:fs';
import path from 'node:path';
import { archiveGit, inside, readArchiveManifest, inspectTaskRemoval, taskLocation } from './task-lifecycle.js';
import { deleteLocalMergedBranch } from './git.js';
import { hasTaskChildren, validateTask } from './paths.js';
import { removeTaskFromWorkspace } from './workspace.js';
import { removeTaskWorktrees } from './worktrees.js';

export function removeTaskSpace(args) {
  const loc = taskLocation(args.task, args);
  return args.dryRun ? removeTaskSpaceUnlocked(args) : withWorkspaceLock(loc, () => removeTaskSpaceUnlocked(args));
}

function removeTaskSpaceUnlocked({
  task,
  dryRun = false,
  deleteMergedBranch = false,
  deferVscode = false,
  tasksDir, workspaceRoot, reposDir, expectedFingerprint,
}) {
  validateTask(task);
  const options = { ...(tasksDir ? { tasksDir } : {}), ...(workspaceRoot ? { workspaceRoot } : {}), ...(reposDir ? { reposDir } : {}) };
  const location = taskLocation(task, options);
  const taskDir = location.directory;
  if (hasTaskChildren(taskDir)) throw new Error('Task has active children. Archive or remove them separately first.');
  const pins = [];
  if (location.archived) {
    const manifest = readArchiveManifest(taskDir, task);
    if (manifest.repositories.length) {
      const root = fs.realpathSync(location.reposDir);
      for (const snapshot of manifest.repositories) {
        const source = fs.realpathSync(path.join(root, snapshot.repository));
        if (!inside(root, source)) throw new Error('Archive source is outside repos/.');
        pins.push({ ...snapshot, source });
      }
    }
  }
  if (expectedFingerprint && inspectTaskRemoval({ task, ...options }).fingerprint !== expectedFingerprint) throw new Error('Task files changed since review. Review deletion again.');

  console.log(`Removing task space "${task}"`);

  const worktreeBranches = removeTaskWorktrees(taskDir, { dryRun });

  console.log(
    dryRun
      ? `[dry-run] Remove task directory: ${taskDir}`
      : `Remove task directory: ${taskDir}`,
  );
  if (!dryRun) {
    fs.rmSync(taskDir, { recursive: true, force: true });
  }

  if (!dryRun) for (const pin of pins) {
    try { archiveGit(pin.source, ['update-ref', '-d', pin.ref, pin.commit]); }
    catch (error) { console.warn(`Archive ref retained: ${pin.ref}: ${error.message}`); }
  }
  if (!location.parent) removeTaskFromWorkspace(task, dryRun, { defer: deferVscode, ...(workspaceRoot ? { filePath: path.join(workspaceRoot, 'the-workspace.code-workspace') } : {}) });

  if (deleteMergedBranch) {
    for (const { label, mainRepo, branch } of worktreeBranches) {
      console.log(`Branch cleanup for ${label}: ${branch}`);
      deleteLocalMergedBranch(mainRepo, branch, { dryRun });
    }
  }

  console.log(`\nDone. Removed task space ${taskDir}.`);
  return { task, removed: true, archived: location.archived, dryRun };
}
