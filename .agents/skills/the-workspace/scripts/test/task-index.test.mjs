/**
 * Task indexes point to the task's own briefing without declaring an active task.
 * Runs against a scratch work/ only.
 */
import './scratch.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  ensureTaskBriefingOnAdd,
  ensureTaskBriefingOnCreate,
  mergeTaskBriefingOnAdopt,
  renderTaskIndex,
  taskBriefingPath,
  taskIndexPath,
  writeTaskBriefing,
} from '../lib/briefing.js';
import { resolveTaskDir } from '../lib/paths.js';

const TASK = 'zz-task-index-test';
const REPO = 'example/catalog-api';
const taskDir = resolveTaskDir(TASK);

function reset() {
  fs.rmSync(taskDir, { recursive: true, force: true });
  fs.mkdirSync(taskDir, { recursive: true });
}

function assertTaskInstructions(content, title = TASK) {
  assert.equal(content, `# ${title}\n\nWhen working on this task, not one of its nested tasks, read \`${TASK}.md\` in this directory.\n`);
}

test('renderTaskIndex generates only a title and a scoped briefing pointer', () => {
  assertTaskInstructions(renderTaskIndex(TASK));
  const title = 'DEMO-99999 Task title';
  assertTaskInstructions(renderTaskIndex(TASK, { title }), title);
});

test('create writes a minimal task index and leaves the briefing scaffold intact', () => {
  reset();
  ensureTaskBriefingOnCreate({ task: TASK, branch: TASK, repoPaths: [REPO] });

  assertTaskInstructions(fs.readFileSync(taskIndexPath(TASK), 'utf8'));
  const briefing = fs.readFileSync(taskBriefingPath(TASK), 'utf8');
  assert.doesNotMatch(briefing, /^task:/m);
  assert.ok(!briefing.includes('branch:'));
  assert.ok(briefing.includes(REPO));
});

test('add writes a minimal task index when no briefing exists', () => {
  reset();
  ensureTaskBriefingOnAdd({ task: TASK, newRepoPaths: [REPO] });

  assertTaskInstructions(fs.readFileSync(taskIndexPath(TASK), 'utf8'));
});

test('adopt scaffolds a minimal task index from the briefing title', () => {
  reset();
  writeTaskBriefing(TASK, { title: 'DEMO-99999 Enriched task', branch: TASK });
  mergeTaskBriefingOnAdopt({ task: TASK, branch: TASK, repoPaths: [REPO] });

  const content = fs.readFileSync(taskIndexPath(TASK), 'utf8');
  assertTaskInstructions(content, 'DEMO-99999 Enriched task');
});

test('create, add, and adopt preserve an existing customized task index', () => {
  reset();
  ensureTaskBriefingOnCreate({ task: TASK, branch: TASK, repoPaths: [REPO] });
  const customized = '# Custom task instructions\n\nKeep these rules.\n';
  fs.writeFileSync(taskIndexPath(TASK), customized, 'utf8');
  const originalBriefing = fs.readFileSync(taskBriefingPath(TASK), 'utf8');

  ensureTaskBriefingOnCreate({ task: TASK, branch: TASK, repoPaths: [REPO] });
  assert.equal(fs.readFileSync(taskIndexPath(TASK), 'utf8'), customized);
  assert.equal(fs.readFileSync(taskBriefingPath(TASK), 'utf8'), originalBriefing);

  ensureTaskBriefingOnAdd({ task: TASK, newRepoPaths: ['example/other-service'] });
  assert.equal(fs.readFileSync(taskIndexPath(TASK), 'utf8'), customized);

  mergeTaskBriefingOnAdopt({ task: TASK, branch: TASK, repoPaths: [REPO] });
  assert.equal(fs.readFileSync(taskIndexPath(TASK), 'utf8'), customized);
});
