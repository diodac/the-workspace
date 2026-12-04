import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createCanvasSessions, initialCanvasState, type CanvasSyncState } from './canvas-sync.mts';
import type { CanvasFileName, CanvasPositions, CanvasSnapshot } from '../../shared/canvas.mts';

const original = { x: 10, y: 20 };
const moved = { x: 50, y: 25 };
const elsewhere = { x: 10, y: 25 };
const canvas = (revision: string, layout: CanvasPositions = { api: original }): CanvasSnapshot => ({
  revision, diagram: { version: 1, layout, edges: [], nodes: Object.keys(layout).map(id => ({ id, labels: ['Service'], props: { name: id } })) },
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function fixture() {
  const reads: ReturnType<typeof deferred<CanvasSnapshot | null>>[] = [];
  const writes: ({ revision: string; positions: CanvasPositions } & ReturnType<typeof deferred<CanvasSnapshot>>)[] = [];
  let changed: (() => void) | undefined;
  let sessionsCreated = 0;
  const sessions = createCanvasSessions(() => {
    sessionsCreated++;
    return {
      read: () => { const request = deferred<CanvasSnapshot | null>(); reads.push(request); return request.promise; },
      write: (revision, positions) => {
        const request = deferred<CanvasSnapshot>();
        writes.push({ revision, positions, ...request });
        return request.promise;
      },
      watch: listener => { changed = listener; return () => { changed = undefined; }; },
    };
  });
  let state = initialCanvasState;
  const open = () => sessions.connect('/test', 'task', 'architecture.canvas.json', next => { state = next; });
  return {
    reads, writes, open,
    read: async (snapshot: CanvasSnapshot | null) => { reads.shift()!.resolve(snapshot); await setImmediate(); },
    write: async (revision: string, positions: CanvasPositions, result: CanvasSnapshot) => {
      const write = writes.shift()!;
      assert.equal(write.revision, revision);
      assert.deepEqual(write.positions, positions);
      write.resolve(result);
      await setImmediate();
    },
    diskChanged: () => { assert.ok(changed); changed(); },
    watching: () => !!changed,
    state: () => state,
    sessionsCreated: () => sessionsCreated,
  };
}

test('opening, a no-op movement and watching newer revisions never write to disk', async () => {
  const f = fixture();
  const view = f.open();
  const initial = canvas('initial');
  await f.read(initial);
  view.move({ api: original });
  assert.equal(f.reads.length, 0);
  f.diskChanged();
  f.diskChanged();
  assert.equal(f.reads.length, 1, 'Only one watch read can be in flight');
  await f.read(canvas('superseded'));
  assert.equal(f.state().canvas, initial);
  const next = canvas('next');
  await f.read(next);
  f.diskChanged();
  await f.read(canvas('next'));
  assert.equal(f.state().canvas, next);
  assert.equal(f.writes.length, 0);
});

test('during a drag the watcher leaves the canvas alone; a no-op release catches up without writing', async () => {
  const f = fixture();
  const view = f.open();
  const base = canvas('base');
  await f.read(base);
  assert.equal(view.startDrag(), true);
  f.diskChanged();
  const external = canvas('external', { api: moved });
  await f.read(external);
  assert.equal(f.state().diskPending, true);
  assert.equal(f.state().canvas, base);
  assert.equal(f.writes.length, 0);
  view.finishDrag({ api: original });
  await f.read(external);
  assert.equal(f.state().canvas, external);
  assert.equal(f.state().diskPending, false);
  assert.equal(f.writes.length, 0);
});

test('release merges remote additions and fences old watch reads and its own notification', async () => {
  const f = fixture();
  const view = f.open();
  const base = canvas('base');
  await f.read(base);
  assert.equal(view.startDrag(), true);
  f.diskChanged();
  view.finishDrag({ api: moved });
  assert.equal(f.reads.length, 2);
  const db = { x: 400, y: 20 };
  const remote = canvas('remote', { api: original, db });
  f.diskChanged();
  await f.read(canvas('stale-watch', { api: elsewhere }));
  assert.deepEqual(f.state().canvas?.diagram.layout, { api: moved });
  await f.read(remote);
  assert.equal(f.state().saving, true);
  const merged = canvas('merged', { api: moved, db });
  await f.write('remote', { api: moved }, merged);
  assert.equal(f.state().canvas, merged);
  assert.equal(f.state().notice, 'Autosaved and merged disk changes.');
  await f.read(merged);
  assert.equal(f.state().canvas, merged);
  f.diskChanged();
  const newer = canvas('newer', { api: moved, db: elsewhere });
  await f.read(newer);
  assert.equal(f.state().canvas, newer);
  assert.equal(f.writes.length, 0);
});

test('serial gestures retain newer moves, including reversals, and never write mid-drag', async () => {
  const f = fixture();
  const view = f.open();
  const base = canvas('base', { api: original, web: original });
  await f.read(base);
  assert.equal(view.startDrag(), true);
  view.finishDrag({ api: moved });
  await f.read(base);
  // The keyboard or Auto-layout can queue a whole selection while the first write is outstanding.
  view.move({ api: elsewhere, web: moved });
  view.move({ api: original });
  assert.equal(f.reads.length, 0);
  assert.equal(view.startDrag(), true);
  const first = canvas('first', { api: moved, web: original, db: original });
  await f.write('base', { api: moved }, first);
  assert.equal(f.reads.length, 0, 'Wait for release before flushing the queue');
  assert.deepEqual(f.state().canvas?.diagram.layout, { api: original, web: moved });
  view.finishDrag({ web: elsewhere });
  await f.read(first);
  const last = canvas('last', { api: original, web: elsewhere, db: original });
  await f.write('first', { api: original, web: elsewhere }, last);
  assert.equal(f.state().canvas, last);
  assert.equal(f.state().unsaved, false);
  assert.equal(f.reads.length, 0);
});

test('a previous acknowledgement never rebases a different node the user moved against an older view', async () => {
  for (const [layout, message] of [
    [{ api: moved, web: elsewhere }, /web was moved to a different position on disk/],
    [{ api: moved }, /web was deleted on disk/],
  ] as const) {
    const f = fixture();
    const view = f.open();
    await f.read(canvas('base', { api: original, web: original }));
    view.move({ api: moved });
    const { api: _api, ...rest } = layout;
    await f.read(canvas('edited', { ...rest, api: original }));
    view.move({ web: moved });
    const first = canvas('first', layout);
    await f.write('edited', { api: moved }, first);
    await f.read(first);
    assert.match(String(f.state().saveError), message);
    assert.deepEqual(f.state().canvas?.diagram.layout, { api: moved, web: moved });
    assert.equal(f.state().unsaved, true);
    assert.equal(f.writes.length, 0);
  }
});

test('different destinations or deletion reject a whole batch; identical destinations use a checked no-op', async () => {
  for (const latest of [canvas('different', { api: elsewhere, web: original }), canvas('deleted', { web: original }), null]) {
    const f = fixture();
    const view = f.open();
    await f.read(canvas('base', { api: original, web: original }));
    view.move({ api: moved, web: moved });
    await f.read(latest);
    assert.match(String(f.state().saveError), /different position on disk|was deleted on disk|file was removed from disk/);
    assert.equal(f.writes.length, 0);
    assert.equal(f.state().unsaved, true);
  }
  const f = fixture();
  const view = f.open();
  await f.read(canvas('base'));
  view.move({ api: moved });
  const same = canvas('identical', { api: moved });
  await f.read(same);
  await f.write('identical', {}, same);
  assert.equal(f.state().canvas, same);
  assert.equal(f.state().unsaved, false);
});

test('a failed autosave retains subsequent positions without looping; retry and discard are explicit', async () => {
  const f = fixture();
  const view = f.open();
  const base = canvas('base');
  await f.read(base);
  view.move({ api: moved });
  await f.read(base);
  const error = new Error('Another canvas write is in progress.');
  f.writes.shift()!.reject(error);
  await setImmediate();
  assert.equal(f.state().saveError, error);
  view.move({ api: elsewhere });
  assert.equal(f.reads.length, 0, 'New gestures must not restart a failed save');
  f.diskChanged();
  await f.read(base);
  assert.equal(f.reads.length, 0, 'Watch notifications must not restart a failed save');
  assert.equal(f.state().saveError, error);
  view.refresh();
  assert.equal(f.reads.length, 0, 'Refresh may not discard an unsaved draft implicitly');
  view.retry();
  await f.read(base);
  f.writes.shift()!.reject(error);
  await setImmediate();
  assert.deepEqual(f.state().canvas?.diagram.layout, { api: elsewhere });
  assert.equal(f.state().unsaved, true);
  void view.refresh(true);
  f.reads.shift()!.reject(new Error('Invalid JSON'));
  await setImmediate();
  assert.deepEqual(f.state().canvas?.diagram.layout, { api: elsewhere }, 'Discard only after loading a valid replacement');
  assert.equal(f.state().saveError, error);
  void view.refresh(true);
  await f.read(base);
  assert.equal(f.state().canvas, base);
  assert.equal(f.state().unsaved, false);
  assert.equal(f.state().saveError, undefined);
});

test('closing a view neither cancels its in-flight read nor loses a queued completed gesture', async () => {
  const f = fixture();
  const view = f.open();
  const base = canvas('base');
  await f.read(base);
  view.move({ api: moved });
  view.move({ api: elsewhere });
  assert.equal(view.startDrag(), true);
  view.close();
  assert.equal(f.watching(), false);
  await f.read(base);
  const first = canvas('first', { api: moved });
  await f.write('base', { api: moved }, first);
  await f.read(first);
  const last = canvas('last', { api: elsewhere });
  await f.write('first', { api: elsewhere }, last);
  f.open();
  assert.equal(f.sessionsCreated(), 2, 'The settled background session can be evicted');
  await f.read(last);
  assert.equal(f.state().canvas, last);
});

test('reopening a task recovers an autosave that failed while the view was closed', async () => {
  const f = fixture();
  const view = f.open();
  const base = canvas('base');
  await f.read(base);
  view.move({ api: moved });
  view.close();
  await f.read(base);
  f.writes.shift()!.reject(new Error('File is locked.'));
  await setImmediate();
  const reopened = f.open();
  assert.equal(f.sessionsCreated(), 1);
  assert.match(String(f.state().saveError), /locked/);
  assert.deepEqual(f.state().canvas?.diagram.layout, { api: moved });
  await f.read(base);
  assert.equal(f.writes.length, 0, 'Reopening does not retry implicitly');
  reopened.retry();
  await f.read(base);
  const saved = canvas('saved', { api: moved });
  await f.write('base', { api: moved }, saved);
  assert.equal(f.state().canvas, saved);
  assert.equal(f.state().saveError, undefined);
});

test('bad files keep the current view, deletion/re-creation works, and closing fences watch results', async () => {
  const f = fixture();
  const view = f.open();
  const base = canvas('base');
  await f.read(base);
  f.diskChanged();
  f.reads.shift()!.reject(new Error('Invalid JSON'));
  await setImmediate();
  assert.equal(f.state().canvas, base);
  assert.match(String(f.state().readError), /Invalid JSON/);
  f.diskChanged();
  await f.read(null);
  assert.equal(f.state().canvas, null);
  assert.equal(f.state().readError, undefined);
  f.diskChanged();
  await f.read(base);
  f.diskChanged();
  view.close();
  await f.read(canvas('too late'));
  assert.equal(f.state().canvas, base);
});

test('switching files keeps the first file’s in-flight save and failed draft isolated', async () => {
  const first = 'first.canvas.json', second = 'second.canvas.json';
  const base = canvas('base');
  const firstWrite = deferred<CanvasSnapshot>();
  const watchers = new Map<CanvasFileName, () => void>();
  const reads: CanvasFileName[] = [];
  const writes: CanvasFileName[] = [];
  let secondDisk = base;
  const sessions = createCanvasSessions((_root, _task, file) => ({
    read: async () => {
      reads.push(file);
      return file === first ? base : secondDisk;
    },
    write: async (revision, positions) => {
      writes.push(file);
      if (file === first) return firstWrite.promise;
      assert.equal(revision, 'second edit');
      secondDisk = canvas('second saved', positions);
      return secondDisk;
    },
    watch: listener => { watchers.set(file, listener); return () => { watchers.delete(file); }; },
  }));
  const state = new Map<CanvasFileName, CanvasSyncState>();
  const open = (file: CanvasFileName) => sessions.connect('/test', 'task', file, next => state.set(file, next));
  const viewA = open(first);
  const viewB = open(second);
  await setImmediate();
  viewA.move({ api: moved });
  await setImmediate();
  assert.equal(state.get(first)?.saving, true);

  reads.length = 0;
  secondDisk = canvas('second edit');
  watchers.get(second)!();
  await setImmediate();
  assert.deepEqual(reads, [second]);
  assert.deepEqual(state.get(first)?.canvas?.diagram.layout, { api: moved });
  assert.equal(state.get(second)?.canvas, secondDisk);
  viewB.move({ api: elsewhere });
  await setImmediate();
  assert.deepEqual(writes, [first, second]);
  assert.equal(state.get(second)?.canvas, secondDisk);
  assert.equal(state.get(second)?.unsaved, false);

  viewA.close();
  firstWrite.reject(new Error('File is locked.'));
  await setImmediate();
  const reopened = open(first);
  await setImmediate();
  assert.match(String(state.get(first)?.saveError), /locked/);
  assert.deepEqual(state.get(first)?.canvas?.diagram.layout, { api: moved });
  assert.equal(state.get(second)?.saveError, undefined);
  assert.deepEqual(state.get(second)?.canvas?.diagram.layout, { api: elsewhere });
  reopened.close();
  viewB.close();
});
