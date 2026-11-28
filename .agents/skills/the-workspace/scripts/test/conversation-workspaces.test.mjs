import './scratch.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createConversationWorkspace, readConversationWorkspace, attachConversationRepository } from '../lib/conversation-workspaces.js';
import { archiveTask, restoreTask } from '../lib/archive.js';
import { removeTaskSpace } from '../lib/remove.js';
import { inspectTaskSpace } from '../lib/doctor.js';
import { WORKSPACE_ROOT } from '../lib/paths.js';
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } }).trim();
function fixture(t) {
  const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'conversation-worktrees-'));
  const tasksDir = path.join(workspaceRoot, 'tasks'), reposDir = path.join(workspaceRoot, 'repos');
  const directory = path.join(tasksDir, 'example'), source = path.join(reposDir, 'repo');
  fs.mkdirSync(directory, { recursive: true }); fs.mkdirSync(source, { recursive: true });
  git(source, 'init', '-b', 'main'); git(source, 'config', 'user.name', 'Test'); git(source, 'config', 'user.email', 'test@example.invalid');
  fs.writeFileSync(path.join(source, 'file'), 'one'); git(source, 'add', '.'); git(source, 'commit', '-m', 'first');
  git(source, 'worktree', 'add', '-b', 'example', path.join(directory, 'repo'));
  fs.writeFileSync(path.join(directory, 'example.md'), '---\nrepos: [repo]\n---\n# Example\n\n## Goal\n\nTest.\n');
  t.after(() => fs.rmSync(workspaceRoot, { recursive: true, force: true }));
  return { task: 'example', tasksDir, reposDir, workspaceRoot, directory, source };
}
test('isolated workspaces inherit the nearest repository and survive archive and restore', (t) => {
  const f = fixture(t);
  assert.equal(createConversationWorkspace({ ...f, id: 'first' }).parent, null);
  assert.equal(createConversationWorkspace({ ...f, id: 'first' }).parent, null);
  const first = attachConversationRepository({ ...f, id: 'first', repository: 'repo' });
  fs.writeFileSync(path.join(first.path, 'file'), 'two'); git(first.path, 'commit', '-am', 'second');
  createConversationWorkspace({ ...f, id: 'child', parent: 'first' });
  const child = attachConversationRepository({ ...f, id: 'child', repository: 'repo' });
  assert.equal(fs.readFileSync(path.join(child.path, 'file'), 'utf8'), 'two');
  assert.equal(child.source, first.path);
  assert.equal(attachConversationRepository({ ...f, id: 'child', repository: 'repo' }).existing, true);
  archiveTask(f); restoreTask(f);
  assert.equal(readConversationWorkspace({ ...f, id: 'child' }).parent, 'first');
  assert.equal(fs.readFileSync(path.join(child.path, 'file'), 'utf8'), 'two');
  assert.equal(attachConversationRepository({ ...f, id: 'child', repository: 'repo' }).existing, true);
});
test('dirty source and conflicting repository identities stop creation', (t) => {
  const f = fixture(t); createConversationWorkspace({ ...f, id: 'first' });
  fs.writeFileSync(path.join(f.directory, 'repo', 'untracked'), 'draft');
  assert.throws(() => attachConversationRepository({ ...f, id: 'first', repository: 'repo' }), /uncommitted/);
  assert.equal(fs.existsSync(path.join(f.directory, 'worktrees/first/repo')), false);
  assert.throws(() => createConversationWorkspace({ ...f, id: '../outside' }), /Invalid/);
});
test('explicit HEAD snapshot preserves dirty source without copying changes', (t) => {
  const f = fixture(t); createConversationWorkspace({ ...f, id: 'snapshot' });
  const main = path.join(f.directory, 'repo');
  const head = git(main, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(main, 'file'), 'in progress');
  fs.writeFileSync(path.join(main, 'untracked'), 'draft');
  const result = attachConversationRepository({ ...f, id: 'snapshot', repository: 'repo', allowDirtyHead: true });
  assert.equal(result.commit, head); assert.equal(result.sourceDirty, true);
  assert.equal(git(result.path, 'rev-parse', 'HEAD'), head);
  assert.equal(fs.readFileSync(path.join(result.path, 'file'), 'utf8'), 'one');
  assert.equal(fs.existsSync(path.join(result.path, 'untracked')), false);
  assert.equal(fs.readFileSync(path.join(main, 'file'), 'utf8'), 'in progress');
  assert.equal(fs.readFileSync(path.join(main, 'untracked'), 'utf8'), 'draft');
});
test('pending snapshot retry rejects target changes and detached branch', (t) => {
  const f = fixture(t); createConversationWorkspace({ ...f, id: 'retry' });
  const result = attachConversationRepository({ ...f, id: 'retry', repository: 'repo', allowDirtyHead: true });
  const meta = path.join(f.directory, 'worktrees/retry/.workspace-space.json');
  const record = JSON.parse(fs.readFileSync(meta, 'utf8')); record.repositories.repo.state = 'pending';
  fs.writeFileSync(meta, JSON.stringify(record));
  assert.throws(() => attachConversationRepository({ ...f, id: 'retry', repository: 'repo' }), /policy differs/);
  fs.writeFileSync(path.join(result.path, 'file'), 'changed');
  assert.throws(() => attachConversationRepository({ ...f, id: 'retry', repository: 'repo', allowDirtyHead: true }), /target worktree changed/);
  git(result.path, 'checkout', '--', 'file'); git(result.path, 'checkout', '--detach');
  assert.throws(() => attachConversationRepository({ ...f, id: 'retry', repository: 'repo', allowDirtyHead: true }), /does not match/);
});
test('pending retry cannot change its snapshot policy', (t) => {
  const f = fixture(t); createConversationWorkspace({ ...f, id: 'retry' });
  const result = attachConversationRepository({ ...f, id: 'retry', repository: 'repo' });
  const meta = path.join(f.directory, 'worktrees/retry/.workspace-space.json');
  const record = JSON.parse(fs.readFileSync(meta, 'utf8')); record.repositories.repo.state = 'pending';
  fs.writeFileSync(meta, JSON.stringify(record));
  git(f.source, 'worktree', 'remove', result.path); git(f.source, 'branch', '-D', result.branch);
  assert.throws(() => attachConversationRepository({ ...f, id: 'retry', repository: 'repo', allowDirtyHead: true }), /policy differs/);
});
test('pending retries retain the original dirty observation and reject changed source HEAD', (t) => {
  const f = fixture(t); createConversationWorkspace({ ...f, id: 'retry' });
  const main = path.join(f.directory, 'repo'); fs.writeFileSync(path.join(main, 'file'), 'draft');
  const result = attachConversationRepository({ ...f, id: 'retry', repository: 'repo', allowDirtyHead: true });
  const meta = path.join(f.directory, 'worktrees/retry/.workspace-space.json');
  const record = JSON.parse(fs.readFileSync(meta, 'utf8')); record.repositories.repo.state = 'pending';
  fs.writeFileSync(meta, JSON.stringify(record)); git(main, 'checkout', '--', 'file');
  assert.equal(attachConversationRepository({ ...f, id: 'retry', repository: 'repo', allowDirtyHead: true }).sourceDirty, true);
  record.repositories.repo.state = 'pending'; fs.writeFileSync(meta, JSON.stringify(record));
  fs.writeFileSync(path.join(main, 'file'), 'new commit'); git(main, 'commit', '-am', 'new');
  assert.throws(() => attachConversationRepository({ ...f, id: 'retry', repository: 'repo', allowDirtyHead: true }), /source changed/);
});
test('snapshot flag accepts only booleans', (t) => {
  const f = fixture(t); createConversationWorkspace({ ...f, id: 'retry' });
  assert.throws(() => attachConversationRepository({ ...f, id: 'retry', repository: 'repo', allowDirtyHead: 'false' }), /boolean/);
});
test('detects changes to target made during checkout setup', (t) => {
  const f = fixture(t); createConversationWorkspace({ ...f, id: 'race' });
  const hook = path.join(f.source, '.git/hooks/post-checkout');
  fs.writeFileSync(hook, '#!/bin/sh\nprintf race > file\n', { mode: 0o755 });
  assert.throws(() => attachConversationRepository({ ...f, id: 'race', repository: 'repo', allowDirtyHead: true }), /target worktree changed/);
  const meta = readConversationWorkspace({ ...f, id: 'race' });
  assert.equal(meta.repositories.repo.state, 'pending');
  assert.equal(fs.readFileSync(path.join(meta.directory, 'repo/file'), 'utf8'), 'race');
});
test('creating a missing task worktree requires the explicit local base and adds it to the briefing', (t) => {
  const f = fixture(t);
  git(f.source, 'worktree', 'remove', path.join(f.directory, 'repo'));
  git(f.source, 'branch', '-D', 'example');
  fs.writeFileSync(path.join(f.directory, 'example.md'), '---\n---\n# Example\n\n## Goal\n\nTest.\n');
  fs.symlinkSync(path.join(WORKSPACE_ROOT, '.agents'), path.join(f.workspaceRoot, '.agents'));
  createConversationWorkspace({ ...f, id: 'first' });
  assert.throws(() => attachConversationRepository({ ...f, id: 'first', repository: 'repo' }), /no origin/);
  const result = attachConversationRepository({ ...f, id: 'first', repository: 'repo', from: 'refs/heads/main' });
  assert.equal(fs.readFileSync(path.join(result.path, 'file'), 'utf8'), 'one');
  assert.match(fs.readFileSync(path.join(f.directory, 'example.md'), 'utf8'), /repo/);
});
test('task workspace lock prevents concurrent lifecycle writes and doctor reports broken ancestry', (t) => {
  const f = fixture(t); createConversationWorkspace({ ...f, id: 'first' });
  const lock = path.join(f.workspaceRoot, '.the-workspace/workspace-locks/example.lock');
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid }));
  assert.throws(() => createConversationWorkspace({ ...f, id: 'second' }), /another process/);
  assert.throws(() => archiveTask(f), /another process/);
  assert.throws(() => removeTaskSpace(f), /another process/);
  fs.unlinkSync(lock);
  fs.writeFileSync(path.join(f.directory, 'worktrees/first/.workspace-space.json'), JSON.stringify({ version: 1, task: f.task, id: 'first', parent: 'missing' }));
  assert.ok(inspectTaskSpace(f.task, { tasksDir: f.tasksDir }).findings.some((finding) => finding.severity === 'fail' && finding.label === 'conversation workspace'));
});
test('CLI creates and reuses workspace repositories through the shared implementation', (t) => {
  const f = fixture(t);
  const cli = path.join(WORKSPACE_ROOT, '.agents/skills/the-workspace/scripts/task.mjs');
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: { ...process.env, THE_WORKSPACE_TASKS_DIR: f.tasksDir, THE_WORKSPACE_REPOS_DIR: f.reposDir } });
  const created = run('space-create', f.task, '--space', 'discussion', '--json');
  assert.equal(created.status, 0, created.stderr);
  const added = run('space-add', f.task, '--space', 'discussion', '--repo', 'repo', '--json');
  assert.equal(added.status, 0, added.stderr);
  const repeated = run('space-add', f.task, '--space', 'discussion', '--repo', 'repo', '--json');
  assert.equal(repeated.status, 0, repeated.stderr);
  assert.equal(JSON.parse(repeated.stdout).existing, true);
});
test('missing recorded worktrees are reported instead of silently recreated', (t) => {
  const f = fixture(t); createConversationWorkspace({ ...f, id: 'first' });
  const checkout = attachConversationRepository({ ...f, id: 'first', repository: 'repo' });
  git(f.source, 'worktree', 'remove', checkout.path);
  assert.throws(() => attachConversationRepository({ ...f, id: 'first', repository: 'repo' }), /worktree is missing/);
  assert.ok(inspectTaskSpace(f.task, { tasksDir: f.tasksDir }).findings.some((finding) => finding.label === 'conversation workspace' && finding.severity === 'fail'));
});

test('source changes in ignored submodules still block new worktrees', (t) => {
  const f = fixture(t);
  const sub = path.join(f.workspaceRoot, 'submodule'); fs.mkdirSync(sub);
  git(sub, 'init', '-b', 'main'); git(sub, 'config', 'user.name', 'Test'); git(sub, 'config', 'user.email', 'test@example.invalid');
  fs.writeFileSync(path.join(sub, 'file'), 'clean'); git(sub, 'add', '.'); git(sub, 'commit', '-m', 'sub');
  git(f.source, '-c', 'protocol.file.allow=always', 'submodule', 'add', sub, 'sub');
  git(f.source, 'commit', '-am', 'add submodule');
  const main = path.join(f.directory, 'repo');
  git(main, 'merge', '--ff-only', 'main');
  git(main, '-c', 'protocol.file.allow=always', 'submodule', 'update', '--init');
  git(main, 'config', 'submodule.sub.ignore', 'all');
  fs.writeFileSync(path.join(main, 'sub/file'), 'dirty');
  createConversationWorkspace({ ...f, id: 'first' });
  assert.throws(() => attachConversationRepository({ ...f, id: 'first', repository: 'repo' }), /uncommitted/);
});
