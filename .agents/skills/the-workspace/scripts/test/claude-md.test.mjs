/**
 * Claude Code reads AGENTS.md natively, and any CLAUDE.md in the directory or above
 * hides it. Task setup must not create CLAUDE.md, and doctor flags a leftover one.
 * All filesystem changes use the scratch work/ (import scratch.mjs first).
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
} from '../lib/briefing.js';
import { inspectTaskSpace } from '../lib/doctor.js';
import { resolveTaskDir } from '../lib/paths.js';

const TASK = 'zz-claude-md-test';
const taskDir = resolveTaskDir(TASK);
const claudeMdPath = path.join(taskDir, 'CLAUDE.md');
const REPO = 'example/catalog-api';

function seedTask() {
  fs.rmSync(taskDir, { recursive: true, force: true });
  fs.mkdirSync(taskDir, { recursive: true });
  ensureTaskBriefingOnCreate({ task: TASK, branch: TASK, repoPaths: [REPO] });
}

function claudeFindings() {
  return inspectTaskSpace(TASK).findings.filter(finding => finding.label === 'claude');
}

test('create, add and adopt never write CLAUDE.md', () => {
  seedTask();
  assert.ok(fs.existsSync(path.join(taskDir, 'AGENTS.md')));
  ensureTaskBriefingOnAdd({ task: TASK, newRepoPaths: ['example/other-service'] });
  mergeTaskBriefingOnAdopt({ task: TASK, branch: TASK, repoPaths: [REPO] });
  assert.equal(fs.existsSync(claudeMdPath), false);
  assert.deepEqual(claudeFindings(), []);
});

test('doctor warns about a leftover CLAUDE.md file or link without touching it', () => {
  for (const make of [
    () => fs.writeFileSync(claudeMdPath, '# CLAUDE.md\n\n@AGENTS.md\n'),
    () => fs.symlinkSync('AGENTS.md', claudeMdPath),
    () => fs.symlinkSync('missing.md', claudeMdPath),
  ]) {
    seedTask();
    make();
    assert.equal(claudeFindings().length, 1);
    assert.ok(fs.lstatSync(claudeMdPath), 'doctor leaves the path in place');
  }
});
