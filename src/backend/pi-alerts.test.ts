import assert from 'node:assert/strict';
import { test } from 'node:test';
import { alertPresentation, readAlertInput, type AlertSource } from '../shared/pi-alerts';
import { createPiAlerts } from './pi-alerts';

const source: AlertSource = { context: { kind: 'task', id: 'release' }, session: { kind: 'pi-session', key: 'lead' }, coreId: 'core', address: 't1' };
const update = { title: 'Rollout', message: '2 of 3 replicas ready', key: 'rollout' };

test('alert input is bounded plain text and default level is list-only', () => {
  assert.deepEqual(readAlertInput(update), { ...update, level: 'info' });
  for (const invalid of [{ level: 'urgent' }, { title: '' }, { message: 'A\nB' }, { message: 'm'.repeat(501) }, { key: 'spaces not allowed' }, { destination: 'someone' }]) {
    assert.throws(() => readAlertInput({ ...update, ...invalid }));
  }
  assert.deepEqual(['info', 'warning', 'critical'].map((level) => {
    const input = readAlertInput({ ...update, level });
    return [alertPresentation(input.level, true), alertPresentation(input.level, false)];
  }), [['list', 'list'], ['banner', 'system'], ['banner-sound', 'system-sound']]);
});

test('alerts group by terminal and key, announce escalations and keep read state for repeats', () => {
  const alerts = createPiAlerts('/workspace', 3);
  const first = alerts.report(source, { ...update, level: 'info' }).announce!;
  assert.equal(first.unread, true);
  assert.equal(alerts.markRead(first.id)?.alerts[0].unread, false);
  assert.equal(alerts.report(source, { ...update, level: 'info' }).snapshot.alerts[0].unread, false, 'Repeating an already read report does not add an unread entry');
  const warning = alerts.report(source, { ...update, level: 'warning' }).announce!;
  assert.equal(warning.id, first.id);
  assert.equal(warning.count, 3);
  assert.equal(warning.unread, true);
  assert.equal(alerts.markRead(warning.id)!.alerts[0].unread, false);
  const repeat = alerts.report(source, { ...update, message: 'Still 2 of 3', level: 'warning' });
  assert.equal(repeat.announce, undefined);
  assert.equal(repeat.snapshot.alerts[0].message, 'Still 2 of 3');
  assert.equal(repeat.snapshot.alerts[0].unread, false);
  const critical = alerts.report(source, { ...update, level: 'critical' }).announce!;
  assert.equal(critical.id, first.id);
  assert.equal(critical.unread, true);
  assert.notEqual(alerts.report({ ...source, address: 't2' }, { ...update, level: 'critical' }).announce!.id, first.id);
  assert.notEqual(alerts.report({ ...source, coreId: 'other' }, { ...update, level: 'critical' }).announce!.id, first.id);
  assert.equal(alerts.requestOpen(first.id)?.open?.id, first.id);
  assert.equal(alerts.consumeOpen(first.id)?.open, undefined);
  alerts.report(source, { ...update, key: undefined, level: 'info' });
  assert.equal(alerts.snapshot().alerts.length, 3);
  assert.equal(alerts.get(first.id), undefined);
  assert.notEqual(alerts.report(source, { ...update, level: 'warning' }).announce!.id, first.id);
});
