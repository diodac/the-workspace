import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import type { BrowserFindEvent } from '../shared/browser';
import { createBrowserFind } from './browser-find';

function fixture() {
  let ready = true;
  let requestId = 0;
  let foreground = true;
  let focus: 'host' | 'guest' = 'host';
  const events: BrowserFindEvent[] = [];
  const calls: Array<string> = [];
  const contents = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    isFocused: () => focus === 'guest',
    focus: () => { focus = 'guest'; },
    findInPage: (text: string) => { calls.push(text); return ++requestId; },
    stopFindInPage: (action: string) => { calls.push(action); },
  });
  const owner = {
    isFocused: () => foreground,
    webContents: {
      isFocused: () => focus === 'host',
      focus: () => { focus = 'host'; },
    },
  };
  const find = createBrowserFind(owner, contents, 'card', () => ready, event => events.push(event));
  const session = 'find-session';
  return {
    find, calls, events, session,
    open: (fromGuest = false) => find.command({ action: 'find-open', session, fromGuest }),
    query: (text: string) => find.command({ action: 'find-query', session, token: text, text }),
    finish: (id: number, matches: number) => contents.emit('found-in-page', {}, { requestId: id, finalUpdate: true, matches, activeMatchOrdinal: 1 }),
    startLoading: () => { ready = false; },
    stopLoading: () => { ready = true; find.resume(); },
    setFocus: (target: typeof focus, active = true) => { focus = target; foreground = active; },
    focus: () => focus,
    key(key: string, mac = process.platform === 'darwin') {
      let handled = false;
      contents.emit('before-input-event', { preventDefault: () => { handled = true; } }, {
        key, type: 'keyDown', meta: mac && key === 'f', control: !mac && key === 'f',
        alt: false, shift: false, isComposing: false, isAutoRepeat: false,
      });
      return handled;
    },
  };
}

function result(session: string, token: string, matches: number): BrowserFindEvent {
  return { id: 'card', kind: 'result', session, token, matches, active: 1 };
}

test('a subframe load defers find work and starts only the newest query when loading ends', () => {
  const f = fixture();
  f.open();
  f.query('old');
  f.startLoading();
  f.finish(1, 99); // The older result arrived before the next edit, but remains blocked.
  f.query('intermediate');
  f.query('latest');
  f.finish(1, 77); // Another old final during the load is not the pending query's result.
  assert.deepEqual(f.calls, ['old']);
  assert.deepEqual(f.events, []);

  f.stopLoading(); // No place event or change of card.
  f.find.resume(); // Another readiness notification must not repeat the request.
  assert.deepEqual(f.calls, ['old', 'latest']);
  f.finish(1, 66);
  assert.deepEqual(f.events, []);
  f.finish(2, 3);
  assert.deepEqual(f.events, [result(f.session, 'latest', 3)]);
});

test('a current final result received during loading is published on resume without a new search', () => {
  const f = fixture();
  f.open();
  f.query('only');
  f.startLoading();
  f.finish(1, 2);
  assert.deepEqual(f.events, []);
  f.stopLoading();
  f.find.resume();
  assert.deepEqual(f.calls, ['only']);
  assert.deepEqual(f.events, [result(f.session, 'only', 2)]);
});

test('reset for a main-frame navigation or hide discards both deferred queries and results', () => {
  for (const pending of [false, true]) {
    const f = fixture();
    f.open();
    f.query('old');
    f.startLoading();
    f.finish(1, 99);
    if (pending) f.query('pending');
    f.find.reset();
    f.stopLoading();
    f.finish(1, 99);
    assert.deepEqual(f.calls, ['old', 'clearSelection']);
    assert.deepEqual(f.events, [{ id: 'card', kind: 'reset', session: f.session }]);
  }
});

test('guest shortcuts and focus handoffs require the focused owner and available card', () => {
  const f = fixture();
  assert.equal(f.key('f'), false);
  f.setFocus('guest', false);
  assert.equal(f.key('f'), false);
  f.setFocus('guest');
  assert.equal(f.key('f', process.platform !== 'darwin'), false);
  assert.equal(f.key('f'), true);
  assert.deepEqual(f.events, [{ id: 'card', kind: 'shortcut' }]);
  f.setFocus('host');
  assert.throws(() => f.open(true), /no longer has focus/);
  f.setFocus('guest');
  f.open(true);
  assert.equal(f.focus(), 'host');
  f.query('text');
  f.find.command({ action: 'find-close', session: f.session, restorePageFocus: true });
  assert.equal(f.focus(), 'guest');
  assert.deepEqual(f.calls, ['text', 'clearSelection']);
  f.startLoading();
  assert.equal(f.key('f'), false);
});
