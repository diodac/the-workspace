import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inboxDeadlinePhase } from '../shared/inbox-deadline';

test('deadlines switch at exactly one hour and five minutes and stay red after expiry', () => {
  const deadline = 4_000_000;
  assert.deepEqual(inboxDeadlinePhase(deadline, deadline - 3_600_001), { tone: 'info', overdue: false, next: deadline - 3_600_000 });
  assert.deepEqual(inboxDeadlinePhase(deadline, deadline - 3_600_000), { tone: 'warning', overdue: false, next: deadline - 300_000 });
  assert.equal(inboxDeadlinePhase(deadline, deadline - 300_001).tone, 'warning');
  assert.deepEqual(inboxDeadlinePhase(deadline, deadline - 300_000), { tone: 'danger', overdue: false, next: deadline });
  assert.deepEqual(inboxDeadlinePhase(deadline, deadline), { tone: 'danger', overdue: true });
  assert.deepEqual(inboxDeadlinePhase(deadline, deadline + 1), { tone: 'danger', overdue: true });
});
