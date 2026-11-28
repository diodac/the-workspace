import './scratch.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { resolveTaskDir } from '../lib/paths.js';
import { patchTaskMeta, readTaskMeta } from '../lib/task-meta.js';

const TASK = 'zz-task-meta-test';
const taskDir = resolveTaskDir(TASK);
const briefingPath = path.join(taskDir, `${TASK}.md`);

function write(briefing) {
  fs.rmSync(taskDir, { recursive: true, force: true });
  fs.mkdirSync(taskDir, { recursive: true });
  fs.writeFileSync(briefingPath, briefing, 'utf8');
}

test('patchTaskMeta merges fields and drops the ones set to null', () => {
  write(`---\ntask: ${TASK}\nbranch: ${TASK}\nrepos:\n  - group/repo-a\n---\n\n# T\n`);

  assert.equal(patchTaskMeta(TASK, { branch: null, repos: null }), true);

  const meta = readTaskMeta(TASK);
  assert.equal(meta.branch, null);
  assert.deepEqual(meta.repos, []);
  assert.equal(readTaskMeta(TASK).source, 'front-matter');
});

test('patchTaskMeta refuses a briefing without front-matter', () => {
  write('# T\n\n## Goal\n\nProse.\n');

  assert.throws(() => patchTaskMeta(TASK, { branch: TASK }), /requires a YAML front-matter block/);
});

test('reassigning an epic clears its old title and preserves briefing history', () => {
  const body = '# Task\n\n## Goal\n\nKeep the history.\n\n## Session log\n\n- 2026-11-03 — Original event.\n';
  write(`---\ntask: ${TASK}\nepic: https://example.com/EPIC-1\nepic_title: Previous epic\n---\n\n${body}`);
  assert.equal(patchTaskMeta(TASK, { epic: 'https://example.com/EPIC-2' }), true);
  assert.equal(readTaskMeta(TASK).epicTitle, null);
  assert.ok(readTaskMeta(TASK).content.endsWith(body));
  patchTaskMeta(TASK, { epic: 'https://example.com/EPIC-3', epic_title: 'Current epic' });
  assert.equal(readTaskMeta(TASK).epicTitle, 'Current epic');
});
