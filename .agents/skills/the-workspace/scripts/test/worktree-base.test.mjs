import './scratch.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { scratchDir, workDir } from './scratch.mjs';

const cli = fileURLToPath(new URL('../task.mjs', import.meta.url));
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };

function git(cwd, ...args) {
  return execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {
    cwd, encoding: 'utf8', stdio: 'pipe', env: gitEnv,
  }).trim();
}

function commit(repo, message) {
  git(repo, '-c', 'user.name=Workspace test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', message);
  return git(repo, 'rev-parse', 'HEAD');
}

function fixture(t, command = 'add', defaultBranch = 'main') {
  const root = fs.mkdtempSync(path.join(scratchDir, 'worktree-base-'));
  const task = path.basename(root).toLowerCase();
  const taskDir = path.join(workDir, task);
  const repos = path.join(root, 'repos');
  const remote = path.join(root, 'remote.git');
  const seed = path.join(root, 'seed');
  const local = path.join(repos, 'example');
  const tree = path.join(taskDir, 'example');
  fs.mkdirSync(seed); fs.mkdirSync(repos);
  git(root, 'init', '--bare', `--initial-branch=${defaultBranch}`, remote);
  git(seed, 'init', '-b', defaultBranch);
  const base = commit(seed, 'Initial');
  git(seed, 'remote', 'add', 'origin', remote);
  git(seed, 'push', '-u', 'origin', defaultBranch);
  git(root, 'clone', remote, local);
  const run = (operation, ...args) => spawnSync(process.execPath, [cli, operation, task, ...args], {
    encoding: 'utf8', env: { ...gitEnv, WORK_SPACE_REPOS_DIR: repos },
  });
  const invoke = (...args) => run(command, ...(command === 'create' ? ['--goal', 'Verify worktree base selection.'] : []), '--repo', 'example', ...args);
  t.after(() => {
    fs.rmSync(taskDir, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  });
  if (command === 'add') {
    const result = run('create', '--goal', 'Verify worktree base selection.');
    assert.equal(result.status, 0, result.stderr);
  }
  return { root, task, taskDir, remote, seed, local, tree, base, invoke, run };
}

for (const command of ['create', 'add']) {
  test(`${command} creates a worktree from an explicit local main without origin`, (t) => {
    const f = fixture(t, command);
    git(f.local, 'remote', 'remove', 'origin');
    const localTip = commit(f.local, 'Local application work');
    const result = f.invoke('--from', 'refs/heads/main');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(git(f.tree, 'rev-parse', 'HEAD'), localTip);
    assert.equal(git(f.tree, 'branch', '--show-current'), f.task);
    assert.equal(git(f.local, 'branch', '--show-current'), 'main');
    assert.equal(git(f.local, 'remote'), '');
  });

  test(`${command} resumes an explicitly selected local branch without origin`, (t) => {
    const f = fixture(t, command);
    git(f.local, 'remote', 'remove', 'origin');
    git(f.local, 'branch', f.task, f.base);
    const result = f.invoke('--use-existing-branch');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(git(f.tree, 'rev-parse', 'HEAD'), f.base);
    assert.equal(git(f.tree, 'branch', '--show-current'), f.task);
    assert.equal(git(f.local, 'remote'), '');
  });

  test(`${command} never infers a local base when origin is absent`, (t) => {
    const f = fixture(t, command);
    git(f.local, 'remote', 'remove', 'origin');
    for (const options of [[], ['--from', 'main']]) {
      const result = f.invoke(...options);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /no origin.*--from refs\/heads/);
      assert.equal(fs.existsSync(f.tree), false);
      assert.equal(git(f.local, 'show-ref', '--heads').includes(`refs/heads/${f.task}`), false);
    }
  });

  test(`${command} does not bypass an unreachable configured origin for local choices`, (t) => {
    const f = fixture(t, command);
    git(f.local, 'branch', f.task, f.base);
    git(f.local, 'remote', 'set-url', 'origin', path.join(f.root, 'missing-remote.git'));
    for (const options of [['--from', 'refs/heads/main'], ['--use-existing-branch']]) {
      const result = f.invoke(...options);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /fetch.*failed/);
      assert.equal(fs.existsSync(f.tree), false);
      assert.equal(git(f.local, 'rev-parse', f.task), f.base);
    }
  });

  for (const defaultBranch of ['master', 'main']) {
    test(`${command} starts from latest remote ${defaultBranch} and preserves unpublished local commits`, (t) => {
      const f = fixture(t, command, defaultBranch);
      const localTip = commit(f.local, 'Unpublished local work');
      const remoteTip = commit(f.seed, 'New remote default tip');
      git(f.seed, 'push', 'origin', defaultBranch);
      assert.equal(git(f.local, 'rev-parse', `origin/${defaultBranch}`), f.base);
      const result = f.invoke();
      assert.equal(result.status, 0, result.stderr);
      assert.equal(git(f.tree, 'rev-parse', 'HEAD'), remoteTip);
      assert.equal(git(f.local, 'rev-parse', defaultBranch), localTip);
      assert.equal(git(f.local, 'branch', '--show-current'), defaultBranch);
    });
  }

  for (const source of ['release', 'origin/release']) {
    test(`${command} --from ${source} uses its latest remote tip instead of a stale local branch`, (t) => {
      const f = fixture(t, command);
      git(f.seed, 'switch', '-c', 'release');
      git(f.seed, 'push', 'origin', 'release');
      git(f.local, 'branch', 'release', f.base);
      const remoteTip = commit(f.seed, 'New remote source tip');
      git(f.seed, 'push', 'origin', 'release');
      const result = f.invoke('--from', source);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(git(f.tree, 'rev-parse', 'HEAD'), remoteTip);
      assert.equal(git(f.local, 'rev-parse', 'release'), f.base);
    });
  }

  test(`${command} refuses to reuse a local destination branch implicitly`, (t) => {
    const f = fixture(t, command);
    git(f.local, 'branch', f.task, f.base);
    const result = f.invoke();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /already exists locally.*--use-existing-branch/);
    assert.equal(fs.existsSync(f.tree), false);
    assert.equal(git(f.local, 'rev-parse', f.task), f.base);
  });

  test(`${command} refuses to choose a remote task branch as its implicit base`, (t) => {
    const f = fixture(t, command);
    git(f.seed, 'switch', '-c', f.task);
    const taskTip = commit(f.seed, 'Existing remote task work');
    git(f.seed, 'push', 'origin', f.task);
    const result = f.invoke();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /already exists on origin/);
    assert.equal(fs.existsSync(f.tree), false);
    assert.equal(git(f.local, 'rev-parse', `origin/${f.task}`), taskTip);
    assert.equal(git(f.local, 'show-ref', '--heads').includes(`refs/heads/${f.task}`), false);
  });

  test(`${command} --use-existing-branch explicitly resumes a local branch without moving it`, (t) => {
    const f = fixture(t, command);
    git(f.local, 'branch', f.task, f.base);
    commit(f.seed, 'Remote moves ahead');
    git(f.seed, 'push', 'origin', 'main');
    const result = f.invoke('--use-existing-branch');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(git(f.tree, 'rev-parse', 'HEAD'), f.base);
  });

  test(`${command} stops when fetch fails and creates no worktree`, (t) => {
    const f = fixture(t, command);
    git(f.local, 'remote', 'set-url', 'origin', path.join(f.root, 'missing.git'));
    const result = f.invoke();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /git fetch .*failed/);
    assert.equal(fs.existsSync(f.tree), false);
    assert.equal(git(f.local, 'rev-parse', 'HEAD'), f.base);
  });
}

for (const source of ['local', 'refs/heads/local', 'sha', 'refs/tags/snapshot']) {
  test(`add handles explicit source ${source} without silently falling back to a local branch`, (t) => {
    const f = fixture(t);
    git(f.local, 'branch', 'local', f.base);
    git(f.local, 'tag', 'snapshot', f.base);
    commit(f.seed, 'Remote moves ahead');
    git(f.seed, 'push', 'origin', 'main');
    const result = f.invoke('--from', source === 'sha' ? f.base : source);
    if (source === 'local') {
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /not found on origin.*refs\/heads/);
      assert.equal(fs.existsSync(f.tree), false);
    } else {
      assert.equal(result.status, 0, result.stderr);
      assert.equal(git(f.tree, 'rev-parse', 'HEAD'), f.base);
    }
  });
}

test('create routes --use-existing-branch to add for a task that already has a briefing', (t) => {
  const f = fixture(t);
  git(f.local, 'branch', 'resume', f.base);
  const result = f.run('create', '--repo', 'example', '--branch', 'resume', '--use-existing-branch', '--goal', 'Resume development from the existing branch.');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git(f.tree, 'branch', '--show-current'), 'resume');
});

test('add follows the current remote default when cached origin/HEAD still points at main', (t) => {
  const f = fixture(t);
  git(f.seed, 'switch', '-c', 'master');
  const tip = commit(f.seed, 'New remote default');
  git(f.seed, 'push', 'origin', 'master');
  git(f.remote, 'symbolic-ref', 'HEAD', 'refs/heads/master');
  assert.equal(git(f.local, 'symbolic-ref', 'refs/remotes/origin/HEAD'), 'refs/remotes/origin/main');
  const result = f.invoke();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git(f.tree, 'rev-parse', 'HEAD'), tip);
});

test('add fetches a named source even with a narrow configured fetch refspec', (t) => {
  const f = fixture(t);
  git(f.local, 'config', 'remote.origin.fetch', '+refs/heads/main:refs/remotes/origin/main');
  git(f.seed, 'switch', '-c', 'release');
  const tip = commit(f.seed, 'Release tip');
  git(f.seed, 'push', 'origin', 'release');
  const result = f.invoke('--from', 'release');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git(f.tree, 'rev-parse', 'HEAD'), tip);
});

test('add refuses a deleted remote source even if its cached remote ref and local branch exist', (t) => {
  const f = fixture(t);
  git(f.seed, 'branch', 'release');
  git(f.seed, 'push', 'origin', 'release');
  git(f.local, 'fetch', 'origin');
  git(f.local, 'branch', 'release', f.base);
  git(f.seed, 'push', 'origin', '--delete', 'release');
  const result = f.invoke('--from', 'release');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /not found on origin/);
  assert.equal(fs.existsSync(f.tree), false);
});

test('dry-run leaves cached remote refs, local branches and task files unchanged', (t) => {
  const f = fixture(t);
  const files = fs.readdirSync(f.taskDir).map((name) => [name, fs.readFileSync(path.join(f.taskDir, name), 'utf8')]);
  commit(f.seed, 'New remote tip');
  git(f.seed, 'push', 'origin', 'main');
  const result = f.invoke('--dry-run');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git(f.local, 'rev-parse', 'origin/main'), f.base);
  assert.equal(git(f.local, 'show-ref', '--heads').includes(`refs/heads/${f.task}`), false);
  assert.deepEqual(fs.readdirSync(f.taskDir).map((name) => [name, fs.readFileSync(path.join(f.taskDir, name), 'utf8')]), files);
});

test('add rejects conflicting base and resume flags', (t) => {
  const f = fixture(t);
  git(f.local, 'branch', f.task);
  const result = f.invoke('--from', 'main', '--use-existing-branch');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /cannot be combined/);
  assert.equal(fs.existsSync(f.tree), false);
});
