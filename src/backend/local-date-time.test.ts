import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatLocalDateTime } from '../shared/local-date-time';

test('timestamps use ISO-style dates and the local 24-hour clock', () => {
  assert.equal(formatLocalDateTime(new Date(2026, 10, 23, 14, 25, 53).getTime()), '2026-11-23 14:25:53');
  assert.equal(formatLocalDateTime(new Date(2026, 0, 2, 0, 4, 5).getTime()), '2026-01-02 00:04:05');
  assert.equal(formatLocalDateTime(null), '—');
});
