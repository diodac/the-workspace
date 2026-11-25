import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePiResponseLink, parseTaskLink } from '../shared/workspace-links';

test('task links address one exact task ID in the current workspace', () => {
  assert.equal(parseTaskLink('workspace://task/nested_task-2.1'), 'nested_task-2.1');
  for (const href of [undefined, 'tasks/task', 'https://task/task', 'workspace://task/', 'workspace://task/Task',
    'workspace://task/./task', 'workspace://task/parent/task', 'workspace://task/a..b', 'workspace://task/a%2Fb',
    'workspace://task/task\n', 'workspace://task/task?view=briefing', 'workspace://task/task#briefing', 'workspace://task@external/task']) {
    assert.equal(parseTaskLink(href), undefined, href);
  }
});

test('Pi response links require the new scheme and both IDs', () => {
  assert.deepEqual(parsePiResponseLink('workspace://pi/response/session-id/entry.id'), { sessionId: 'session-id', entryId: 'entry.id' });
  for (const href of ['workspace-pi://response/session/entry', 'workspace://pi/response/session',
    'workspace://pi/response/session/entry\n', 'workspace://pi/response/session/entry#part', 'workspace://task/entry']) {
    assert.equal(parsePiResponseLink(href), undefined, href);
  }
});
