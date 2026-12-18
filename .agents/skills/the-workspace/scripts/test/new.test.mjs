import './scratch.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { workDir, codeWorkspacePath } from './scratch.mjs';
import { createGroupedTask } from '../lib/new.js';
import { renderTaskBriefing } from '../lib/briefing.js';
import { writeFrontMatter, parseFrontMatter } from '../lib/frontmatter.js';
import { inspectTaskSpace } from '../lib/doctor.js';
import { readTask } from '../lib/catalog.js';

const cli = fileURLToPath(new URL('../task.mjs', import.meta.url));
let sequence = 0;
function fixture(t, metadata = { group: 'The Workspace' }) {
  const source = `new-source-${++sequence}`;
  const task = `new-task-${sequence}`;
  const sourceDir = path.join(workDir, source);
  const target = path.join(workDir, task);
  const sourceFile = path.join(sourceDir, `${source}.md`);
  fs.mkdirSync(sourceDir);
  fs.writeFileSync(sourceFile, writeFrontMatter(renderTaskBriefing(source, { goal: 'Develop the broader topic.' }), metadata));
  const before = fs.readFileSync(sourceFile, 'utf8');
  const editor = fs.readFileSync(codeWorkspacePath, 'utf8');
  t.after(() => {
    assert.equal(fs.readFileSync(sourceFile, 'utf8'), before, 'source briefing stays unchanged');
    assert.equal(fs.readFileSync(codeWorkspacePath, 'utf8'), editor, 'editor configuration stays unchanged');
    fs.rmSync(sourceDir, { recursive: true, force: true });
    fs.rmSync(target, { recursive: true, force: true });
  });
  const specification = { task, sameGroupAs: source, title: 'Capture another idea', goal: 'Decide how to create tasks quickly.' };
  return { source, sourceDir, target, sourceFile, specification };
}
function saved(f) { return parseFrontMatter(fs.readFileSync(path.join(f.target, `${f.specification.task}.md`), 'utf8')).data; }
function run(f, ...args) {
  return spawnSync(process.execPath, [cli, 'new', f.specification.task, '--same-group-as', f.source,
    '--title', f.specification.title, '--goal', f.specification.goal, ...args], { encoding: 'utf8' });
}

test('a grouped task has its own instructions and Goal, is visible in the catalog and passes doctor', async (t) => {
  const f = fixture(t, { group: 'The Workspace', parent: 'missing-parent', repos: ['unused'], local_repositories: ['unused'], jira: 'https://example.invalid/issue', branch: 'source-branch' });
  const result = createGroupedTask({ ...f.specification, references: ['[Useful source](https://example.invalid/source)'] });
  assert.equal(result.created, true);
  assert.equal(result.parent, null);
  assert.deepEqual(saved(f), { group: 'The Workspace' });
  assert.deepEqual(fs.readdirSync(f.target).sort(), ['AGENTS.md', 'journal.md', `${f.specification.task}.md`].sort());
  assert.equal(fs.readFileSync(path.join(f.target, 'AGENTS.md'), 'utf8'),
    `# ${f.specification.title}\n\nWhen working on this task, not one of its nested tasks, read \`${f.specification.task}.md\` in this directory.\n`);
  assert.deepEqual(inspectTaskSpace(f.specification.task).findings, []);
  const detail = await readTask(f.specification.task);
  assert.equal(detail.title, f.specification.title);
  assert.equal(detail.resolvedGroup.id, 'The Workspace');
  assert.ok(detail.content.includes('[Useful source](https://example.invalid/source)'));
});

test('epic group identity and label are copied without the source issue', (t) => {
  const f = fixture(t, { group: '$epic', epic: 'https://example.invalid/epic/1', epic_title: 'Shared epic', jira: 'https://example.invalid/issue/2' });
  const result = createGroupedTask(f.specification);
  assert.deepEqual(saved(f), { group: '$epic', epic: 'https://example.invalid/epic/1', epic_title: 'Shared epic' });
  assert.equal(result.resolvedGroup.id, 'https://example.invalid/epic/1');
  assert.equal(result.resolvedGroup.label, 'Shared epic');
});

for (const value of ['Publishing', false, 0, '$another-field']) {
  test(`a custom group value ${JSON.stringify(value)} keeps its type and identity`, (t) => {
    const f = fixture(t, { group: '$project', project: value, unrelated: 'leave behind' });
    const result = createGroupedTask(f.specification);
    assert.deepEqual(saved(f), { group: '$project', project: value });
    assert.equal(result.resolvedGroup.id, String(value));
  });
}

for (const field of ['parent', 'jira', 'branch', 'based_on', 'pr_base', 'task']) {
  test(`grouping by ${field} preserves the group without attaching source task facts`, (t) => {
    const f = fixture(t, { group: `$${field}`, [field]: '$shared-value' });
    const result = createGroupedTask(f.specification);
    assert.equal(result.resolvedGroup.id, '$shared-value');
    assert.equal(Object.hasOwn(saved(f), field), false);
    assert.deepEqual(inspectTaskSpace(f.specification.task).findings, []);
  });
}

test('parent is explicit and independent of group membership', (t) => {
  const f = fixture(t);
  createGroupedTask({ ...f.specification, parent: f.source });
  assert.equal(saved(f).parent, f.source);
  assert.deepEqual(inspectTaskSpace(f.specification.task).findings, []);
});

test('dry run resolves the same metadata and paths without creating anything', (t) => {
  const f = fixture(t, { group: '$epic', epic: 'https://example.invalid/epic/1', epic_title: 'Shared epic' });
  const preview = createGroupedTask({ ...f.specification, dryRun: true });
  assert.equal(preview.created, false);
  assert.equal(fs.existsSync(f.target), false);
  const actual = createGroupedTask(f.specification);
  assert.deepEqual(actual, { ...preview, created: true, dryRun: false });
});

test('retry and dry run both reject an occupied ID and preserve every existing file', (t) => {
  const f = fixture(t);
  createGroupedTask(f.specification);
  const file = path.join(f.target, `${f.specification.task}.md`);
  fs.appendFileSync(file, '\nA hand-written observation.\n');
  const before = fs.readFileSync(file, 'utf8');
  for (const dryRun of [false, true]) {
    assert.throws(() => createGroupedTask({ ...f.specification, dryRun }), /already exists/);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
  }
});

test('dangling symlinks and plain files also occupy a task ID', (t) => {
  const f = fixture(t);
  fs.symlinkSync(path.join(workDir, 'absent'), f.target);
  assert.throws(() => createGroupedTask(f.specification), /already exists/);
  fs.unlinkSync(f.target);
  fs.writeFileSync(f.target, 'Keep this file.');
  assert.throws(() => createGroupedTask(f.specification), /already exists/);
  assert.equal(fs.readFileSync(f.target, 'utf8'), 'Keep this file.');
});

for (const metadata of [{}, { group: '$missing' }, { group: '$project', project: ['invalid'] }, { group: '$group' }]) {
  test(`an unresolved or invalid source group fails before writes: ${JSON.stringify(metadata)}`, (t) => {
    const f = fixture(t, metadata);
    for (const dryRun of [false, true]) {
      assert.throws(() => createGroupedTask({ ...f.specification, dryRun }), /group/i);
      assert.equal(fs.existsSync(f.target), false);
    }
  });
}

test('invalid specifications and parent chains fail before writes, also in dry run', (t) => {
  const f = fixture(t);
  for (const patch of [
    { title: '' }, { title: 'Injected\n## Goal' }, { goal: '' }, { goal: '—' },
    { goal: '- [ ] —' }, { goal: 'Valid goal\n\n## Goal\n—' },
    { sameGroupAs: 'missing-source' }, { sameGroupAs: '../escape' },
    { task: '../escape' }, { parent: f.specification.task }, { parent: 'missing-parent' },
    { references: ['one\ntwo'] },
  ]) {
    for (const dryRun of [false, true]) {
      assert.throws(() => createGroupedTask({ ...f.specification, ...patch, dryRun }));
      assert.equal(fs.existsSync(f.target), false);
    }
  }
});

test('rollback removes its partial files after a write failure', (t) => {
  const f = fixture(t);
  const write = fs.writeFileSync;
  let calls = 0;
  t.mock.method(fs, 'writeFileSync', (...args) => {
    if (typeof args[0] === 'number' && ++calls === 2) throw new Error('Injected write failure');
    return write(...args);
  });
  assert.throws(() => createGroupedTask(f.specification), /Injected write failure/);
  assert.equal(fs.existsSync(f.target), false);
});

test('rollback preserves files added by another process and reports their retained directory', (t) => {
  const f = fixture(t);
  const write = fs.writeFileSync;
  t.mock.method(fs, 'writeFileSync', (...args) => {
    if (typeof args[0] !== 'number') return write(...args);
    write(path.join(f.target, 'keep.txt'), 'Concurrent material.');
    throw new Error('Injected write failure');
  });
  assert.throws(() => createGroupedTask(f.specification), /Rollback retained/);
  assert.equal(fs.readFileSync(path.join(f.target, 'keep.txt'), 'utf8'), 'Concurrent material.');
});

test('CLI returns clean JSON for preview and creation, then reports a retry conflict', (t) => {
  const f = fixture(t);
  const preview = run(f, '--json', '--dry-run', '--reference', 'https://example.invalid/source');
  assert.equal(preview.status, 0, preview.stderr);
  const data = JSON.parse(preview.stdout);
  assert.equal(data.created, false);
  assert.equal(fs.existsSync(f.target), false);
  const actual = run(f, '--json', '--reference', 'https://example.invalid/source');
  assert.equal(actual.status, 0, actual.stderr);
  assert.deepEqual(JSON.parse(actual.stdout), { ...data, created: true, dryRun: false });
  const retry = run(f, '--json');
  assert.equal(retry.status, 1);
  assert.match(retry.stderr, /already exists/);
});

test('CLI rejects repository and runtime options rather than silently ignoring them', (t) => {
  const f = fixture(t);
  for (const args of [['--repo', 'example'], ['--environment'], ['--from', 'main'], ['--vscode']]) {
    const result = run(f, ...args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /does not support/);
    assert.equal(fs.existsSync(f.target), false);
  }
  const result = spawnSync(process.execPath, [cli, 'create', f.specification.task, '--same-group-as', f.source], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /only supported by new/);
});

test('two concurrent CLI calls cannot overwrite each other', async (t) => {
  const f = fixture(t);
  const execute = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, 'new', f.specification.task, '--same-group-as', f.source,
      '--title', f.specification.title, '--goal', f.specification.goal, '--json']);
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (data) => { stdout += data; });
    child.stderr.on('data', (data) => { stderr += data; });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
  const results = await Promise.all([execute(), execute()]);
  assert.deepEqual(results.map((result) => result.status).sort(), [0, 1]);
  assert.equal(JSON.parse(results.find((result) => result.status === 0).stdout).created, true);
  assert.deepEqual(inspectTaskSpace(f.specification.task).findings, []);
});

test('explicit workspace locations isolate creation, parent validation, doctor and generated instructions', async (t) => {
  const f = fixture(t);
  const roots = ['first', 'second'].map((name) => path.join(f.sourceDir, name));
  const environment = { ...process.env };
  for (const [index, root] of roots.entries()) {
    const tasksDir = path.join(root, 'tasks');
    const sourceDir = path.join(tasksDir, f.source);
    fs.mkdirSync(sourceDir, { recursive: true });
    fs.writeFileSync(path.join(sourceDir, `${f.source}.md`), renderTaskBriefing(f.source, {
      title: 'Source', goal: 'Keep this workspace separate.', group: `Group ${index}`, workspaceRoot: root,
    }));
    const result = createGroupedTask({ ...f.specification, tasksDir, workspaceRoot: root, parent: f.source, expectedGroup: `Group ${index}` });
    assert.equal(result.taskDir, path.join(tasksDir, f.specification.task));
    assert.equal(result.resolvedGroup.id, `Group ${index}`);
    assert.deepEqual(inspectTaskSpace(f.specification.task, { tasksDir }).findings, []);
    assert.equal((await readTask(f.specification.task, { tasksDir })).parent, f.source);
    const instructions = fs.readFileSync(result.indexPath, 'utf8');
    assert.doesNotMatch(instructions, /\]\(|run-with-node\.sh/);
    assert.ok(!instructions.includes(root));
    assert.doesNotMatch(fs.readFileSync(result.briefingPath, 'utf8'), /run-with-node\.sh|## Local runtime/);
  }
  assert.equal(fs.existsSync(f.target), false);
  assert.deepEqual({ ...process.env }, environment);
});

test('an expected group mismatch fails in dry runs and creation before any writes', (t) => {
  const f = fixture(t);
  for (const dryRun of [true, false]) {
    assert.throws(() => createGroupedTask({ ...f.specification, expectedGroup: 'A different group', dryRun }), /group has changed/);
    assert.equal(fs.existsSync(f.target), false);
  }
});


test('copies only Jira group metadata for nested epic', (t) => {
  const f = fixture(t, { group: '$jira.epic', jira: { url: 'https://example.invalid/issue/2', issue_id: 'ISSUE-2', epic: 'https://example.invalid/epic/1', epic_title: 'Shared epic' } });
  createGroupedTask(f.specification);
  assert.deepEqual(saved(f), { group: '$jira.epic', jira: { epic: 'https://example.invalid/epic/1', epic_title: 'Shared epic' } });
});


test('copies only initiative group metadata', (t) => {
  const f = fixture(t, { group: '$jira.initiative', jira: { url: 'https://example.invalid/issue/1', epic: 'https://example.invalid/epic/1', initiative: 'https://example.invalid/initiative/1', initiative_title: 'Initiative' } });
  createGroupedTask(f.specification);
  assert.deepEqual(saved(f), { group: '$jira.initiative', jira: { initiative: 'https://example.invalid/initiative/1', initiative_title: 'Initiative' } });
});
