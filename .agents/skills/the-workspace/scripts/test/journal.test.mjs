import { workDir } from './scratch.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { updateJournal } from '../lib/journal.js';
import { validateBriefing } from '../lib/briefing-validation.js';

const cli = fileURLToPath(new URL('../task.mjs', import.meta.url));
const run = (...args) => JSON.parse(execFileSync(process.execPath, [cli, 'journal', ...args, '--json'], { encoding: 'utf8' }));
const read = file => fs.readFileSync(file, 'utf8');
const base = '---\n---\n# Task\n\n## Goal\n\nKeep this.\n\n';
function fixture(task, content = base) {
  const dir = path.join(workDir, task);
  fs.mkdirSync(dir);
  const briefing = path.join(dir, `${task}.md`);
  fs.writeFileSync(briefing, content);
  return { briefing, journal: path.join(dir, 'journal.md') };
}

test('add appends without touching the briefing; a log is no longer required', () => {
  const { briefing, journal } = fixture('example');
  assert.deepEqual(validateBriefing(base).findings, []);
  run('add', 'example', 'First.', '--dry-run');
  assert.equal(fs.existsSync(journal), false);
  run('add', 'example', 'First.');
  run('add', 'example', 'Second.');
  assert.match(read(journal), /^# Journal\n\n- \d{4}-\d\d-\d\d — First\.\n- \d{4}-\d\d-\d\d — Second\.\n$/);
  assert.equal(read(briefing), base);
  assert.throws(() => updateJournal('example', { message: 'One\nTwo' }), /one non-empty line/);
});

test('migration preserves surrounding prose, CRLF and fenced examples; safe to retry', () => {
  const before = base + '```md\n## Session log\n```\n';
  const after = '## More\nKeep too.\n';
  const event = '- Old event.\r\n  continuation\r\n';
  const original = before + '## Session log\r\n\r\n' + event + after;
  const { briefing, journal } = fixture('legacy', original);
  run('add', 'legacy', 'New.');
  const newer = read(journal);
  run('migrate', 'legacy', '--dry-run');
  assert.equal(read(briefing), original);
  assert.equal(read(journal), newer);
  assert.equal(run('migrate', 'legacy').changed, true);
  assert.equal(read(briefing), before + after);
  const expected = newer.replace('# Journal\n\n', '# Journal\n\n' + event);
  assert.equal(read(journal), expected);
  fs.writeFileSync(briefing, original);
  run('migrate', 'legacy');
  assert.equal(run('migrate', 'legacy').changed, false);
  assert.equal(read(journal), expected);
});

test('refuses ambiguous logs and unrelated or linked files', () => {
  const { briefing, journal } = fixture('unsafe', base + '## Session log\n## Session log\n');
  assert.throws(() => updateJournal('unsafe', { migrate: true }), /duplicate/);
  fs.writeFileSync(journal, 'Personal notes');
  assert.throws(() => updateJournal('unsafe', { message: 'Event' }), /Unrecognized/);
  fs.unlinkSync(journal);
  fs.symlinkSync(briefing, journal);
  assert.throws(() => updateJournal('unsafe', { message: 'Event' }), /regular/);
});

test('task named journal keeps its briefing separate', () => {
  const { briefing } = fixture('journal');
  assert.match(run('add', 'journal', 'Event').journalPath, /task-journal.md$/);
  assert.equal(read(briefing), base);
});
