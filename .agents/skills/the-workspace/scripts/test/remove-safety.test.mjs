import { codeWorkspacePath, scratchDir, workDir } from './scratch.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { WorkSpaceError } from '../lib/errors.js';
import { removeWorktree } from '../lib/git.js';
import { removeTaskSpace } from '../lib/remove.js';
import { listWorktreeRepoDirs } from '../lib/worktrees.js';

const cliPath = fileURLToPath(new URL('../task.mjs', import.meta.url));
let fixtureNumber = 0;

function git(cwd, args) {
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
  };
  delete env.GIT_DIR;
  delete env.GIT_COMMON_DIR;
  delete env.GIT_WORK_TREE;
  return execFileSync('git', args, {
    cwd,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trimEnd();
}

function createRepo(source) {
  fs.mkdirSync(source, { recursive: true });
  git(source, ['init', '-b', 'main']);
  git(source, ['config', 'user.name', 'Removal safety test']);
  git(source, ['config', 'user.email', 'remove-safety@example.invalid']);
  git(source, ['config', 'commit.gpgsign', 'false']);
  git(source, ['config', 'core.hooksPath', '/dev/null']);
  fs.writeFileSync(path.join(source, 'tracked.txt'), 'committed content\n');
  fs.writeFileSync(path.join(source, '.gitignore'), '.env\nnode_modules\n');
  git(source, ['add', '.']);
  git(source, ['commit', '-m', 'Initial fixture']);
}

function fixture(t, names = ['repo']) {
  const root = fs.mkdtempSync(path.join(scratchDir, 'remove-safety-'));
  const task = `zz-remove-safety-${++fixtureNumber}`;
  const taskDir = path.join(workDir, task);
  fs.mkdirSync(taskDir);
  const briefing = path.join(taskDir, `${task}.md`);
  const material = path.join(taskDir, 'attachments', 'notes.txt');
  fs.mkdirSync(path.dirname(material));
  fs.writeFileSync(briefing, 'Keep this task briefing\n');
  fs.writeFileSync(material, 'Keep these task materials\n');

  const repos = names.map((name) => {
    const source = path.join(root, name);
    const tree = path.join(taskDir, name);
    createRepo(source);
    git(source, ['worktree', 'add', '-b', task, tree]);
    return { source, tree };
  });
  const workspace = JSON.stringify({ folders: [{ path: '.' }, { path: `./tasks/${task}` }] });
  fs.writeFileSync(codeWorkspacePath, workspace);
  t.after(() => {
    fs.rmSync(taskDir, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, task, taskDir, briefing, material, repos, workspace };
}

function assertTaskPreserved(f) {
  assert.equal(fs.readFileSync(f.briefing, 'utf8'), 'Keep this task briefing\n');
  assert.equal(fs.readFileSync(f.material, 'utf8'), 'Keep these task materials\n');
  assert.equal(fs.readFileSync(codeWorkspacePath, 'utf8'), f.workspace);
  for (const { source, tree } of f.repos) {
    assert.ok(fs.existsSync(tree), `worktree preserved: ${tree}`);
    assert.ok(git(source, ['worktree', 'list', '--porcelain']).includes(`worktree ${tree}\n`));
  }
}

function assertRemovalRefused(f) {
  assert.throws(() => removeTaskSpace({ task: f.task }), (error) => {
    assert.ok(error instanceof WorkSpaceError);
    assert.equal(error.exitCode, 1);
    return true;
  });
  assertTaskPreserved(f);
}

for (const staged of [false, true]) {
  test(`removal preserves ${staged ? 'staged' : 'unstaged'} tracked modifications`, (t) => {
    const f = fixture(t);
    const tree = f.repos[0].tree;
    const tracked = path.join(tree, 'tracked.txt');
    fs.writeFileSync(tracked, 'uncommitted user changes\n');
    if (staged) {
      git(tree, ['add', 'tracked.txt']);
    }

    assertRemovalRefused(f);
    assert.equal(fs.readFileSync(tracked, 'utf8'), 'uncommitted user changes\n');
    assert.match(git(tree, ['status', '--porcelain']), staged ? /^M / : /^ M/);
  });
}

test('removal preserves untracked files even when status hides them by default', (t) => {
  const f = fixture(t);
  const { source, tree } = f.repos[0];
  git(source, ['config', 'status.showUntrackedFiles', 'no']);
  const untracked = path.join(tree, 'drafts', 'user-notes.txt');
  fs.mkdirSync(path.dirname(untracked));
  fs.writeFileSync(untracked, 'untracked user notes\n');

  assertRemovalRefused(f);
  assert.equal(fs.readFileSync(untracked, 'utf8'), 'untracked user notes\n');
});

test('a dirty later worktree leaves every earlier clean worktree intact', (t) => {
  const f = fixture(t, ['a-repo', 'z-repo']);
  const [earlier, later] = listWorktreeRepoDirs(f.taskDir);
  const tracked = path.join(later, 'tracked.txt');
  fs.writeFileSync(tracked, 'changes in the later worktree\n');

  assertRemovalRefused(f);
  assert.equal(fs.readFileSync(path.join(earlier, 'tracked.txt'), 'utf8'), 'committed content\n');
  assert.equal(fs.readFileSync(tracked, 'utf8'), 'changes in the later worktree\n');
});

test('clean removal removes worktrees, task materials and the workspace entry, but keeps branches', (t) => {
  const f = fixture(t, ['a-repo', 'z-repo']);

  removeTaskSpace({ task: f.task });

  assert.equal(fs.existsSync(f.taskDir), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(codeWorkspacePath, 'utf8')).folders, [{ path: '.' }]);
  for (const { source, tree } of f.repos) {
    assert.equal(fs.existsSync(tree), false);
    assert.ok(!git(source, ['worktree', 'list', '--porcelain']).includes(`worktree ${tree}\n`));
    assert.equal(git(source, ['branch', '--show-current']), 'main');
    assert.equal(git(source, ['status', '--porcelain']), '');
    git(source, ['show-ref', '--verify', `refs/heads/${f.task}`]);
  }
});

test('clean removal accepts ignored generated files and does not follow node_modules symlinks', (t) => {
  const f = fixture(t);
  const tree = f.repos[0].tree;
  const dependencies = path.join(f.root, 'dependencies');
  fs.mkdirSync(dependencies);
  fs.writeFileSync(path.join(dependencies, 'package.txt'), 'shared dependency\n');
  fs.writeFileSync(path.join(tree, '.env'), 'GENERATED_FIXTURE=true\n');
  fs.symlinkSync(dependencies, path.join(tree, 'node_modules'), 'dir');

  removeTaskSpace({ task: f.task });

  assert.equal(fs.existsSync(f.taskDir), false);
  assert.equal(fs.readFileSync(path.join(dependencies, 'package.txt'), 'utf8'), 'shared dependency\n');
});

test('a malformed later git pointer cannot delete an earlier worktree or task materials', (t) => {
  const f = fixture(t, ['a-repo', 'z-repo']);
  const later = listWorktreeRepoDirs(f.taskDir).at(-1);
  const gitEntry = path.join(later, '.git');
  const invalid = `gitdir: ${path.join(f.root, 'missing-git-directory')}\n`;
  fs.writeFileSync(gitEntry, invalid);

  assertRemovalRefused(f);
  assert.equal(fs.readFileSync(gitEntry, 'utf8'), invalid);
});

test('a broken git-entry symlink is refused rather than mistaken for task materials', (t) => {
  const f = fixture(t);
  const gitEntry = path.join(f.repos[0].tree, '.git');
  fs.unlinkSync(gitEntry);
  fs.symlinkSync(path.join(f.root, 'missing-git-entry'), gitEntry);

  assertRemovalRefused(f);
  assert.ok(fs.lstatSync(gitEntry).isSymbolicLink());
});

test('a locked later worktree prevents all task removal', (t) => {
  const f = fixture(t, ['a-repo', 'z-repo']);
  const later = listWorktreeRepoDirs(f.taskDir).at(-1);
  const { source } = f.repos.find(({ tree }) => tree === later);
  git(source, ['worktree', 'lock', '--reason', 'User is keeping this tree', later]);

  assertRemovalRefused(f);
});

test('a later worktree whose status cannot be inspected leaves the whole task intact', (t) => {
  const f = fixture(t, ['a-repo', 'z-repo']);
  const later = listWorktreeRepoDirs(f.taskDir).at(-1);
  const index = path.resolve(later, git(later, ['rev-parse', '--git-path', 'index']));
  fs.writeFileSync(index, 'invalid index contents\n');

  assertRemovalRefused(f);
  assert.equal(fs.readFileSync(index, 'utf8'), 'invalid index contents\n');
});

test('a real git removal refusal propagates without filesystem cleanup of the task', (t) => {
  const f = fixture(t);
  const { source, tree } = f.repos[0];
  const submoduleSource = path.join(f.root, 'submodule-source');
  createRepo(submoduleSource);
  git(source, ['-c', 'protocol.file.allow=always', 'submodule', 'add', submoduleSource, 'dependency']);
  git(source, ['commit', '-am', 'Add fixture submodule']);
  git(tree, ['merge', '--ff-only', 'main']);
  git(tree, ['-c', 'protocol.file.allow=always', 'submodule', 'update', '--init']);
  assert.equal(git(tree, ['status', '--porcelain', '--untracked-files=all']), '');

  assertRemovalRefused(f);
  assert.equal(fs.readFileSync(path.join(tree, 'dependency', 'tracked.txt'), 'utf8'), 'committed content\n');
});

test('dry-run checks cleanliness and preserves clean worktrees and task materials', (t) => {
  const f = fixture(t);

  removeTaskSpace({ task: f.task, dryRun: true });
  assertTaskPreserved(f);

  fs.writeFileSync(path.join(f.repos[0].tree, 'untracked.txt'), 'user changes\n');
  assert.throws(() => removeTaskSpace({ task: f.task, dryRun: true }), WorkSpaceError);
  assertTaskPreserved(f);
});

test('only the internal rollback mode can remove newly copied untracked artifacts', (t) => {
  const f = fixture(t);
  const tree = f.repos[0].tree;
  fs.writeFileSync(path.join(tree, 'copied-artifact.txt'), 'failed create artifact\n');

  assert.throws(() => removeWorktree(tree), WorkSpaceError);
  assert.ok(fs.existsSync(tree));
  removeWorktree(tree, { rollback: true });
  assert.equal(fs.existsSync(tree), false);
  assert.ok(fs.existsSync(f.briefing));
});

test('direct removal of a missing worktree fails instead of reporting success', (t) => {
  const f = fixture(t);

  assert.throws(() => removeWorktree(path.join(f.taskDir, 'missing-repo')), WorkSpaceError);
  assertTaskPreserved(f);
});

test('the CLI reports the process error convention and preserves a dirty task', (t) => {
  const f = fixture(t);
  const untracked = path.join(f.repos[0].tree, 'untracked.txt');
  fs.writeFileSync(untracked, 'user notes\n');

  const result = spawnSync(process.execPath, [cliPath, 'remove', f.task], {
    env: process.env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.equal(fs.readFileSync(untracked, 'utf8'), 'user notes\n');
  assertTaskPreserved(f);
});
