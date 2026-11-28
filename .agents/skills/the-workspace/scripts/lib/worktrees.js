import fs from 'node:fs';
import path from 'node:path';
import { die } from './errors.js';
import {
  assertWorktreeRemovable,
  getMainRepoFromWorktree,
  getWorktreeCurrentBranch,
  removeWorktree,
} from './git.js';

export function listWorktreeRepoDirs(taskDir) {
  try {
    const direct = fs
      .readdirSync(taskDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name !== '.vscode' && entry.name !== 'worktrees')
      .map((entry) => path.join(taskDir, entry.name))
      // Include broken .git pointers so removal refuses them instead of deleting them.
      .filter((dir) => fs.lstatSync(path.join(dir, '.git'), { throwIfNoEntry: false }));
    const spaces = path.join(taskDir, 'worktrees');
    const stat = fs.lstatSync(spaces, { throwIfNoEntry: false });
    if (!stat) return direct;
    if (!stat.isDirectory()) throw new Error(`Worktree spaces path must be a real directory: ${spaces}`);
    const nested = [];
    for (const entry of fs.readdirSync(spaces, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(entry.name) || entry.name.includes('..')) throw new Error(`Invalid worktree space: ${entry.name}`);
      const space = path.join(spaces, entry.name);
      for (const repo of fs.readdirSync(space, { withFileTypes: true })) {
        if (!repo.isDirectory()) continue;
        const target = path.join(space, repo.name);
        if (fs.lstatSync(path.join(target, '.git'), { throwIfNoEntry: false })) nested.push(target);
      }
    }
    return [...direct, ...nested];
  } catch (error) {
    if (error.code === 'ENOENT' && error.path === taskDir) {
      return [];
    }
    die(`Cannot inspect task worktrees in ${taskDir}: ${error.message}`);
  }
}

export function collectWorktreeBranches(worktreeDirs) {
  const branches = [];

  for (const worktreePath of worktreeDirs) {
    branches.push({
      label: path.basename(worktreePath),
      mainRepo: getMainRepoFromWorktree(worktreePath),
      branch: getWorktreeCurrentBranch(worktreePath),
      worktreePath,
    });
  }

  return branches;
}

export function removeTaskWorktrees(taskDir, { dryRun = false } = {}) {
  const worktreeDirs = listWorktreeRepoDirs(taskDir);
  for (const worktreePath of worktreeDirs) {
    assertWorktreeRemovable(worktreePath);
  }
  const worktreeBranches = collectWorktreeBranches(worktreeDirs);

  for (const worktreePath of worktreeDirs) {
    const label = path.basename(worktreePath);

    console.log(
      dryRun
        ? `[dry-run] Remove worktree ${label}`
        : `Remove worktree ${label}`,
    );

    if (!dryRun) {
      removeWorktree(worktreePath);
    }
  }

  return worktreeBranches;
}
