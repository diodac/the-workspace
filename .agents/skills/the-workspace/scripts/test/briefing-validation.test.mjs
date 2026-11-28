import './scratch.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { validateBriefing } from '../lib/catalog.js';
import { insertAtSectionEnd } from '../lib/briefing-markdown.js';
import { workDir } from './scratch.mjs';

const header = '---\n---\n';
const goal = '# A task\n\n## Goal\n\nInvestigate the failure.\n';
const log = '## Session log\n\n- 2026-10-01 — Created the task.\n';
const good = header + goal + '\n' + log;

const failures = (content, options) => validateBriefing(content, options).findings.filter(({ severity }) => severity === 'fail');

test('minimal briefing is valid without Jira, acceptance criteria, or special tooling', () => {
  assert.deepEqual(validateBriefing(good), { ok: true, findings: [] });
  assert.deepEqual(validateBriefing(good.replaceAll('\n', '\r\n')), { ok: true, findings: [] });
});

test('detects missing or malformed front-matter and invalid machine fields', () => {
  assert.equal(failures(goal)[0].label, 'briefing format');
  assert.equal(failures('---\njira: [unclosed\n---\n' + goal)[0].label, 'briefing format');
  for (const [yaml, label] of [['jira: { url: 123 }', 'jira.url'], ['repos: repo', 'repositories'],
    ['repos: [../repo]', 'repositories'], ['local_repositories: [one/two]', 'repositories'],
    ['tags: [true]', 'tags'], ['group: [x]', 'group'], ['parent: https://example.com/ISSUE-1', 'parent']]) {
    assert.equal(failures(`---\n${yaml}\n---\n${goal}`)[0].label, label);
  }
  assert.equal(validateBriefing(`---\nextra: { custom: true }\n---\n${goal}`).ok, true);
});

test('requires one real H1 and Goal; detects duplicate tool-managed sections', () => {
  assert.equal(failures(header + '```md\n# Example\n```\n## Goal\nReal goal\n')[0].label, 'briefing title');
  assert.ok(failures(header + '# Title\n\n## Goal\n<!-- Explain why -->\n- [ ] —\n').some(({ label }) => label === 'goal'));
  assert.deepEqual(failures(good + '\n## Goal\nMore\n\n' + log).map(({ label }) => label), ['goal', 'session log']);
  assert.deepEqual(failures(good + '\n## Notes\n\n```md\n## Goal\nExample only\n## Session log\n```\n'), []);
});

test('warns about size, but excludes front-matter and Session log from the body budget', () => {
  const many = 'word '.repeat(850);
  const format = `---\ncustom: ${many}\n---\n`;
  const full = format + goal + '\n' + log + `- ${many}\n`;
  assert.deepEqual(validateBriefing(full).findings.map(({ label }) => label), ['session log']);
  assert.deepEqual(validateBriefing(full + `\n## Details\n\n${many}\n`).findings.map(({ label }) => label), ['session log', 'briefing size']);
});

test('checks append-only log history against the previous version, independent of other prose', () => {
  const added = '- 2026-10-02 — Reproduced the failure.';
  const original = goal + '\n' + log + '\n## Notes\nKeep this.\n';
  const updated = insertAtSectionEnd(original, 'Session log', added);
  assert.match(updated, /Created the task\.\n- 2026-10-02.*\n\n## Notes\n/);
  const previousContent = header + original;
  assert.deepEqual(failures(header + updated.replace('Investigate', 'Fix'), { previousContent }), []);
  const changed = updated.replace('Created the task', 'Rewrote history');
  assert.match(failures(header + changed, { previousContent })[0].detail, /append after them/);
  assert.equal(failures(header + goal, { previousContent })[0].label, 'session log');
});

test('log appends ignore headings inside fences and preserve CRLF history', () => {
  const previous = (goal + '\n## Example\n\n```md\n## Session log\n```\n\n' + log).replaceAll('\n', '\r\n');
  const updated = insertAtSectionEnd(previous, 'Session log', '- 2026-10-02 — Continued the task.');
  assert.match(updated, /Created the task\.\r\n- 2026-10-02/);
  assert.deepEqual(failures(header + updated, { previousContent: header + previous }), []);
});

test('doctor --briefing-only ignores workspace state but reports invalid content', (t) => {
  const folder = fs.mkdtempSync(path.join(workDir, 'briefing-only-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const task = 'example';
  const taskDir = path.join(folder, task);
  fs.mkdirSync(taskDir);
  const file = path.join(taskDir, `${task}.md`);
  const invoke = (...args) => spawnSync(process.execPath, [new URL('../task.mjs', import.meta.url).pathname, 'doctor', task, '--json', ...args], {
    encoding: 'utf8', env: { ...process.env, THE_WORKSPACE_TASKS_DIR: folder },
  });
  fs.writeFileSync(file, good.replace(header, '---\nrepos: [missing]\n---\n'));
  const brief = invoke('--briefing-only');
  assert.equal(brief.status, 0, brief.stderr);
  assert.deepEqual(JSON.parse(brief.stdout).tasks[0].findings, []);
  const full = invoke();
  assert.equal(full.status, 1);
  assert.ok(JSON.parse(full.stdout).tasks[0].findings.some(({ label }) => label === 'repository'));
  fs.writeFileSync(file, good.replace('## Goal', '## Something else'));
  const invalid = invoke('--briefing-only');
  assert.equal(invalid.status, 1);
  assert.equal(JSON.parse(invalid.stdout).tasks[0].findings[0].label, 'goal');
});
