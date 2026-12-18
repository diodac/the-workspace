import './scratch.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { scratchDir, workDir, codeWorkspacePath } from './scratch.mjs';
import { createTaskSpace } from '../lib/create.js';
import { addReposToTaskSpace } from '../lib/add.js';
import { initTaskBriefing } from '../lib/briefing.js';
import { removeTaskSpace } from '../lib/remove.js';
import { inspectTaskSpace } from '../lib/doctor.js';
import { parseFrontMatter } from '../lib/frontmatter.js';
import { patchTaskMeta } from '../lib/task-meta.js';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(scratchDir, 'lifecycle-'));
  const task = path.basename(root).toLowerCase();
  const directory = path.join(workDir, task);
  t.after(() => { fs.rmSync(directory, { recursive: true, force: true }); fs.rmSync(root, { recursive: true, force: true }); });
  return { root, task, directory };
}
const failures = (task) => inspectTaskSpace(task).findings.filter((finding) => finding.severity === 'fail');
function git(cwd, ...args) {
  return execFileSync('git', ['-C', cwd, '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { encoding: 'utf8', stdio: 'pipe', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } }).trim();
}

test('a research task is valid with its Goal and instructions, without Jira, repositories or integrations', (t) => {
  const f = fixture(t);
  const editor = fs.readFileSync(codeWorkspacePath, 'utf8');
  createTaskSpace({ task: f.task, title: 'Research an idea', goal: 'Decide whether the idea is useful.' });
  assert.deepEqual(failures(f.task), []);
  const briefing = fs.readFileSync(path.join(f.directory, `${f.task}.md`), 'utf8');
  assert.equal('task' in parseFrontMatter(briefing).data, false);
  assert.doesNotMatch(briefing, /## Session log/);
  assert.deepEqual(fs.readdirSync(f.directory).sort(), ['AGENTS.md', 'journal.md', `${f.task}.md`].sort());
  assert.equal(fs.readFileSync(codeWorkspacePath, 'utf8'), editor);
  assert.equal(fs.existsSync(path.join(f.directory, 'process-compose.yaml')), false);
});

test('init repairs missing instructions without changing an existing briefing or session history', (t) => {
  const f = fixture(t);
  createTaskSpace({ task: f.task, goal: 'Preserve the investigation.' });
  const file = path.join(f.directory, `${f.task}.md`);
  fs.appendFileSync(file, '\nA hand-written observation.\n');
  const before = fs.readFileSync(file, 'utf8');
  fs.unlinkSync(path.join(f.directory, 'AGENTS.md'));
  initTaskBriefing(f.task, { title: 'A different title', goal: 'A different goal' });
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.equal(fs.existsSync(path.join(f.directory, 'AGENTS.md')), true);
  const index = fs.readFileSync(path.join(f.directory, 'AGENTS.md'), 'utf8');
  initTaskBriefing(f.task, { title: 'Another title' });
  assert.equal(fs.readFileSync(path.join(f.directory, 'AGENTS.md'), 'utf8'), index);
});

test('the first repository attaches to a briefing-only task and preserves its purpose and earlier events', (t) => {
  const f = fixture(t);
  const seed = path.join(f.root, 'seed'); const repos = path.join(f.root, 'repos');
  fs.mkdirSync(seed); fs.mkdirSync(repos);
  git(seed, 'init', '-b', 'main');
  git(seed, '-c', 'user.name=Lifecycle test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'Fixture');
  git(f.root, 'clone', seed, path.join(repos, 'example'));
  const previous = process.env.WORK_SPACE_REPOS_DIR;
  process.env.WORK_SPACE_REPOS_DIR = repos;
  t.after(() => { if (previous === undefined) delete process.env.WORK_SPACE_REPOS_DIR; else process.env.WORK_SPACE_REPOS_DIR = previous; });
  createTaskSpace({ task: f.task, goal: 'Keep this original Goal.' });
  const file = path.join(f.directory, `${f.task}.md`);
  const oldEvent = '- 2026-01-01 Earlier research event.';
  const journal = path.join(f.directory, 'journal.md');
  fs.appendFileSync(journal, `\n${oldEvent}\n`);
  const editor = fs.readFileSync(codeWorkspacePath, 'utf8');
  addReposToTaskSpace({ task: f.task, repoArgs: ['example'] });
  const content = fs.readFileSync(file, 'utf8');
  assert.ok(content.includes('Keep this original Goal.'));
  const events = fs.readFileSync(journal, 'utf8');
  assert.ok(events.includes(oldEvent) && events.indexOf(oldEvent) < events.indexOf('`add`: example'));
  assert.doesNotMatch(content, /`add`/);
  assert.equal(git(path.join(f.directory, 'example'), 'branch', '--show-current'), f.task);
  assert.deepEqual(failures(f.task), []);
  assert.equal(fs.readFileSync(codeWorkspacePath, 'utf8'), editor);
  assert.equal(fs.existsSync(path.join(f.directory, '.vscode')), false);
  fs.renameSync(path.join(f.directory, 'example'), path.join(f.root, 'moved-repo'));
  assert.ok(failures(f.task).some((finding) => finding.label === 'repository'));
});

test('doctor rejects a missing Goal and ignores obsolete front-matter task identity', (t) => {
  const f = fixture(t);
  assert.throws(() => createTaskSpace({ task: f.task }), /meaningful --goal/);
  assert.equal(fs.existsSync(f.directory), false);
  fs.mkdirSync(f.directory);
  initTaskBriefing(f.task);
  assert.ok(failures(f.task).some((finding) => finding.label === 'goal'));
  fs.writeFileSync(path.join(f.directory, `${f.task}.md`), '---\ntask: another\n---\n# Example\n\n## Goal\nInspect something.\n');
  assert.deepEqual(failures(f.task), []);
});

test('a task without repositories can close without a VS Code workspace file', (t) => {
  const f = fixture(t);
  createTaskSpace({ task: f.task, goal: 'A disposable research task.' });
  const previous = process.env.WORK_SPACE_CODE_WORKSPACE;
  const absent = path.join(f.root, 'no-editor-file.json');
  process.env.WORK_SPACE_CODE_WORKSPACE = absent;
  try {
    removeTaskSpace({ task: f.task });
    assert.equal(fs.existsSync(f.directory), false);
    assert.equal(fs.existsSync(absent), false);
  } finally { process.env.WORK_SPACE_CODE_WORKSPACE = previous; }
});

test('doctor reports invalid groups and warns about missing referenced values without invalidating the task', (t) => {
  const f = fixture(t);
  createTaskSpace({ task: f.task, goal: 'Organize this research.' });
  patchTaskMeta(f.task, { group: '$project' });
  assert.deepEqual(failures(f.task), []);
  assert.ok(inspectTaskSpace(f.task).findings.some((finding) => finding.label === 'group' && finding.severity === 'warn'));
  patchTaskMeta(f.task, { project: 'Publishing' });
  assert.equal(inspectTaskSpace(f.task).findings.some((finding) => finding.label === 'group'), false);
  patchTaskMeta(f.task, { project: ['one', 'two'] });
  assert.ok(failures(f.task).some((finding) => finding.label === 'group'));
});
