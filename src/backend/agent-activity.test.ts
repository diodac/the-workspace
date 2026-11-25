import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activityFromReport } from './terminal/activity';
import { trackCompletedTurn } from './terminal/completed-turn';

const question = { state: 'blocked', kind: 'question' };

test('pending questions are independent of the root agent work state', () => {
  for (const state of ['working', 'done'] as const) {
    assert.deepEqual(activityFromReport({ status: { state }, records: { question } }), { state, question: true });
    assert.deepEqual(activityFromReport({ status: { state }, records: {} }), { state, question: false });
  }
});

test('workspace question records carry an occurrence ID without exposing question text', () => {
  const id = 'wq-123456781234123412341234';
  assert.deepEqual(activityFromReport({ status: { state: 'working' }, records: { [id]: question } }),
    { state: 'working', question: true, questionId: id });
  assert.deepEqual(activityFromReport({ status: { state: 'working' }, records: { [id]: { state: 'clear' } } }),
    { state: 'working', question: false });
});

test('plain idle, permission blocking and an exited process are distinct', () => {
  assert.deepEqual(activityFromReport({ status: { state: 'idle' } }), { state: 'idle', question: false });
  assert.deepEqual(activityFromReport({ status: { state: 'blocked', kind: 'permission' } }), { state: 'blocked', question: false });
  assert.deepEqual(activityFromReport({ status: question }), { state: 'blocked', question: true });
  assert.deepEqual(activityFromReport({ state: 'finished', status: question }), { state: 'exited', question: false });
  assert.deepEqual(activityFromReport({ state: 'lost', status: question }), { state: 'unknown', question: false });
});

test('only a newly completed working turn asks for a notification', () => {
  const completed = trackCompletedTurn();
  const send = (state: Parameters<typeof completed>[0]['state'], live = true) => completed({ state, question: false }, live);
  assert.equal(send('done', false), false);
  assert.equal(send('working', false), false);
  assert.equal(send('blocked'), false);
  assert.equal(send('done'), true);
  assert.equal(send('done'), false);
  assert.equal(send('working'), false);
  assert.equal(send('done', false), false);
  assert.equal(send('working'), false);
  assert.equal(send('exited'), false);
});
