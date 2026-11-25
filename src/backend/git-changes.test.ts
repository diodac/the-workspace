import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createGitChanges } from './git-changes';

test('isolates checkouts, partial staging, and untracked files by task and worktree', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'changes-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, 'tasks/example');
  const repo = join(directory, 'repo');
  const twin = join(directory, 'worktrees/review/repo');
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  for (const path of [repo, join(directory, 'clean'), join(directory, 'tasks/child/repo')]) {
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
  const api = createGitChanges({ listTasks: async () => ({ root, tasks: [] }), readTask: async () => ({ directory, id: 'example', title: 'Example', archived: false, tags: [], error: null, markdown: '' }) });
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
