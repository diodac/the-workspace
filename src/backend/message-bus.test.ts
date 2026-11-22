import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MessageBus } from './message-bus';
import { createServer } from './server';

type Commands = { double: { request: number; response: number } };
type Events = { changed: number };

test('commands have a single handler and return an asynchronous result', async () => {
  const bus = new MessageBus<Commands, Events>();
  await assert.rejects(bus.execute('double', 4), /Unknown command/);
  bus.register('double', async (value) => value * 2);
  assert.throws(() => bus.register('double', (value) => value), /already registered/);
  assert.equal(await bus.execute('double', 4), 8);
});

test('event subscriptions are independent and all listeners run even if one fails', async () => {
  const bus = new MessageBus<Commands, Events>();
  const received: number[] = [];
  const listener = (value: number) => { received.push(value); };
  const unsubscribe = bus.subscribe('changed', listener);
  bus.subscribe('changed', listener);
  bus.subscribe('changed', () => { throw new Error('listener failed'); });

  await assert.rejects(bus.publish('changed', 1), AggregateError);
  unsubscribe();
  await assert.rejects(bus.publish('changed', 2), AggregateError);
  assert.deepEqual(received, [1, 1, 2]);
});

test('the backend can be called without Electron', async () => {
  assert.deepEqual(await createServer().getBackendStatus(), { state: 'ready' });
});
