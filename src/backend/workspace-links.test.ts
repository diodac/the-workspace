import assert from 'node:assert/strict';
import { test } from 'node:test';
import { livePiLink, parsePiNavigationLink, parsePiResponseLink, parseTaskLink, parseWorkspaceNavigationLink, piConversationLink, taskLink, terminalLink } from '../shared/workspace-links';

test('task links address one exact task ID in the current workspace', () => {
  assert.equal(parseTaskLink('workspace://task/nested_task-2.1'), 'nested_task-2.1');
  for (const href of [undefined, 'tasks/task', 'https://task/task', 'workspace://task/', 'workspace://task/Task',
    'workspace://task/./task', 'workspace://task/parent/task', 'workspace://task/a..b', 'workspace://task/a%2Fb',
    'workspace://task/task\n', 'workspace://task/task?view=briefing', 'workspace://task/task#briefing', 'workspace://task@external/task']) {
    assert.equal(parseTaskLink(href), undefined, href);
  }
});

test('a live Pi link has a distinct route from a child observer and a saved conversation', () => {
  const ref = { coreId: '0123456789abcdef0123456789abcdef', address: 't1xp' };
  assert.deepEqual(parseWorkspaceNavigationLink(taskLink('nested_task-2.1')), { kind: 'task', id: 'nested_task-2.1' });
  assert.deepEqual(parseWorkspaceNavigationLink(livePiLink(ref)), { kind: 'live-pi', ref });
  assert.deepEqual(parsePiNavigationLink(piConversationLink('session-id')), { kind: 'pi-conversation', sessionId: 'session-id' });
  for (const href of [terminalLink(ref), livePiLink(ref) + '?resume=1', livePiLink(ref) + '\n', livePiLink(ref).replace('t1xp', 'host/t1xp'),
    livePiLink(ref).replace(ref.coreId, 'previous'), 'workspace://pi/response/session/entry']) {
    assert.equal(parsePiNavigationLink(href), undefined, href);
  }
});

test('Pi response links require the new scheme and both IDs', () => {
  assert.deepEqual(parsePiResponseLink('workspace://pi/response/session-id/entry.id'), { sessionId: 'session-id', entryId: 'entry.id' });
  for (const href of ['workspace-pi://response/session/entry', 'workspace://pi/response/session',
    'workspace://pi/response/session/entry\n', 'workspace://pi/response/session/entry#part', 'workspace://task/entry']) {
    assert.equal(parsePiResponseLink(href), undefined, href);
  }
});
