import './scratch.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { scratchDir } from './scratch.mjs';
import { archiveTask, restoreTask } from '../lib/archive.js';
import { ARCHIVE_MANIFEST, archiveDirectory, inspectTaskRemoval } from '../lib/task-lifecycle.js';
import { listTasks, readTask, createTaskCatalog } from '../lib/catalog.js';
import { inspectTaskSpace } from '../lib/doctor.js';
import { removeTaskSpace } from '../lib/remove.js';

function git(directory, ...args) {
  return execFileSync('git', ['-C', directory, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } }).trim();
}
function fixture(t, count = 2) {
  const workspaceRoot = fs.mkdtempSync(path.join(scratchDir, 'archive-'));
  const tasksDir = path.join(workspaceRoot, 'tasks');
  const reposDir = path.join(workspaceRoot, 'repos');
  const directory = path.join(tasksDir, 'sample');
  fs.mkdirSync(directory, { recursive: true });
  fs.mkdirSync(reposDir);
  const repositories = [];
  for (let i = 0; i < count; i++) {
    const name = `repo-${i}`;
    const source = path.join(reposDir, name);
    const tree = path.join(directory, name);
    fs.mkdirSync(source);
    git(source, 'init', '-b', 'main'); git(source, 'config', 'user.name', 'Fixture'); git(source, 'config', 'user.email', 'fixture@example.invalid');
    git(source, 'config', 'commit.gpgsign', 'false'); git(source, 'config', 'core.hooksPath', '/dev/null');
    fs.writeFileSync(path.join(source, 'file.txt'), 'original commit\n');
    git(source, 'add', '.'); git(source, 'commit', '-m', 'Initial fixture');
    git(source, 'worktree', 'add', '-b', 'sample', tree);
    repositories.push({ name, source, tree, commit: git(tree, 'rev-parse', 'HEAD') });
  }
  const content = `---\ngroup: Project\ntags: [important]\nrepos: [${repositories.map((repo) => repo.name).join(', ')}]\n---\n\n# Example task\n\n## Goal\n\nKeep these materials.\n\n## Session log\n\n- Earlier event.\n`;
  fs.writeFileSync(path.join(directory, 'sample.md'), content);
  fs.writeFileSync(path.join(directory, 'AGENTS.md'), 'Task instructions.\n');
  fs.mkdirSync(path.join(directory, 'notes'));
  fs.writeFileSync(path.join(directory, 'notes/research.md'), 'Research material.\n');
  t.after(() => fs.rmSync(workspaceRoot, { recursive: true, force: true }));
  return { task: 'sample', tasksDir, reposDir, workspaceRoot, directory, repositories, content };
}

test('archive preserves materials, commit pins and conversation identity while releasing worktrees', async (t) => {
  const f = fixture(t);
  const cache = createTaskCatalog({ tasksDir: f.tasksDir, includeArchived: true });
  const active = await cache.readTask('sample');
  const result = archiveTask(f);
  const archived = path.join(archiveDirectory(f.tasksDir), 'sample');
  assert.equal(fs.existsSync(f.directory), false);
  assert.equal(result.directory, archived);
  assert.equal(fs.readFileSync(path.join(archived, 'sample.md'), 'utf8'), f.content);
  assert.equal(fs.readFileSync(path.join(archived, 'notes/research.md'), 'utf8'), 'Research material.\n');
  for (const repo of f.repositories) {
    assert.equal(fs.existsSync(path.join(archived, repo.name)), false);
    assert.equal(git(repo.source, 'rev-parse', `refs/the-workspace/archive/sample/${repo.name}`), repo.commit);
    assert.ok(!git(repo.source, 'worktree', 'list', '--porcelain').includes(repo.tree));
  }
  assert.equal((await listTasks(f)).tasks.length, 0);
  const all = (await listTasks({ ...f, includeArchived: true })).tasks;
  assert.equal(all.length, 1); assert.equal(all[0].archived, true); assert.equal(all[0].id, active.id);
  assert.equal((await readTask('sample', f)).markdown, active.markdown);
  cache.invalidate();
  assert.equal((await cache.readTask('sample')).archived, true);
  assert.notEqual((await cache.readTask('sample')).briefingVersion, active.briefingVersion);
  assert.equal(archiveTask(f).archived, true);
});

test('archive, restore and deletion account for nested conversation worktrees', (t) => {
  const f = fixture(t, 1); const repo = f.repositories[0];
  const nested = path.join(f.directory, 'worktrees', 'discussion', repo.name);
  fs.mkdirSync(path.dirname(nested), { recursive: true });
  git(repo.source, 'worktree', 'add', '-b', 'discussion', nested, repo.commit);
  fs.writeFileSync(path.join(nested, 'draft.txt'), 'unfinished');
  assert.throws(() => archiveTask(f), /modified or untracked/);
  assert.match(inspectTaskRemoval(f).blockers.join('\n'), /modified or untracked/);
  fs.unlinkSync(path.join(nested, 'draft.txt'));
  const plan = inspectTaskRemoval(f);
  assert.ok(plan.worktrees.some((tree) => tree.directory === `worktrees/discussion/${repo.name}`));
  archiveTask(f);
  assert.ok(!git(repo.source, 'worktree', 'list', '--porcelain').includes(nested));
  restoreTask(f);
  assert.equal(git(nested, 'rev-parse', 'HEAD'), repo.commit);
  assert.equal(inspectTaskRemoval(f).worktrees.length, 2);
  removeTaskSpace(f);
  assert.ok(!git(repo.source, 'worktree', 'list', '--porcelain').includes(nested));
});

test('restore recreates exact commits with detached HEAD after original branches change or disappear', async (t) => {
  const f = fixture(t, 1); const repo = f.repositories[0];
  archiveTask(f);
  git(repo.source, 'branch', '-D', 'sample');
  fs.writeFileSync(path.join(repo.source, 'file.txt'), 'newer code\n');
  git(repo.source, 'commit', '-am', 'Newer source commit');
  git(repo.source, 'gc', '--prune=now');
  restoreTask(f);
  assert.equal(git(repo.tree, 'rev-parse', 'HEAD'), repo.commit);
  assert.equal(git(repo.tree, 'branch', '--show-current'), '');
  assert.equal(fs.readFileSync(path.join(repo.tree, 'file.txt'), 'utf8'), 'original commit\n');
  assert.equal(fs.readFileSync(path.join(repo.source, 'file.txt'), 'utf8'), 'newer code\n');
  assert.equal(fs.existsSync(path.join(f.directory, ARCHIVE_MANIFEST)), false);
  assert.equal((await readTask('sample', f)).archived, false);
  assert.equal(restoreTask(f).archived, false);
  archiveTask(f); // A restored task can be archived again without stale pins.
});

test('dirty and locked later worktrees prevent every archive mutation', (t) => {
  const f = fixture(t);
  const later = f.repositories.at(-1);
  fs.writeFileSync(path.join(later.tree, 'untracked.txt'), 'Uncommitted work.\n');
  assert.throws(() => archiveTask(f), /modified or untracked/);
  for (const repo of f.repositories) assert.ok(fs.existsSync(repo.tree));
  assert.equal(fs.existsSync(path.join(f.directory, ARCHIVE_MANIFEST)), false);
  fs.unlinkSync(path.join(later.tree, 'untracked.txt'));
  git(later.source, 'worktree', 'lock', later.tree);
  assert.throws(() => archiveTask(f), /locked/);
  assert.ok(fs.existsSync(f.repositories[0].tree));
});

test('archive move failure restores removed worktrees and preserves materials', (t) => {
  const f = fixture(t);
  const rename = fs.renameSync;
  fs.renameSync = (...args) => { if (args[0] === f.directory) throw new Error('Fixture move failed'); return rename(...args); };
  try { assert.throws(() => archiveTask(f), /Fixture move failed/); }
  finally { fs.renameSync = rename; }
  for (const repo of f.repositories) assert.equal(git(repo.tree, 'rev-parse', 'HEAD'), repo.commit);
  assert.equal(fs.readFileSync(path.join(f.directory, 'sample.md'), 'utf8'), f.content);
  assert.equal(fs.existsSync(path.join(f.directory, ARCHIVE_MANIFEST)), false);
  assert.equal(fs.existsSync(path.join(archiveDirectory(f.tasksDir), 'sample')), false);
});

test('standalone repositories and archive path symlinks are refused', (t) => {
  const f = fixture(t, 0);
  const standalone = path.join(f.directory, 'standalone'); fs.mkdirSync(standalone); git(standalone, 'init');
  assert.throws(() => archiveTask(f), /linked git worktree/);
  fs.rmSync(standalone, { recursive: true });
  fs.symlinkSync(f.reposDir, path.join(f.workspaceRoot, '.the-workspace', 'archive'));
  assert.throws(() => archiveTask(f), /real directory/);
  assert.ok(fs.existsSync(f.directory));
});

test('deletion checks the reviewed fingerprint and removes archive pins without deleting branches', (t) => {
  const f = fixture(t, 1); const repo = f.repositories[0];
  let plan = inspectTaskRemoval(f);
  fs.writeFileSync(path.join(f.directory, 'notes/new.md'), 'New material');
  assert.throws(() => removeTaskSpace({ ...f, expectedFingerprint: plan.fingerprint }), /changed since review/);
  archiveTask(f);
  plan = inspectTaskRemoval(f);
  assert.equal(plan.archived, true);
  removeTaskSpace({ ...f, expectedFingerprint: plan.fingerprint });
  assert.equal(fs.existsSync(plan.directory), false);
  assert.equal(git(repo.source, 'for-each-ref', '--format=%(refname)', 'refs/the-workspace/archive/sample'), '');
  assert.equal(git(repo.source, 'rev-parse', 'sample'), repo.commit);
});

test('archive/restore CLI supports dry runs and reserved archived IDs cannot be reused', (t) => {
  const f = fixture(t, 0);
  const invoke = (...args) => spawnSync(process.execPath, [new URL('../task.mjs', import.meta.url).pathname, ...args], { encoding: 'utf8', env: { ...process.env, THE_WORKSPACE_TASKS_DIR: f.tasksDir, THE_WORKSPACE_REPOS_DIR: f.reposDir } });
  const preview = invoke('archive', 'sample', '--dry-run', '--json');
  assert.equal(preview.status, 0, preview.stderr); assert.equal(JSON.parse(preview.stdout).dryRun, true); assert.ok(fs.existsSync(f.directory));
  const archived = invoke('archive', 'sample', '--json'); assert.equal(archived.status, 0, archived.stderr);
  assert.equal(JSON.parse(invoke('list', '--archived', '--json').stdout).tasks[0].archived, true);
  const create = invoke('create', 'sample', '--title', 'Duplicate', '--goal', 'Keep the task identity unique.');
  assert.equal(create.status, 1); assert.match(create.stderr, /archived/);
  const restored = invoke('restore', 'sample', '--json'); assert.equal(restored.status, 0, restored.stderr);
  assert.ok(fs.existsSync(f.directory));
});


test('active children keep an archived parent available in the catalog and doctor', async (t) => {
  const f = fixture(t, 0);
  const child = path.join(f.tasksDir, 'child'); fs.mkdirSync(child);
  fs.writeFileSync(path.join(child, 'AGENTS.md'), '# Instructions\n');
  fs.writeFileSync(path.join(child, 'child.md'), '---\nparent: sample\n---\n# Child task\n\n## Goal\n\nKeep the parent relation.\n');
  archiveTask(f);
  const detail = await readTask('child', f);
  assert.equal(detail.relations.parent.available, true);
  assert.equal(detail.relations.parent.id, 'sample');
  assert.deepEqual(inspectTaskSpace('child', { tasksDir: f.tasksDir }).findings.filter(({ label }) => label === 'parent'), []);
});

test('archive and restore a worktree of a nested submodule', (t) => {
  const f = fixture(t, 0);
  const upstream = path.join(f.workspaceRoot, 'upstream');
  fs.mkdirSync(upstream);
  git(upstream, 'init', '-b', 'main');
  git(upstream, 'config', 'user.name', 'Fixture'); git(upstream, 'config', 'user.email', 'fixture@example.invalid');
  fs.writeFileSync(path.join(upstream, 'file.txt'), 'submodule\n');
  git(upstream, 'add', '.'); git(upstream, 'commit', '-m', 'Initial');
  const parent = path.join(f.reposDir, 'parent'); fs.mkdirSync(parent);
  git(parent, 'init', '-b', 'main'); git(parent, 'config', 'user.name', 'Fixture'); git(parent, 'config', 'user.email', 'fixture@example.invalid');
  git(parent, '-c', 'protocol.file.allow=always', 'submodule', 'add', upstream, 'mocks/producer');
  git(parent, 'commit', '-am', 'Add submodule');
  const source = path.join(parent, 'mocks/producer');
  const tree = path.join(f.directory, 'producer');
  git(source, 'worktree', 'add', '-b', 'sample', tree);
  const commit = git(tree, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(f.directory, 'sample.md'), '---\nrepos: [parent/mocks/producer]\n---\n\n# Sample\n');
  archiveTask(f);
  assert.equal(fs.existsSync(tree), false);
  restoreTask(f);
  assert.equal(git(tree, 'rev-parse', 'HEAD'), commit);
});
