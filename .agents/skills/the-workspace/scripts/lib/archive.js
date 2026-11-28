import { withWorkspaceLock } from './conversation-workspaces.js';
import fs from 'node:fs';
import path from 'node:path';
import { childTasksContainer, hasTaskChildren } from './paths.js';
import { listWorktreeRepoDirs } from './worktrees.js';
import { removeWorktree } from './git.js';
import { parseTaskMeta } from './task-meta.js';
import { removeTaskFromWorkspace } from './workspace.js';
import { ARCHIVE_MANIFEST, archiveGit, archiveSnapshots, inside, readArchiveManifest, taskLocation } from './task-lifecycle.js';

function sourceRepo(location, snapshot) {
  const root = fs.realpathSync(location.reposDir);
  const source = fs.realpathSync(path.join(root, snapshot.repository));
  if (!inside(root, source) || fs.realpathSync(archiveGit(source, ['rev-parse', '--show-toplevel'])) !== source) throw new Error('Invalid archive repository source.');
  return source;
}
function ensureArchiveRoot(location) {
  // Refuse symlink ancestors before creating or moving anything in the archive.
  let current = location.workspaceRoot;
  for (const name of ['.the-workspace', 'archive', 'tasks']) {
    current = path.join(current, name);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw new Error(`Archive path must be a real directory: ${current}`);
  }
}

export function archiveTask(args) {
  const loc = taskLocation(args.task, args);
  return args.dryRun ? archiveTaskUnlocked(args) : withWorkspaceLock(loc, () => archiveTaskUnlocked(args));
}

function archiveTaskUnlocked({ task, dryRun = false, deferVscode = false, ...options }) {
  const initial = taskLocation(task, options);
  if (initial.archived) return { task, archived: true, directory: initial.archive, dryRun };
  if (hasTaskChildren(initial.directory)) throw new Error('Task has active children. Archive them separately first.');
  ensureArchiveRoot(initial);
  const briefing = fs.realpathSync(path.join(initial.directory, `${task}.md`));
  if (!inside(initial.directory, briefing)) throw new Error('Briefing is outside its task.');
  const stat = fs.statSync(briefing);
  if (!stat.isFile() || stat.size > 2 * 1024 * 1024) throw new Error('Task briefing must be a regular file up to 2 MiB.');
  const content = fs.readFileSync(briefing, 'utf8');
  const meta = parseTaskMeta(task, content);
  if (meta.data.local_repositories?.length) throw new Error('Archiving standalone repositories is not supported.');
  if (fs.existsSync(path.join(initial.directory, ARCHIVE_MANIFEST))) throw new Error('Task contains a previous archive manifest. Inspect it before retrying.');
  const trees = listWorktreeRepoDirs(initial.directory).map((tree) => path.relative(initial.directory, tree));
  for (const declared of meta.repos) if (!trees.includes(path.basename(declared))) throw new Error(`Declared repository is missing: ${declared}`);
  const { location, snapshots } = trees.length ? archiveSnapshots(task, options) : { location: initial, snapshots: [] };
  const manifest = { version: 1, task, archivedAt: new Date().toISOString(), repositories: snapshots,
    ...(location.parent ? { parent: location.parent } : {}) };
  const sources = snapshots.map((snapshot) => sourceRepo(location, snapshot));
  for (let i = 0; i < snapshots.length; i++) {
    if (archiveGit(sources[i], ['for-each-ref', '--format=%(refname)', snapshots[i].ref])) throw new Error(`Archive ref already exists: ${snapshots[i].ref}`);
  }
  if (dryRun) return { ...manifest, directory: location.archive, dryRun: true };
  const pinned = [];
  const removed = [];
  const manifestPath = path.join(location.directory, ARCHIVE_MANIFEST);
  let moved = false;
  let reserved = false;
  let manifestWritten = false;
  try {
    fs.mkdirSync(location.archiveDir, { recursive: true });
    fs.mkdirSync(location.archive);
    reserved = true;
    for (let i = 0; i < snapshots.length; i++) {
      archiveGit(sources[i], ['update-ref', snapshots[i].ref, snapshots[i].commit, '']);
      pinned.push(i);
    }
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
    manifestWritten = true;
    for (let i = 0; i < snapshots.length; i++) { removeWorktree(path.join(location.directory, snapshots[i].directory)); removed.push(i); }
    fs.renameSync(location.directory, location.archive);
    moved = true;
  } catch (error) {
    const recovery = [];
    for (const i of removed.reverse()) {
      try { archiveGit(sources[i], ['worktree', 'add', '--detach', path.join(location.directory, snapshots[i].directory), snapshots[i].commit]); }
      catch (failure) { recovery.push(failure.message); }
    }
    if (!recovery.length) {
      if (manifestWritten) fs.rmSync(manifestPath, { force: true });
      for (const i of pinned) archiveGit(sources[i], ['update-ref', '-d', snapshots[i].ref, snapshots[i].commit]);
    }
    if (reserved && !moved) { try { fs.rmdirSync(location.archive); } catch { /* Keep concurrent material. */ } }
    throw new Error(`${error.message}${recovery.length ? ` Recovery needed; keep ${manifestPath}: ${recovery.join('; ')}` : ''}`);
  }
  if (moved && !location.parent) {
    // Editor integration is optional; never undo a completed archive because its config failed.
    try { removeTaskFromWorkspace(task, false, { defer: deferVscode, quiet: true, filePath: path.join(location.workspaceRoot, 'the-workspace.code-workspace') }); }
    catch (error) { return { ...manifest, directory: location.archive, warning: error.message }; }
  }
  return { ...manifest, directory: location.archive };
}

/** Restore the exact recorded commits as detached worktrees, preserving existing branches. */
export function restoreTask(args) {
  const loc = taskLocation(args.task, args);
  if (args.dryRun) return restoreTaskUnlocked(args);
  const parent = loc.archived ? readArchiveManifest(loc.directory, args.task).parent : null;
  const restore = () => withWorkspaceLock(loc, () => restoreTaskUnlocked(args));
  return parent ? withWorkspaceLock(taskLocation(parent, args), restore) : restore();
}

function restoreTaskUnlocked({ task, dryRun = false, ...options }) {
  const location = taskLocation(task, options);
  if (!location.archived) return { task, archived: false, directory: location.active, dryRun };
  const manifest = readArchiveManifest(location.directory, task);
  if (manifest.parent) {
    const parent = taskLocation(manifest.parent, options);
    if (parent.archived) throw new Error('Restore the parent task before the child.');
    location.active = path.join(childTasksContainer(parent.directory), task);
  }
  const sources = manifest.repositories.map((snapshot) => {
    const source = sourceRepo(location, snapshot);
    archiveGit(source, ['cat-file', '-e', `${snapshot.commit}^{commit}`]);
    let parent = location.directory;
    for (const component of snapshot.directory.split('/').slice(0, -1)) {
      parent = path.join(parent, component);
      const stat = fs.lstatSync(parent, { throwIfNoEntry: false });
      if (stat && !stat.isDirectory()) throw new Error(`Archive worktree parent must be a real directory: ${parent}`);
    }
    if (fs.lstatSync(path.join(location.directory, snapshot.directory), { throwIfNoEntry: false })) throw new Error(`Archive contains an unexpected repository directory: ${snapshot.directory}`);
    return source;
  });
  if (dryRun) return { ...manifest, directory: location.active, dryRun: true };
  const created = [];
  if (manifest.parent) fs.mkdirSync(path.dirname(location.active), { recursive: true });
  fs.mkdirSync(location.active);
  try { fs.renameSync(location.directory, location.active); }
  catch (error) { try { fs.rmdirSync(location.active); } catch { /* Keep concurrent material. */ } throw error; }
  try {
    for (let i = 0; i < manifest.repositories.length; i++) {
      const snapshot = manifest.repositories[i];
      const target = path.join(location.active, snapshot.directory);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      archiveGit(sources[i], ['worktree', 'add', '--detach', target, snapshot.commit]);
      created.push(i);
    }
  } catch (error) {
    const recovery = [];
    for (const i of created.reverse()) {
      try { removeWorktree(path.join(location.active, manifest.repositories[i].directory)); }
      catch (failure) { recovery.push(failure.message); }
    }
    if (!recovery.length) fs.renameSync(location.active, location.archive);
    throw new Error(`${error.message}${recovery.length ? ` Restore recovery needed at ${location.active}: ${recovery.join('; ')}` : ''}`);
  }
  fs.unlinkSync(path.join(location.active, ARCHIVE_MANIFEST));
  // The restored worktrees now retain the commits. Stale pins are harmless if cleanup fails.
  const warnings = [];
  for (let i = 0; i < manifest.repositories.length; i++) {
    const snapshot = manifest.repositories[i];
    try { archiveGit(sources[i], ['update-ref', '-d', snapshot.ref, snapshot.commit]); }
    catch (error) { warnings.push(error.message); }
  }
  return { task, directory: location.active, restored: true, repositories: manifest.repositories, warnings };
}
