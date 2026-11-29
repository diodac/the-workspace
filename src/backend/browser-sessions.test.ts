import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createBrowserSessions } from '../electron/browser-sessions';

const socket = () => new AbortController().signal;
const gate = () => {
  let open!: () => void;
  const pending = new Promise<void>((resolve) => { open = resolve; });
  return { pending, open };
};

test('Browser remembers a token ended before its first request without disturbing the active conversation', async () => {
  const sessions = createBrowserSessions();
  const a = randomUUID(), b = randomUUID(), unseen = randomUUID();
  sessions.end(a);
  const firstB = await sessions.run(b, socket(), async ({ session }) => session);
  await assert.rejects(sessions.run(a, socket(), async () => assert.fail('retired token was dispatched')), /session ended/);
  sessions.end(unseen); // Also exercise an unknown end while B is active.
  await assert.rejects(sessions.run(unseen, socket(), async () => assert.fail('retired token was dispatched')), /session ended/);
  const secondB = await sessions.run(b, socket(), async ({ session }) => session);
  assert.equal(secondB, firstB);
  assert.equal(secondB.aborted, false);
});

test('Browser does not forget retired tokens at the capacity limit or let a legacy request take over', async () => {
  const sessions = createBrowserSessions();
  const retired = randomUUID(), live = randomUUID();
  sessions.end(retired);
  await sessions.run(live, socket(), async () => {});
  for (let i = 0; i < 4096; i++) sessions.end(randomUUID());
  await assert.rejects(sessions.run(retired, socket(), async () => {}), /session ended/);
  await assert.rejects(sessions.run(undefined, socket(), async () => {}), /session ended/);
  await assert.rejects(sessions.run(randomUUID(), socket(), async () => {}), /session limit/);
  assert.equal(await sessions.run(live, socket(), async ({ signal }) => signal.aborted), false);
  sessions.end(live);
  await assert.rejects(sessions.run(live, socket(), async () => {}), /session limit|session ended/);
});

test('Browser aborts old work as soon as the epoch ends but waits for real cleanup before entering a new epoch', async () => {
  const sessions = createBrowserSessions();
  const a = randomUUID(), b = randomUUID(), c = randomUUID();
  const dispatched = gate(), renderer = gate();
  let field = '';
  const wait = sessions.run(a, socket(), async ({ signal, rejectEarly }) => {
    signal.addEventListener('abort', () => rejectEarly(signal.reason), { once: true });
    dispatched.open();
    await renderer.pending;
    field = 'already dispatched';
    signal.throwIfAborted();
  });
  await dispatched.pending;
  assert.equal(await sessions.run(a, socket(), async () => field), '', 'another operation in the same epoch is independent');
  sessions.end(a);
  await assert.rejects(wait, /session ended/);
  const cancelled = new AbortController();
  const abandoned = sessions.run(b, cancelled.signal, async () => assert.fail('disconnected work was dispatched'));
  cancelled.abort(new Error('disconnected'));
  await assert.rejects(abandoned, /disconnected/);
  const superseded = sessions.run(b, socket(), async () => assert.fail('superseded work was dispatched'));
  let observed: string | undefined;
  const next = sessions.run(c, socket(), async () => { observed = field; return field; });
  await assert.rejects(superseded, /session ended/);
  assert.equal(observed, undefined);
  renderer.open();
  assert.equal(await next, 'already dispatched');
});
