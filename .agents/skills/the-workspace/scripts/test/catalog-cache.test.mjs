import './scratch.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import asyncFs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { workDir } from './scratch.mjs';
import { createTaskCatalog } from '../lib/catalog.js';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(workDir, 'cached-catalog-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (id, text) => { fs.mkdirSync(path.join(root, id), { recursive: true }); fs.writeFileSync(path.join(root, id, `${id}.md`), text); };
  return { root, write, cache: createTaskCatalog({ tasksDir: root }) };
}

function observe(t) {
  const reads = [];
  let gitChecks = 0;
  const read = asyncFs.readFile;
  const stat = asyncFs.lstat;
  t.mock.method(asyncFs, 'readFile', async (...args) => { reads.push(String(args[0])); return read(...args); });
  t.mock.method(asyncFs, 'lstat', async (...args) => { if (String(args[0]).endsWith('/.git')) gitChecks++; return stat(...args); });
  return { reads, gitChecks: () => gitChecks };
}

test('cached metadata rereads only invalidated briefings, shares overlapping reads and never inspects Git', async (t) => {
  const f = fixture(t);
  f.write('alpha', '---\ngroup: Shared\n---\n# Alpha\n');
  f.write('beta', '---\ngroup: Shared\nparent: alpha\n---\n# Beta\n');
  fs.mkdirSync(path.join(f.root, 'alpha/repo/.git'), { recursive: true });
  const io = observe(t);
  const initial = await f.cache.listTasks();
  assert.equal(io.reads.length, 2);
  assert.equal(io.gitChecks(), 0);
  const betaVersion = initial.tasks.find((task) => task.id === 'beta').briefingVersion;
  io.reads.length = 0;
  f.write('alpha', '---\ngroup: Other\ntags: [fast]\n---\n# Renamed alpha\n');
  f.cache.invalidate({ taskIds: ['alpha'] });
  const [first, second] = await Promise.all([f.cache.listTasks(), f.cache.listTasks()]);
  assert.deepEqual(first, second);
  assert.deepEqual(io.reads, [path.join(f.root, 'alpha/alpha.md')]);
  assert.equal(io.gitChecks(), 0);
  const beta = first.tasks.find((task) => task.id === 'beta');
  assert.equal(beta.briefingVersion, betaVersion);
  assert.equal(beta.relations.parent.title, 'Renamed alpha');
  assert.deepEqual(first.tasks.find((task) => task.id === 'alpha').tags, ['fast']);
  io.reads.length = 0;
  assert.equal((await f.cache.readTask('beta')).markdown, '# Beta\n');
  await f.cache.listTasks();
  assert.deepEqual(io.reads, [path.join(f.root, 'beta/beta.md')]);
  assert.equal('content' in first.tasks[0], false);
  assert.deepEqual(first.tasks[0].repositories, []);
  const version = first.tasks[0].briefingVersion;
  f.cache.invalidate({ taskIds: ['alpha'] });
  assert.equal((await f.cache.listTasks()).tasks[0].briefingVersion, version);
});

test('directory rescans preserve unchanged records, handle deletion, broken files and full recovery', async (t) => {
  const f = fixture(t);
  f.write('alpha', '---\n---\n# Alpha\n');
  f.write('beta', '---\nparent: alpha\n---\n# Beta\n');
  await f.cache.listTasks();
  const io = observe(t);
  fs.renameSync(path.join(f.root, 'alpha'), path.join(f.root, 'renamed'));
  fs.renameSync(path.join(f.root, 'renamed/alpha.md'), path.join(f.root, 'renamed/renamed.md'));
  f.cache.invalidate({ taskIds: ['alpha', 'renamed'], rescan: true });
  let result = await f.cache.listTasks();
  assert.deepEqual(io.reads, [path.join(f.root, 'renamed/renamed.md')]);
  assert.deepEqual(result.tasks.map((task) => task.id), ['beta', 'renamed']);
  assert.equal(result.tasks[0].relations.parent.available, false);
  f.write('renamed', '---\ngroup: [broken\n---\n');
  f.cache.invalidate({ taskIds: ['renamed'] });
  result = await f.cache.listTasks();
  assert.ok(result.tasks[1].error);
  assert.equal(result.tasks[0].title, 'Beta');
  f.write('renamed', '---\n---\n# Recovered\n');
  f.cache.invalidate();
  result = await f.cache.listTasks();
  assert.equal(result.tasks[1].title, 'Recovered');
  assert.equal(result.tasks[1].error, null);
  await assert.rejects(f.cache.readTask('../outside'), /Invalid/);
  await assert.rejects(f.cache.readWorkingCopies('../outside'), /Invalid/);
});

test('an invalidation arriving during a read is drained before the cache publishes its snapshot', async (t) => {
  const f = fixture(t);
  f.write('alpha', '---\n---\n# Original\n');
  await f.cache.listTasks();
  const read = asyncFs.readFile;
  let release;
  let entered;
  const started = new Promise((resolve) => { entered = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  let hold = true;
  t.mock.method(asyncFs, 'readFile', async (...args) => {
    const content = await read(...args);
    if (hold) { hold = false; entered(); await gate; }
    return content;
  });
  f.cache.invalidate({ taskIds: ['alpha'] });
  const pending = f.cache.listTasks();
  await started;
  f.write('alpha', '---\n---\n# Newest\n');
  f.cache.invalidate({ taskIds: ['alpha'] });
  release();
  assert.equal((await pending).tasks[0].title, 'Newest');
  assert.equal((await f.cache.listTasks()).tasks[0].title, 'Newest');
});

test('cached tag edits reread only their own briefing and leave repository discovery lazy', async (t) => {
  const f = fixture(t);
  f.write('alpha', '---\ncustom: keep # comment\n---\n# Alpha\n');
  f.write('beta', '---\n---\n# Beta\n');
  await f.cache.listTasks();
  const io = observe(t);
  const detail = await f.cache.updateTaskTags('alpha', { add: ['priority:high'] });
  assert.deepEqual(detail.tags, ['priority:high']);
  assert.match(detail.content, /custom: keep # comment/);
  assert.deepEqual(io.reads, [path.join(f.root, 'alpha/alpha.md'), path.join(f.root, 'alpha/alpha.md')]);
  assert.equal(io.gitChecks(), 0);
  assert.deepEqual(detail.repositories, []);
});
