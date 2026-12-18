/** Covers preservation of an enriched briefing when attaching worktrees. */
import './scratch.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { mergeTaskBriefingOnAdopt } from '../lib/briefing.js';
import { resolveTaskDir } from '../lib/paths.js';
import { readTaskMeta } from '../lib/task-meta.js';

const TASK = 'zz-adopt-briefing-test';
const taskDir = resolveTaskDir(TASK);

const HEADER = '---\n---\n\n# DEMO-99999 — Enriched briefing';

const BODY = `## Goal

Something the agent wrote.
`;

function adopt(briefing) {
  fs.rmSync(taskDir, { recursive: true, force: true });
  fs.mkdirSync(taskDir, { recursive: true });
  fs.writeFileSync(path.join(taskDir, `${TASK}.md`), briefing, 'utf8');

  const warnings = mergeTaskBriefingOnAdopt({
    task: TASK,
    branch: TASK,
    fromBranch: 'base-branch',
    repoPaths: ['example/catalog-api'],
  });

  return {
    warnings,
    briefing: fs.readFileSync(path.join(taskDir, `${TASK}.md`), 'utf8'),
    index: fs.readFileSync(path.join(taskDir, 'AGENTS.md'), 'utf8'),
  };
}

function sessionLogBody(briefing) {
  return briefing.split(/^## Session log\s*$/m)[1]?.split(/^## /m)[0] ?? '';
}

test('rejects a briefing without YAML without changing it', () => {
  const original = '# Unsupported\n\n## Workspace\n\n| Branch | old |\n';
  assert.throws(() => adopt(original), /requires a YAML front-matter block/);
  assert.equal(fs.readFileSync(path.join(taskDir, `${TASK}.md`), 'utf8'), original);
  assert.equal(fs.existsSync(path.join(taskDir, 'AGENTS.md')), false);
});

test('records the worktree in the front-matter repos list', () => {
  const result = adopt(`---
role: coding
branch: ${TASK}
---

# DEMO-99999 — Enriched briefing

${BODY}
## Session log

- 2026-07-01 — Split from a stack.
`);

  assert.ok(result.briefing.startsWith('---\n'), 'front-matter kept in place');
  assert.deepEqual(readTaskMeta(TASK).repos, ['example/catalog-api']);
  assert.ok(result.briefing.includes('Something the agent wrote.'), 'prose preserved');
  assert.ok(!result.briefing.includes('Edit here'), 'no legacy markdown added');
  assert.ok(!sessionLogBody(result.briefing).includes('create --adopt'));
  assert.match(fs.readFileSync(path.join(taskDir, 'journal.md'), 'utf8'), /create --adopt/);
  assert.deepEqual(result.warnings, []);
});

test('front-matter adoption is idempotent', () => {
  adopt(`---
role: coding
branch: ${TASK}
repos:
  - example/catalog-api
---

# DEMO-99999 — Enriched briefing

${BODY}`);

  mergeTaskBriefingOnAdopt({
    task: TASK,
    branch: TASK,
    fromBranch: 'base-branch',
    repoPaths: ['example/catalog-api'],
  });

  assert.deepEqual(readTaskMeta(TASK).repos, ['example/catalog-api']);
});

test('scaffolds AGENTS.md from the briefing title, not the task slug', () => {
  const result = adopt(`${HEADER}

${BODY}`);

  assert.ok(result.index.startsWith('# DEMO-99999 — Enriched briefing'));
});
