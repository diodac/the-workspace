import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canvasNodeLink } from './canvas-node-link';

test('PR and Jira titles are compact without changing their destinations', () => {
  const pr = 'https://github.com/org/project/pull/42/files#diff-123';
  assert.deepEqual(canvasNodeLink(pr), { href: pr, label: '#42', brand: 'github', accessibleLabel: 'GitHub pull request #42' });
  const issue = 'https://team.atlassian.net/browse/hcbc-38137?focusedCommentId=194';
  assert.deepEqual(canvasNodeLink(issue), { href: issue, label: 'HCBC-38137', brand: 'jira', accessibleLabel: 'Jira issue HCBC-38137' });
});

test('other web URLs keep their full address instead of borrowing a provider label', () => {
  for (const href of [
    'https://example.com/runbook',
    'https://github.com/org/project/issues/42',
    'https://github.com.example.com/org/project/pull/42',
    'https://atlassian.net.example.com/browse/ISSUE-42',
    'https://team.atlassian.net/wiki/spaces/OPS/pages/42',
  ]) assert.deepEqual(canvasNodeLink(` ${href} `), { href, label: href });
});

test('empty, invalid, credentialed and non-web values do not produce a link', () => {
  for (const value of [undefined, null, {}, 42, '', '  ', 'not a URL', '/relative-path', 'javascript:alert(1)', 'file:///tmp/file', 'https://someone:password@example.com/']) {
    assert.equal(canvasNodeLink(value), undefined);
  }
});
