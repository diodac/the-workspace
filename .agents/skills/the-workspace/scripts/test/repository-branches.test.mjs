import './scratch.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { codeWorkspacePath, scratchDir, workDir } from './scratch.mjs';
import { renderTaskBriefing } from '../lib/briefing.js';
import { readWorkspace } from '../lib/catalog.js';
import { inspectTaskSpace } from '../lib/doctor.js';
import { readRepositoryStates } from '../lib/repository-state.js';

function git(cwd, args) {
  return execFileSync('git', args, {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  }).trim();
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(scratchDir, 'repository-branches-'));
  const task = path.basename(root).toLowerCase();
  const taskDir = path.join(workDir, task);
  const reposDir = path.join(root, 'repos');
  const seed = path.join(root, 'seed');
  fs.mkdirSync(taskDir);
  fs.mkdirSync(reposDir);
  fs.mkdirSync(seed);
  git(seed, ['init', '-b', 'main']);
  git(seed, ['-c', 'user.name=Workspace test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '--allow-empty', '-m', 'Fixture']);
  for (const name of ['repo-a', 'repo-b', 'new-default', 'new-explicit']) {
    git(root, ['clone', seed, path.join(reposDir, name)]);
  }
  for (const [name, branch] of [['repo-a', 'phase-a'], ['repo-b', 'phase-b']]) {
    git(path.join(reposDir, name), ['worktree', 'add', '-b', branch, path.join(taskDir, name), 'main']);
  }
  const content = renderTaskBriefing(task, {
    title: 'Independent repositories', repos: ['repo-a', 'repo-b'],
    goal: 'Keep repository branches independent.', acceptanceCriteria: '- [x] Ready.',
    outOfScope: 'No remote changes.', references: 'Local fixture.',
  }).replace(/^---\n/, '---\nbranch: obsolete-workspace-branch\n');
  fs.writeFileSync(path.join(taskDir, `${task}.md`), content);
  fs.writeFileSync(path.join(taskDir, 'AGENTS.md'), '# Fixture\n');
  fs.writeFileSync(codeWorkspacePath, JSON.stringify({ folders: [{ path: `./tasks/${task}` }] }));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  t.after(() => fs.rmSync(taskDir, { recursive: true, force: true }));
  return { task, taskDir, reposDir };
}

test('doctor accepts different repository branches and catalog reads changes from Git', async (t) => {
  const f = fixture(t);
  assert.deepEqual(inspectTaskSpace(f.task).findings.filter((finding) => finding.severity === 'fail'), []);
  const before = await readWorkspace(f.task);
  assert.equal('branch' in before, false);
  assert.deepEqual(before.repositories.map((repo) => [repo.name, repo.branch]), [['repo-a', 'phase-a'], ['repo-b', 'phase-b']]);
  git(path.join(f.taskDir, 'repo-b'), ['switch', '-c', 'next-slice']);
  const after = await readWorkspace(f.task);
  assert.equal(after.repositories.find((repo) => repo.name === 'repo-b').branch, 'next-slice');
  assert.deepEqual(inspectTaskSpace(f.task).findings.filter((finding) => finding.severity === 'fail'), []);
});

test('CLI add accepts mixed existing branches and chooses only the new repository branch', (t) => {
  const f = fixture(t);
  const cli = fileURLToPath(new URL('../task.mjs', import.meta.url));
  for (const [repo, branch] of [['new-default', f.task], ['new-explicit', 'review-slice']]) {
    const args = [cli, 'add', f.task, '--repo', repo];
    if (repo === 'new-explicit') args.push('--branch', branch);
    const result = spawnSync(process.execPath, args, {
      encoding: 'utf8', env: { ...process.env, WORK_SPACE_REPOS_DIR: f.reposDir },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(git(path.join(f.taskDir, repo), ['branch', '--show-current']), branch);
    assert.equal(git(path.join(f.taskDir, 'repo-a'), ['branch', '--show-current']), 'phase-a');
    assert.equal(git(path.join(f.taskDir, 'repo-b'), ['branch', '--show-current']), 'phase-b');
  }
});

test('repository snapshots distinguish detached HEAD, unborn branches and broken Git metadata', async (t) => {
  const f = fixture(t);
  git(path.join(f.taskDir, 'repo-a'), ['checkout', '--detach', 'HEAD']);
  git(f.taskDir, ['init', '-b', 'unborn', path.join(f.taskDir, 'empty-repo')]);
  fs.mkdirSync(path.join(f.taskDir, 'broken-repo'));
  fs.writeFileSync(path.join(f.taskDir, 'broken-repo/.git'), 'gitdir: /missing/workspace-test-repository\n');
  const snapshots = await readRepositoryStates(f.taskDir);
  const detached = snapshots.find((repo) => repo.name === 'repo-a');
  assert.equal(detached.detached, true);
  assert.equal(detached.branch, null);
  assert.match(detached.head, /^[0-9a-f]+$/);
  assert.equal(snapshots.find((repo) => repo.name === 'empty-repo').branch, 'unborn');
  assert.ok(snapshots.find((repo) => repo.name === 'broken-repo').error);
  assert.equal(snapshots.find((repo) => repo.name === 'repo-b').branch, 'phase-b');
});
