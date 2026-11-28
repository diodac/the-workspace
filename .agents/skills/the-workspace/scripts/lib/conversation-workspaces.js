import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { archiveGit, inside, taskLocation } from './task-lifecycle.js';
import { addWorktree, getMainRepoFromWorktree, initSubmodules } from './git.js';
import { applyArtifacts } from './artifacts.js';
import { loadConfig } from './paths.js';

const component = (s) => typeof s === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/.test(s) && !s.includes('..');
const metaName = '.workspace-space.json';
function location(task, options) {
  const value = taskLocation(task, options);
  if (value.archived) throw new Error('Restore the task before changing its workspaces.');
  return value;
}
function spaceDirectory(loc, id) {
  if (!component(id)) throw new Error('Invalid workspace ID.');
  const parent = path.join(loc.directory, 'worktrees');
  const stat = fs.lstatSync(parent, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) throw new Error('The worktrees directory must be a real directory.');
  return path.join(parent, id);
}
export function readConversationWorkspace({ task, id, ...options }) {
  const loc = location(task, options), directory = spaceDirectory(loc, id);
  if (!fs.lstatSync(directory).isDirectory() || fs.realpathSync(directory) !== directory) throw new Error('Workspace must be a real directory.');
  const file = path.join(directory, metaName);
  if (!fs.lstatSync(file).isFile()) throw new Error('Invalid workspace metadata.');
  const meta = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (meta.version !== 1 || meta.id !== id || meta.task !== task || !(meta.parent === null || component(meta.parent)) || meta.parent === id) throw new Error('Invalid workspace metadata.');
  if (meta.repositories !== undefined && (!meta.repositories || typeof meta.repositories !== 'object' || Array.isArray(meta.repositories) || Object.entries(meta.repositories).some(([name, value]) => !component(name) || !value || typeof value.repository !== 'string' || value.repository.split('/').some((part) => !component(part)) || typeof value.branch !== 'string' || typeof value.source !== 'string' || value.source.split('/').some((part) => !component(part)) || !/^[a-f0-9]{40,64}$/.test(value.commit) || ![undefined, true, false].includes(value.allowDirtyHead) || ![undefined, true, false].includes(value.sourceDirty) || !['pending', 'ready'].includes(value.state)))) throw new Error('Invalid workspace repository metadata.');
  return { ...meta, directory };
}
function saveWorkspace(workspace) {
  const { directory, ...meta } = workspace;
  const file = path.join(directory, metaName), temporary = path.join(directory, `.${randomUUID()}.tmp`);
  try { fs.writeFileSync(temporary, JSON.stringify(meta) + '\n', { flag: 'wx', mode: 0o600 }); fs.renameSync(temporary, file); }
  finally { fs.rmSync(temporary, { force: true }); }
}
export function withWorkspaceLock(loc, operation) {
  const state = path.join(loc.workspaceRoot, '.the-workspace');
  const stateStat = fs.lstatSync(state, { throwIfNoEntry: false });
  if (stateStat && !stateStat.isDirectory()) throw new Error('Workspace state path must be a real directory.');
  const parent = path.join(state, 'workspace-locks');
  const parentStat = fs.lstatSync(parent, { throwIfNoEntry: false });
  if (parentStat && !parentStat.isDirectory()) throw new Error('Workspace lock path must be a real directory.');
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const lock = path.join(parent, `${path.basename(loc.directory)}.lock`);
  const candidate = `${lock}.${randomUUID()}`;
  fs.writeFileSync(candidate, JSON.stringify({ pid: process.pid }), { flag: 'wx', mode: 0o600 });
  try {
    try { fs.linkSync(candidate, lock); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      try {
        const previous = fs.statSync(lock), owner = JSON.parse(fs.readFileSync(lock, 'utf8'));
        if (!Number.isSafeInteger(owner.pid) || owner.pid < 1) throw new Error('Invalid workspace lock.');
        try { process.kill(owner.pid, 0); throw new Error('Task workspaces are being changed by another process.'); }
        catch (failure) { if (failure.code !== 'ESRCH') throw failure; }
        if (fs.statSync(lock).ino !== previous.ino) throw new Error('Task workspaces changed concurrently. Retry.');
        fs.unlinkSync(lock); fs.linkSync(candidate, lock);
      } catch (failure) { throw new Error(`Cannot acquire task workspace lock: ${failure.message}`); }
    }
    try { return operation(); } finally { fs.unlinkSync(lock); }
  } finally { fs.rmSync(candidate, { force: true }); }
}
export function createConversationWorkspace({ task, id, parent = null, ...options }) {
  const loc = location(task, options);
  return withWorkspaceLock(loc, () => {
    const directory = spaceDirectory(loc, id);
    if (parent !== null) readConversationWorkspace({ task, id: parent, ...options });
    if (fs.existsSync(directory)) {
      const existing = readConversationWorkspace({ task, id, ...options });
      if (existing.parent !== parent) throw new Error('Workspace already exists with a different source.');
      return existing;
    }
    fs.mkdirSync(path.dirname(directory), { recursive: true });
    fs.mkdirSync(directory);
    try { fs.writeFileSync(path.join(directory, metaName), JSON.stringify({ version: 1, id, task, parent }) + '\n', { flag: 'wx', mode: 0o600 }); }
    catch (error) { fs.rmSync(directory, { recursive: true, force: true }); throw error; }
    return readConversationWorkspace({ task, id, ...options });
  });
}
function assertTargetSnapshot(target, branch, commit) {
  if (archiveGit(target, ['branch', '--show-current']) !== branch || archiveGit(target, ['rev-parse', 'HEAD']) !== commit || archiveGit(target, ['status', '--porcelain', '--untracked-files=no', '--ignore-submodules=none'])) {
    throw new Error('The target worktree changed during setup. Inspect it before continuing.');
  }
}
export function attachConversationRepository({ task, id, repository, from = undefined, allowDirtyHead = false, ...options }) {
  const loc = location(task, options);
  if (typeof allowDirtyHead !== 'boolean') throw new Error('allowDirtyHead must be a boolean.');
  if (typeof repository !== 'string' || repository.split('/').some((part) => !component(part))) throw new Error('Invalid repository path.');
  readConversationWorkspace({ task, id, ...options });
  const root = fs.realpathSync(loc.reposDir), source = fs.realpathSync(path.join(root, repository));
  if (!inside(root, source) || fs.realpathSync(archiveGit(source, ['rev-parse', '--show-toplevel'])) !== source) throw new Error('Repository must be a canonical clone under repos/.');
  const name = path.basename(source), main = path.join(loc.directory, name);
  if (name === 'tasks') throw new Error('The name tasks is reserved for child tasks.');
  if (!fs.existsSync(main)) {
    const args = [path.join(loc.workspaceRoot, '.agents/skills/the-workspace/scripts/task.mjs'), 'add', task, '--repo', repository];
    if (from) args.push('--from', from);
    try { execFileSync(process.execPath, args, { env: { ...process.env, THE_WORKSPACE_TASKS_DIR: loc.tasksDir, THE_WORKSPACE_REPOS_DIR: loc.reposDir }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000 }); }
    catch (error) {
      const message = error.stderr?.toString().trim() || error.message;
      if (!fs.existsSync(main) || !/Repository already in task|Worktree path already exists/.test(message)) throw new Error(message);
    }
  }
  return withWorkspaceLock(loc, () => {
    location(task, options);
    if (fs.realpathSync(getMainRepoFromWorktree(main)) !== source) throw new Error('Task repository does not match the requested source.');
    const workspace = readConversationWorkspace({ task, id, ...options });
    const target = path.join(workspace.directory, name);
    const branch = `workspace/${task}/${id}`;
    const records = workspace.repositories ?? (workspace.repositories = {});
    const recorded = records[name];
    if (recorded && (recorded.repository !== repository || recorded.branch !== branch)) throw new Error('Workspace repository metadata conflicts with the requested source.');
    if (recorded?.state === 'pending' && !!recorded.allowDirtyHead !== allowDirtyHead) throw new Error('The recorded snapshot policy differs. Retry with the original policy.');
    if (fs.existsSync(target)) {
      const current = archiveGit(target, ['branch', '--show-current']);
      if (!recorded || fs.realpathSync(getMainRepoFromWorktree(target)) !== source || (recorded.state === 'pending' ? current !== branch : current && current !== branch)) throw new Error('Existing worktree does not match this workspace.');
      if (recorded.state === 'pending') {
        assertTargetSnapshot(target, branch, recorded.commit);
        const base = path.join(loc.directory, recorded.source);
        if (fs.realpathSync(getMainRepoFromWorktree(base)) !== source || (!recorded.allowDirtyHead && archiveGit(base, ['status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none'])) || archiveGit(base, ['rev-parse', 'HEAD']) !== recorded.commit) throw new Error('The source changed during an incomplete operation. Inspect both worktrees before continuing.');
      }
      if (recorded.state === 'pending' && (archiveGit(target, ['rev-parse', 'HEAD']) !== recorded.commit || archiveGit(target, ['status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none']))) throw new Error('The incomplete target worktree changed. Inspect it before continuing.');
      initSubmodules(target); applyArtifacts(source, target, loadConfig(), false);
      if (recorded.state === 'pending') {
        assertTargetSnapshot(target, branch, recorded.commit);
        const base = path.join(loc.directory, recorded.source);
        if (archiveGit(base, ['rev-parse', 'HEAD']) !== recorded.commit || (!recorded.allowDirtyHead && archiveGit(base, ['status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none']))) throw new Error('The source changed during setup. Inspect both worktrees before continuing.');
      }
      if (recorded.state !== 'ready') { recorded.state = 'ready'; saveWorkspace(workspace); }
      return { path: target, repository, branch, source: path.join(loc.directory, recorded.source), commit: recorded.commit, sourceDirty: recorded.sourceDirty ?? false, existing: true };
    }
    if (recorded?.state === 'ready') throw new Error('The recorded workspace worktree is missing. Inspect it before continuing.');
    let ancestor = workspace.parent, base = main;
    const visited = new Set([id]);
    while (ancestor !== null) {
      if (visited.has(ancestor)) throw new Error('Workspace ancestry contains a cycle.');
      visited.add(ancestor);
      const parent = readConversationWorkspace({ task, id: ancestor, ...options });
      const candidate = path.join(parent.directory, name);
      if (fs.existsSync(candidate)) {
        const inherited = parent.repositories?.[name];
        if (!inherited || inherited.repository !== repository || inherited.state !== 'ready') throw new Error('Ancestor worktree has incomplete or conflicting workspace metadata.');
        if (fs.realpathSync(getMainRepoFromWorktree(candidate)) !== source) throw new Error('Ancestor repository does not match the requested source.');
        base = candidate; break;
      }
      if (parent.repositories?.[name]) throw new Error('An ancestor workspace repository is missing. Inspect it before continuing.');
      ancestor = parent.parent;
    }
    if (recorded && recorded.source !== path.relative(loc.directory, base).split(path.sep).join('/')) throw new Error('The recorded source changed during an incomplete operation.');
    const sourceDirty = !!archiveGit(base, ['status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none']);
    if (sourceDirty && !allowDirtyHead) throw new Error(`Source worktree has uncommitted changes: ${base}. Commit or resolve them before creating another worktree.`);
    const commit = archiveGit(base, ['rev-parse', 'HEAD']);
    if (recorded && recorded.commit !== commit) throw new Error('The recorded source commit changed during an incomplete operation. Inspect the workspace before retrying.');
    if (!recorded) { records[name] = { repository, branch, source: path.relative(loc.directory, base).split(path.sep).join('/'), commit, allowDirtyHead, sourceDirty, state: 'pending' }; saveWorkspace(workspace); }
    addWorktree(source, target, branch, commit);
    try { initSubmodules(target); applyArtifacts(source, target, loadConfig(), false); }
    catch (error) { throw new Error(`Worktree created at ${target}, but setup failed: ${error.message}. Retry to complete setup.`); }
    if ((!allowDirtyHead && archiveGit(base, ['status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none'])) || archiveGit(base, ['rev-parse', 'HEAD']) !== commit) throw new Error(`Source worktree changed during creation. The new worktree was retained at ${target}; inspect both copies before continuing.`);
    assertTargetSnapshot(target, branch, commit);
    records[name].state = 'ready'; saveWorkspace(workspace);
    return { path: target, repository, branch, source: base, commit, sourceDirty: recorded?.sourceDirty ?? sourceDirty, existing: false };
  });
}
