import './scratch.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { workDir } from './scratch.mjs';
import { resolveTaskRelations } from '../lib/task-relations.js';
import { listTasks, readTask } from '../lib/catalog.js';
import { inspectTaskSpace } from '../lib/doctor.js';

function fixture(t, definitions) {
  const prefix = `relation-${Math.random().toString(36).slice(2, 9)}`;
  const ids = Object.fromEntries(Object.keys(definitions).map((name) => [name, `${prefix}-${name}`]));
  const files = {};
  for (const [name, { parent = null, extra = '' }] of Object.entries(definitions)) {
    const directory = path.join(workDir, ids[name]);
    fs.mkdirSync(directory);
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    files[name] = path.join(directory, `${ids[name]}.md`);
    fs.writeFileSync(path.join(directory, 'AGENTS.md'), '# Instructions\n');
    fs.writeFileSync(files[name], `---\n${parent ? `parent: ${ids[parent] ?? parent}\n` : ''}${extra}---\n# ${name}\n\n## Goal\n\nDo the work.\n\n## Session log\n\n- Created.\n`);
  }
  return { ids, files };
}

test('a task can have both a parent and children across independent groups', async (t) => {
  const f = fixture(t, { project: { extra: 'group: Projects\n' }, child: { parent: 'project', extra: 'group: Features\n' }, grandchild: { parent: 'child' } });
  const original = fs.readFileSync(f.files.child, 'utf8');
  const { tasks } = await listTasks();
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const child = byId.get(f.ids.child);
  assert.equal(child.parent, f.ids.project);
  assert.deepEqual(child.relations.parent, { id: f.ids.project, title: 'project', available: true });
  assert.deepEqual(child.relations.children.map(({ id }) => id), [f.ids.grandchild]);
  assert.deepEqual(byId.get(f.ids.project).relations.children.map(({ id }) => id), [f.ids.child]);
  assert.equal(child.resolvedGroup.id, 'Features');
  assert.equal(byId.get(f.ids.grandchild).resolvedGroup, null);
  assert.deepEqual(child.relations.issues, []);
  assert.deepEqual((await readTask(f.ids.child)).relations, child.relations);
  assert.deepEqual(inspectTaskSpace(f.ids.child).findings.filter(({ label }) => label === 'parent'), []);
  assert.equal(fs.readFileSync(f.files.child, 'utf8'), original);
});

test('missing parents remain visible, refresh when restored and are warnings in doctor', async (t) => {
  const f = fixture(t, { project: {}, child: { parent: 'project' } });
  const content = fs.readFileSync(f.files.project, 'utf8');
  fs.unlinkSync(f.files.project);
  const detail = await readTask(f.ids.child);
  assert.equal(detail.error, null);
  assert.equal(detail.relations.parent.available, false);
  assert.equal(detail.relations.issues[0].severity, 'warn');
  assert.match(detail.relations.issues[0].detail, /unreadable/);
  fs.rmSync(path.dirname(f.files.project), { recursive: true });
  const missing = await readTask(f.ids.child);
  assert.equal(missing.parent, f.ids.project);
  assert.match(missing.relations.issues[0].detail, /missing/);
  assert.equal(inspectTaskSpace(f.ids.child).findings.find(({ label }) => label === 'parent').severity, 'warn');
  fs.mkdirSync(path.dirname(f.files.project));
  fs.writeFileSync(f.files.project, content);
  assert.equal((await readTask(f.ids.child)).relations.parent.available, true);
});

test('invalid parent values, self references and cycles fail without hiding task content', async (t) => {
  const f = fixture(t, { first: { parent: 'second' }, second: { parent: 'first' }, self: { parent: 'self' } });
  for (const id of Object.values(f.ids)) {
    const detail = await readTask(id);
    assert.equal(detail.error, null);
    assert.ok(detail.markdown.includes('Do the work.'));
    assert.equal(detail.relations.issues[0].severity, 'fail');
    assert.equal(inspectTaskSpace(id).findings.find(({ label }) => label === 'parent').severity, 'fail');
  }
  assert.match((await readTask(f.ids.first)).relations.issues[0].detail, /Cycle/);
  assert.match((await readTask(f.ids.self)).relations.issues[0].detail, /own parent/);
  for (const parent of ['../outside', '/absolute', 'https://example.com/EPIC-1', ['first'], { id: 'first' }, true, 123]) {
    const result = resolveTaskRelations([{ id: 'sample', title: 'Sample', parent }])[0];
    assert.equal(result.parent, null);
    assert.equal(result.relations.issues[0].severity, 'fail');
  }
  fs.writeFileSync(f.files.first, '---\nparent: https://example.com/EPIC-1\n---\n# First\n\n## Goal\n\nKeep the briefing.\n');
  assert.match((await readTask(f.ids.first)).relations.issues[0].detail, /Invalid parent/);
  assert.equal(inspectTaskSpace(f.ids.first).findings.find(({ label }) => label === 'parent').severity, 'fail');
});

test('cycle detection terminates on long chains, and relationships do not mutate input records', () => {
  const tasks = Array.from({ length: 2000 }, (_, index) => ({ id: `task-${index}`, title: `Task ${index}`, parent: index ? `task-${index - 1}` : null }));
  const before = structuredClone(tasks);
  let result = resolveTaskRelations(tasks);
  assert.ok(result.every((task) => task.relations.issues.length === 0));
  assert.deepEqual(tasks, before);
  tasks[0].parent = 'task-1999';
  result = resolveTaskRelations(tasks);
  assert.ok(result.every((task) => task.relations.issues[0].severity === 'fail'));
});
