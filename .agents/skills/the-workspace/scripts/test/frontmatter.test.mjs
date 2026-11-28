/**
 * The front-matter block is the machine-readable half of a briefing, so a
 * round-trip must not lose fields, reorder prose, or quote what needs no quoting.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseFrontMatter,
  serializeFrontMatter,
  writeFrontMatter,
} from '../lib/frontmatter.js';

const BODY = '# DEMO-1 — Title\n\n## Goal\n\nProse.\n';

test('round-trips scalars and lists', () => {
  const data = {
    custom: 'demo-1-thing',
    branch: 'demo-1-thing',
    jira: 'https://example.atlassian.net/browse/DEMO-1',
    repos: ['group/repo-a', 'group/repo-b'],
  };

  const { data: parsed, body, hasFrontMatter } = parseFrontMatter(
    `${serializeFrontMatter(data)}\n${BODY}`,
  );

  assert.ok(hasFrontMatter);
  assert.deepEqual(parsed, data);
  assert.equal(body, BODY);
});

test('treats a file without front-matter as body only', () => {
  const { data, body, hasFrontMatter } = parseFrontMatter(BODY);

  assert.equal(hasFrontMatter, false);
  assert.deepEqual(data, {});
  assert.equal(body, BODY);
});

test('skips empty values instead of rendering blank fields', () => {
  const serialized = serializeFrontMatter({
    custom: 'demo-1-thing',
    branch: null,
    based_on: undefined,
    repos: [],
  });

  assert.equal(serialized, '---\ncustom: demo-1-thing\n---\n');
});

test('quotes only values that YAML would misread', () => {
  const serialized = serializeFrontMatter({
    plain: 'demo-1-thing',
    url: 'https://example.com/a/b',
    colon: 'title: with colon',
    reserved: 'true',
  });

  assert.match(serialized, /^plain: demo-1-thing$/m);
  assert.match(serialized, /^url: https:\/\/example\.com\/a\/b$/m);
  assert.match(serialized, /^colon: "title: with colon"$/m);
  assert.match(serialized, /^reserved: "true"$/m);
  assert.deepEqual(parseFrontMatter(serialized + '\n').data, {
    plain: 'demo-1-thing',
    url: 'https://example.com/a/b',
    colon: 'title: with colon',
    reserved: 'true',
  });
});

test('replaces an existing block and keeps the body untouched', () => {
  const original = `---\ncustom: demo-1-thing\nbranch: old\n---\n\n${BODY}`;
  const rewritten = writeFrontMatter(original, { custom: 'demo-1-thing', branch: 'new' });

  assert.equal(rewritten, `---\ncustom: demo-1-thing\nbranch: new\n---\n\n${BODY}`);
});

test('prepends a block to a file that has none', () => {
  const rewritten = writeFrontMatter(BODY, { custom: 'demo-1-thing' });

  assert.equal(rewritten, `---\ncustom: demo-1-thing\n---\n\n${BODY}`);
});

test('a patch keeps hand-written comments and fields the CLI does not know', () => {
  const original = `---
# why this task is stacked
custom: demo-1-thing
branch: old
notes:
  owner: someone
---

${BODY}`;

  const rewritten = writeFrontMatter(original, { custom: 'demo-1-thing', branch: 'new' });

  assert.match(rewritten, /^# why this task is stacked$/m, 'comment kept');
  assert.match(rewritten, /^branch: new$/m, 'patched field applied');
  assert.deepEqual(parseFrontMatter(rewritten).data.notes, { owner: 'someone' });
});

test('an empty value deletes the field', () => {
  const original = `---\ncustom: demo-1-thing\nbranch: old\nrepos:\n  - group/repo-a\n---\n\n${BODY}`;

  const rewritten = writeFrontMatter(original, { branch: null, repos: [] });

  assert.deepEqual(parseFrontMatter(rewritten).data, { custom: 'demo-1-thing' });
});

test('rejects a malformed block instead of parsing half of it', () => {
  assert.throws(
    () => parseFrontMatter('---\ncustom: [unclosed\n---\n\nbody\n'),
    /not valid YAML/,
  );
});

test('reads inline lists and comments written by hand', () => {
  const { data } = parseFrontMatter(
    '---\n# a comment\nrepos: [group/repo-a, group/repo-b]\nrole: coding\n---\n\nbody\n',
  );

  assert.deepEqual(data, { repos: ['group/repo-a', 'group/repo-b'], role: 'coding' });
});
