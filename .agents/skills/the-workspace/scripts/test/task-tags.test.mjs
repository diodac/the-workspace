import './scratch.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { workDir, scratchDir } from './scratch.mjs';
import { listTasks, readTask, updateTaskTags } from '../lib/catalog.js';
import { normalizeTaskTags } from '../lib/task-tags.js';
import { parseFrontMatter } from '../lib/frontmatter.js';

function fixture(t, content = '---\ngroup: Delivery # keep this comment\ncustom: { key: value }\n---\n\n# Tagged task\n\n## Goal\n\nKeep all prose.\n\n## Session log\n\n- Earlier event.\n') {
  const tasksDir = fs.mkdtempSync(path.join(workDir, 'tags-'));
  t.after(() => fs.rmSync(tasksDir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(tasksDir, 'sample'));
  const file = path.join(tasksDir, 'sample/sample.md');
  fs.writeFileSync(file, content);
  return { tasksDir, file, invoke: (args) => spawnSync(process.execPath, [new URL('../task.mjs', import.meta.url).pathname, ...args], { env: { ...process.env, WORK_SPACE_WORK_DIR: tasksDir }, encoding: 'utf8' }) };
}

test('tags accept plain and typed strings, preserve order and reject malformed YAML values', () => {
  assert.deepEqual(normalizeTaskTags([' frontend ', 'priority : high', 'frontend', 'priority:low', 'area:needs review']), ['frontend', 'priority:high', 'priority:low', 'area:needs review']);
  for (const invalid of ['frontend', [true], [123], [{}], [''], [' :high'], ['priority: '], ['a\nb']]) assert.throws(() => normalizeTaskTags(invalid), /Invalid tag/);
});

test('incremental tag writes keep comments, custom metadata, prose and other client edits', async (t) => {
  const f = fixture(t);
  const before = fs.readFileSync(f.file, 'utf8');
  assert.deepEqual((await readTask('sample', f)).tags, []);
  await updateTaskTags('sample', { add: ['frontend', 'priority:high'] }, f);
  fs.appendFileSync(f.file, '\nExternal prose.\n');
  await Promise.all([
    updateTaskTags('sample', { add: ['owner:alice'] }, f),
    updateTaskTags('sample', { add: ['frontend', 'ready'] }, f),
  ]);
  const detail = await updateTaskTags('sample', { remove: ['frontend', 'missing'] }, f);
  assert.deepEqual([...detail.tags].sort(), ['priority:high', 'owner:alice', 'ready'].sort());
  assert.equal(detail.group, 'Delivery');
  assert.deepEqual(parseFrontMatter(detail.content).data.custom, { key: 'value' });
  assert.match(detail.content, /# keep this comment/);
  assert.equal(detail.markdown, parseFrontMatter(before).body + '\nExternal prose.\n');
  assert.deepEqual((await listTasks(f)).tasks[0].tags, detail.tags);
  await updateTaskTags('sample', { remove: detail.tags }, f);
  assert.equal('tags' in parseFrontMatter(fs.readFileSync(f.file, 'utf8')).data, false);
});

test('tag errors do not write files, and malformed tags affect only their own task', async (t) => {
  const f = fixture(t);
  const before = fs.readFileSync(f.file, 'utf8');
  await assert.rejects(updateTaskTags('sample', { add: [false] }, f), /Invalid tag/);
  assert.equal(fs.readFileSync(f.file, 'utf8'), before);
  fs.writeFileSync(f.file, '---\ntags: [false]\n---\n# Invalid tags\n');
  const broken = (await listTasks(f)).tasks[0];
  assert.match(broken.error, /Invalid tag/);
  assert.deepEqual(broken.tags, []);
  const doctor = f.invoke(['doctor', 'sample', '--json']);
  assert.equal(doctor.status, 1);
  assert.ok(JSON.parse(doctor.stdout).tasks[0].findings.some((finding) => /Invalid tag/.test(finding.detail)));
});

test('tag writes reject briefings without YAML and paths escaping the task', async (t) => {
  const f = fixture(t, '# Legacy task\n');
  await assert.rejects(updateTaskTags('sample', { add: ['ready'] }, f), /requires a YAML front-matter block/);
  await assert.rejects(updateTaskTags('../outside', { add: ['ready'] }, f), /Invalid/);
  const outside = path.join(scratchDir, `${path.basename(f.tasksDir)}-outside.md`);
  fs.writeFileSync(outside, '---\n---\n# Outside\n');
  t.after(() => fs.rmSync(outside, { force: true }));
  fs.unlinkSync(f.file);
  fs.symlinkSync(outside, f.file);
  await assert.rejects(updateTaskTags('sample', { add: ['ready'] }, f), /outside/);
  assert.equal(fs.readFileSync(outside, 'utf8'), '---\n---\n# Outside\n');
});

test('CLI tags shares read/write behavior and rejects unsupported options', (t) => {
  const f = fixture(t);
  const result = f.invoke(['tags', 'sample', '--add-tag', 'frontend', '--add-tag', 'priority:high', '--json']);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).tags, ['frontend', 'priority:high']);
  const removed = f.invoke(['tags', 'sample', '--remove-tag', 'frontend', '--json']);
  assert.equal(removed.status, 0, removed.stderr);
  assert.deepEqual(JSON.parse(removed.stdout).tags, ['priority:high']);
  const before = fs.readFileSync(f.file, 'utf8');
  assert.equal(f.invoke(['tags', 'sample', '--add-tag', 'new', '--dry-run']).status, 1);
  assert.equal(f.invoke(['show', 'sample', '--add-tag', 'new']).status, 1);
  assert.equal(fs.readFileSync(f.file, 'utf8'), before);
});
