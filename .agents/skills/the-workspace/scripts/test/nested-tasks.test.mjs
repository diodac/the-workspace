import './scratch.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import test from 'node:test';
import { workDir } from './scratch.mjs';
import { resolveTaskFromAttachment } from '../lib/briefing.js';
import { createTaskCatalog } from '../lib/catalog.js';
import { parseTaskFrontMatter } from '../lib/frontmatter.js';

const cli = new URL('../task.mjs', import.meta.url).pathname;

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(workDir, 'nested-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const tasks = path.join(root, 'tasks');
  const repos = path.join(root, 'repos');
  fs.mkdirSync(tasks);
  fs.mkdirSync(repos);
  fs.writeFileSync(path.join(root, 'AGENTS.md'), '# Hub instructions\n');
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], {
    encoding: 'utf8', env: { ...process.env, THE_WORKSPACE_TASKS_DIR: tasks, THE_WORKSPACE_REPOS_DIR: repos },
  });
  const ok = (...args) => {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const fail = (pattern, ...args) => {
    const result = run(...args);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, pattern);
  };
  const create = (id, parent) => ok('create', id, '--goal', `Work on ${id}.`, '--title', `About ${id}`, ...(parent ? ['--under', parent] : []));
  return { root, tasks, repos, run, ok, fail, create };
}

const git = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function repo(repos, relativePath = 'sample') {
  const directory = path.join(repos, relativePath);
  fs.mkdirSync(directory, { recursive: true });
  git(directory, 'init', '-b', 'main');
  git(directory, '-c', 'user.name=Pilot', '-c', 'user.email=pilot@example.invalid', 'commit', '--allow-empty', '-m', 'Test fixture');
  return directory;
}

test('CLI discovers siblings and grandchildren without copying parent instructions', async (t) => {
  const f = fixture(t);
  f.create('project');
  const project = path.join(f.tasks, 'project');
  const parentIndex = path.join(project, 'AGENTS.md');
  const baseInstructions = fs.readFileSync(parentIndex, 'utf8');
  assert.equal(baseInstructions, '# About project\n\nWhen working on this task, not one of its nested tasks, read `project.md` in this directory.\n');
  const parentInstructions = `${baseInstructions}
## This task only

When working on this task (not a nested task), store reports in parent-reports/.

## This task and its descendants

Use the shared release checklist.
`;
  fs.writeFileSync(parentIndex, parentInstructions);
  const preview = JSON.parse(f.ok('create', 'alpha', '--under', 'project', '--goal', 'Plan the work.', '--dry-run', '--json'));
  assert.equal(preview.created, false);
  assert.equal(fs.existsSync(preview.taskDir), false);
  f.create('alpha', 'project');
  const cache = createTaskCatalog({ tasksDir: f.tasks });
  await cache.listTasks();
  f.create('beta', 'project');
  f.create('notes', 'alpha');
  cache.invalidate({ rescan: true });
  assert.deepEqual((await cache.listTasks()).tasks.map(({ id }) => id), ['alpha', 'beta', 'notes', 'project']);

  const alpha = path.join(project, 'tasks/alpha');
  const notes = path.join(alpha, 'tasks/notes');
  const item = JSON.parse(f.ok('show', 'notes', '--json'));
  assert.equal(item.id, 'notes');
  assert.equal(item.path, notes);
  assert.equal(item.relations.parent.id, 'alpha');
  assert.equal('parent' in parseTaskFrontMatter(item.content).data, false);
  assert.equal('instructionPaths' in item, false);
  assert.equal(fs.readFileSync(parentIndex, 'utf8'), parentInstructions);
  for (const [directory, id] of [[alpha, 'alpha'], [notes, 'notes']]) {
    assert.equal(fs.readFileSync(path.join(directory, 'AGENTS.md'), 'utf8'),
      `# About ${id}\n\nWhen working on this task, not one of its nested tasks, read \`${id}.md\` in this directory.\n`);
  }
  assert.equal(resolveTaskFromAttachment(item.briefingPath, f.tasks), 'notes');
  assert.equal(resolveTaskFromAttachment('tasks/project/tasks/alpha/AGENTS.md'), 'alpha');
  assert.equal(resolveTaskFromAttachment('tasks/project/sample/AGENTS.md'), null);
  assert.deepEqual(JSON.parse(f.ok('doctor', '--json')).tasks.map(({ task }) => task), ['alpha', 'beta', 'notes', 'project']);
});

test('a nested task owns its checkout and isolated workspace; archive and restore preserve its location', (t) => {
  const f = fixture(t);
  const source = repo(f.repos);
  f.create('project');
  f.create('alpha', 'project');
  const parent = path.join(f.tasks, 'project');
  const child = path.join(parent, 'tasks/alpha');
  f.ok('add', 'project', '--repo', 'sample', '--from', 'refs/heads/main');
  f.ok('add', 'alpha', '--repo', 'sample', '--from', 'refs/heads/main');
  f.ok('space-create', 'alpha', '--space', 'parallel');
  f.ok('space-add', 'alpha', '--space', 'parallel', '--repo', 'sample');
  assert.equal(git(path.join(parent, 'sample'), 'branch', '--show-current'), 'project');
  assert.equal(git(path.join(child, 'sample'), 'branch', '--show-current'), 'alpha');
  const isolated = path.join(child, 'worktrees/parallel/sample');
  assert.equal(git(isolated, 'branch', '--show-current'), 'workspace/alpha/parallel');
  assert.equal(JSON.parse(f.ok('doctor', 'alpha', '--json')).ok, true);

  assert.match(JSON.parse(f.ok('remove-preview', 'project', '--json')).blockers[0], /active children/);
  f.fail(/active children/, 'archive', 'project', '--dry-run');
  f.fail(/active children/, 'remove', 'project');
  assert.equal(fs.existsSync(isolated), true);

  f.ok('archive', 'alpha');
  assert.equal(fs.existsSync(child), false);
  assert.equal(JSON.parse(f.ok('show', 'alpha', '--json')).relations.parent.id, 'project');
  f.fail(/already exists/, 'create', 'alpha', '--under', 'project', '--goal', 'Reuse an archived ID.');
  f.ok('archive', 'project');
  f.fail(/Restore the parent/, 'restore', 'alpha');
  f.ok('restore', 'project');
  f.ok('restore', 'alpha');
  assert.equal(JSON.parse(f.ok('show', 'alpha', '--json')).path, child);
  assert.equal(git(isolated, 'rev-parse', 'HEAD'), git(source, 'rev-parse', 'HEAD'));
});

test('create and add take the repository path literally instead of expanding aliases', (t) => {
  const f = fixture(t);
  const repository = 'example/catalog-api';
  const source = repo(f.repos, repository);
  const goal = ['--goal', 'Attach the repository by its path.'];
  const base = ['--from', 'refs/heads/main'];
  f.fail(/Repository not found: repos\/features-service/, 'create', 'with-repo', ...goal, '--repo', 'features-service', ...base);
  assert.equal(fs.existsSync(path.join(f.tasks, 'with-repo')), false);
  f.ok('create', 'with-repo', ...goal, '--repo', repository, ...base);
  f.create('standalone');
  f.fail(/Repository not found: repos\/features-service/, 'add', 'standalone', '--repo', 'features-service', ...base);
  f.ok('add', 'standalone', '--repo', repository, ...base);
  for (const task of ['with-repo', 'standalone']) {
    const tree = path.join(f.tasks, task, path.basename(repository));
    assert.equal(git(tree, 'rev-parse', 'HEAD'), git(source, 'rev-parse', 'HEAD'));
    assert.deepEqual(JSON.parse(f.ok('show', task, '--json')).repos, [repository]);
  }
});

test('nesting refuses duplicate IDs and symlink containers; discovery never searches worktrees', (t) => {
  const f = fixture(t);
  f.create('project');
  f.create('other');
  f.create('alpha', 'project');
  f.fail(/already exists/, 'create', 'alpha', '--under', 'other', '--goal', 'Try a duplicate.');
  const external = path.join(f.root, 'external');
  fs.mkdirSync(external);
  fs.symlinkSync(external, path.join(f.tasks, 'other/tasks'));
  f.fail(/must be a real directory/, 'create', 'escape', '--under', 'other', '--goal', 'Try an invalid container.');
  assert.deepEqual(fs.readdirSync(external), []);
  const checkout = path.join(f.tasks, 'project/checkout/tasks/not-a-task');
  fs.mkdirSync(checkout, { recursive: true });
  const catalog = JSON.parse(f.ok('list', '--json'));
  assert.deepEqual(catalog.tasks.map(({ id }) => id), ['alpha', 'other', 'project']);
  fs.mkdirSync(path.join(f.tasks, 'alpha'));
  f.fail(/Duplicate task ID/, 'show', 'alpha');
  f.fail(/Duplicate task ID/, 'remove', 'alpha');
});
