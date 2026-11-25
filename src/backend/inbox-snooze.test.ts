import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inboxSnoozeOptions, isInboxSnoozeTime, localSnoozeFields, maxInboxSnooze, parseLocalSnooze } from '../shared/inbox-snooze';

const [halfHour, hour, threeHours, tomorrow, monday] = inboxSnoozeOptions.map(option => option.until);

test('relative snoozes preserve elapsed time and calendar snoozes use local 07:00', () => {
  const friday = new Date(2026, 10, 27, 23, 30).getTime();
  assert.deepEqual([halfHour(friday), hour(friday), threeHours(friday)].map(until => (until - friday) / 60_000), [30, 60, 180]);
  assert.deepEqual(localSnoozeFields(tomorrow(friday)), { date: '2026-11-28', time: '07:00' });
  assert.deepEqual(localSnoozeFields(monday(friday)), { date: '2026-11-30', time: '07:00' });
  assert.deepEqual(localSnoozeFields(monday(monday(friday))), { date: '2026-12-07', time: '07:00' });
});

test('custom snoozes preserve local date and time and reject invalid or unavailable dates', () => {
  const now = new Date(2026, 10, 27, 12).getTime();
  const timestamp = new Date(2026, 10, 28, 7, 35).getTime();
  assert.equal(parseLocalSnooze('2026-11-28', '07:35'), timestamp);
  assert.equal(parseLocalSnooze('2026-02-30', '07:35'), undefined);
  assert.equal(parseLocalSnooze('2026-11-28', '24:00'), undefined);
  assert.equal(isInboxSnoozeTime(timestamp, now), true);
  assert.equal(isInboxSnoozeTime(now, now), false);
  assert.equal(isInboxSnoozeTime(now + maxInboxSnooze, now), true);
  assert.equal(isInboxSnoozeTime(now + maxInboxSnooze + 1, now), false);
});
