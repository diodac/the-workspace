import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createGitChanges } from './git-changes';

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' });
const task = (id: string, directory: string, archived = false) => ({ id, directory, archived, title: id, error: null, tags: [] });

test('isolates checkouts, partial staging, and untracked files by task and worktree', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'changes-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, 'tasks/example');
  const repo = join(directory, 'repo');
  const twin = join(directory, 'worktrees/review/repo');
  for (const path of [repo, join(directory, 'clean')]) {
    await mkdir(path, { recursive: true }); git(path, 'init', '-q');
  }
  await symlink(repo, join(directory, 'link'));
  await writeFile(join(repo, 'file'), 'base\n'); git(repo, 'add', 'file');
  git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'base');
  git(repo, 'worktree', 'add', '--detach', twin, 'HEAD');
  await writeFile(join(repo, 'file'), 'index\n'); git(repo, 'add', 'file');
  await writeFile(join(repo, 'file'), 'working\n');
  await writeFile(join(twin, 'new\nfile'), 'review only');
  await symlink(root, join(twin, 'outside'));
  const example = task('example', directory);
  const api = createGitChanges({ listTasks: async () => ({ root, tasks: [example] }), readTask: async () => ({ ...example, markdown: '' }) });
  const list = await api.list(root, 'example');
  assert.deepEqual(list.map(r => r.id), ['clean', 'repo', 'worktrees/review/repo']);
  assert.deepEqual(list[1].files, [{ path: 'file', index: 'M', working: 'M' }]);
  const patch = (repo: string, path: string, side: 'index' | 'working' = 'working') => api.patch(root, 'example', { repo, path, side });
  assert.match(await patch('repo', 'file', 'index'), /-base\n\+index/);
  assert.match(await patch('repo', 'file'), /-index\n\+working/);
  assert.match(await patch(list[2].id, 'new\nfile'), /\+review only/);
  await assert.rejects(patch(list[2].id, 'outside'), /links/i);
  await assert.rejects(patch('../', 'file'), /Unknown task checkout/);
  await assert.rejects(patch('repo', '../outside'), /no longer present/);
});

test('lists and patches checkouts in active physical descendants at any depth', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'nested-changes-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const parent = task('parent', join(root, 'tasks/parent'));
  const child = task('child', join(parent.directory, 'tasks/child'));
  const grandchild = task('grandchild', join(child.directory, 'tasks/grandchild'));
  const sibling = task('sibling', join(root, 'tasks/parent-other'));
  const archived = task('archived', join(root, '.the-workspace/archive/tasks/archived'), true);
  const linked = task('linked', join(parent.directory, 'tasks/linked'));
  const tasks = [sibling, grandchild, parent, archived, child, linked];
  for (const [dir, content] of [
    [join(parent.directory, 'repo'), 'parent change'],
    [join(child.directory, 'repo'), 'child change'],
    [join(grandchild.directory, 'worktrees/review/repo'), 'grandchild change'],
    [join(sibling.directory, 'repo'), 'sibling change'],
    [join(archived.directory, 'repo'), 'archived change'],
    [join(child.directory, 'repo/tasks/not-a-task/repo'), 'not a task change'],
  ]) {
    await mkdir(dir, { recursive: true });
    git(dir, 'init', '-q');
    await writeFile(join(dir, 'file'), content);
  }
  await symlink(sibling.directory, linked.directory);
  const api = createGitChanges({ listTasks: async () => ({ root, tasks }), readTask: async (_, id) => {
    const detail = tasks.find(task => task.id === id);
    assert.ok(detail);
    return { ...detail, markdown: '' };
  } });
  const grandchildRepo = 'tasks/child/tasks/grandchild/worktrees/review/repo';
  const list = await api.list(root, parent.id);
  assert.deepEqual(list.map(repo => repo.id), ['repo', 'tasks/child/repo', grandchildRepo]);
  assert.ok(list.every(repo => repo.files.some(file => file.path === 'file')));
  assert.deepEqual((await api.list(root, child.id)).map(repo => repo.id), ['repo', 'tasks/grandchild/worktrees/review/repo']);

  const patch = (repo: string, id = parent.id) => api.patch(root, id, { repo, path: 'file', side: 'working' });
  assert.match(await patch('repo'), /\+parent change/);
  assert.match(await patch('tasks/child/repo'), /\+child change/);
  assert.match(await patch(grandchildRepo), /\+grandchild change/);
  await assert.rejects(patch('../parent-other/repo'), /Unknown task checkout/);
  await assert.rejects(patch('tasks/linked/repo'), /Unknown task checkout/);
  await assert.rejects(patch('repo', archived.id), /Invalid Git task directory/);
});
