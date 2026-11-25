import assert from 'node:assert/strict';
import { test } from 'node:test';
import { patchReview } from '../shared/git-review';

const request = { repo: 'worktrees/other/api', path: 'src/run.ts', side: 'index' } as const;
const patch = ['--- a/src/run.ts', '+++ b/src/run.ts', '@@ -8,2 +9,3 @@', ' context', '-repeat', '+repeat', '+added', '@@ -31 +42 @@', '-next', '+last'].join('\n');

test('diff notes distinguish duplicate content, checkout, side and hunk coordinates', () => {
  function review(text: string, rendered = true) {
    const start = patch.indexOf(text) + 1;
    return patchReview(request, patch, start, start + text.length - 1, rendered);
  }
  assert.equal(review('-repeat')?.target.location, 'old 9');
  assert.equal(review('+repeat')?.target.location, 'new 10');
  assert.equal(review(' context')?.target.location, 'old 8, new 9');
  assert.equal(review('+last')?.target.location, 'new 42');
  const selected = review('+repeat\n+added');
  assert.equal(selected?.target.quote, 'repeat\nadded');
  assert.equal(selected?.target.location, 'new 10–11');
  assert.equal(selected?.source.label, 'worktrees/other/api/src/run.ts [staged]');
  assert.equal(review('+repeat\n+added', false)?.target.quote, 'repeat\n+added');
  assert.equal(patchReview(request, patch, 0, 3)?.target.location, 'patch 1');
  assert.equal(review('+added\n@@ -31 +42 @@\n-next'), undefined);
});

test('rejects malformed, stale out-of-bounds and oversized quote offsets', () => {
  for (const [start, end] of [[-1, 1], [1, Infinity], [1.5, 2], [0, patch.length + 1], [4, 4], [5, 3]]) assert.equal(patchReview(request, patch, start, end), undefined);
  assert.equal(patchReview(request, 'a'.repeat(33_000), 0, 33_000), undefined);
});
