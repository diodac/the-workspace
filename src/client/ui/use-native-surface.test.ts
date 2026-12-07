import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nativeSurfaceRetryMs, trackNativeSurfaceDrag, watchNativeSurface } from './use-native-surface';

const rect = { x: 10, y: 20, width: 400, height: 300 };
const flushReplies = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };

function fixture() {
  const frames = new Map<number, () => void>();
  let frameId = 0;
  let now = 0;
  let reads = 0;
  let observed: (() => void) | undefined;
  let dialog = false;
  let popover = false;
  const modal = { hasAttribute: () => false } as unknown as Element;
  const picker = { hasAttribute: (name: string) => name === 'data-radix-popper-content-wrapper' } as unknown as Element;
  const document = Object.assign(new EventTarget(), {
    hidden: false,
    querySelectorAll: (selector: string) => selector === '[data-native-surface-overlay]' ? []
      : [...(dialog ? [modal] : []), ...(popover ? [picker] : [])],
    defaultView: {
      innerWidth: 800, innerHeight: 600, devicePixelRatio: 1,
      performance: { now: () => now },
      requestAnimationFrame(fn: () => void) { frames.set(++frameId, fn); return frameId; },
      cancelAnimationFrame(id: number) { frames.delete(id); },
      ResizeObserver: class {
        constructor(fn: () => void) { observed = fn; }
        observe() {}
        disconnect() { observed = undefined; }
      },
    },
  });
  const element = { ownerDocument: document, getBoundingClientRect: () => { reads++; return { ...rect }; } };
  let current: ReturnType<typeof watchNativeSurface> | undefined;
  const drag = trackNativeSurfaceDrag(document as unknown as Document, () => current?.update());
  const sent: (typeof rect | null)[] = [];
  const covers: (Element | undefined)[] = [];
  const failures: boolean[] = [];
  let retryKey = 0;
  function watch(revision?: string, reply: (bounds: typeof rect | null) => Promise<boolean | void> | void = async () => true) {
    stop();
    current = watchNativeSurface(element as unknown as HTMLElement, drag.active, (bounds, cover) => {
      sent.push(bounds);
      covers.push(cover);
      return reply(bounds);
    }, revision ? { retryKey: () => retryKey, failed: value => failures.push(value) } : undefined);
  }
  function stop() { current?.dispose(); current = undefined; }
  async function frame(delay = 0) {
    now += delay;
    for (const [id, callback] of [...frames]) if (frames.delete(id)) callback();
    await flushReplies();
  }
  return { document, watch, stop, frame, reads: () => reads, sent, covers, picker, failures, retry: () => retryKey++,
    observe: () => observed?.(), dialog: (open: boolean) => { dialog = open; }, popover: (open: boolean) => { popover = open; },
    dispose: () => { stop(); drag.dispose(); } };
}

test('drag suppression survives a revision and visibility effect replacement until drop or cancel', async t => {
  const f = fixture();
  t.after(f.dispose);
  f.watch('source-before');
  await f.frame();
  assert.deepEqual(f.sent, [rect]);
  f.document.dispatchEvent(new Event('dragstart'));
  assert.equal(f.sent.at(-1), null);
  const from = f.sent.length;
  f.watch('source-after-null');
  f.observe(); // A ResizeObserver delivery cannot bring back a native view mid-drag.
  await f.frame(300);
  f.stop(); // The tab itself can also be hidden during the same drag.
  f.watch('same-card-shown-again');
  await f.frame(300);
  assert.ok(f.sent.length > from);
  assert.ok(f.sent.slice(from).every(bounds => bounds === null));
  f.document.dispatchEvent(new Event('drop'));
  await f.frame();
  assert.deepEqual(f.sent.at(-1), rect);

  const detachedSource = new EventTarget();
  const start = new Event('dragstart');
  Object.defineProperty(start, 'target', { value: detachedSource });
  f.document.dispatchEvent(start);
  f.watch('after-cancel-pending');
  await f.frame();
  assert.equal(f.sent.at(-1), null);
  detachedSource.dispatchEvent(new Event('dragend')); // Chromium's cancellation signal.
  await f.frame();
  assert.deepEqual(f.sent.at(-1), rect);
});

test('same geometry retries a refusal and a lost IPC, stops at budget, then recovers on demand', async t => {
  const f = fixture();
  t.after(f.dispose);
  let attempt = 0;
  f.watch('return-to-source', async () => {
    attempt++;
    if (attempt === 1) return false;
    if (attempt === 2) return new Promise(() => {});
    if (attempt === 3) throw new Error('dropped placement');
    return true;
  });
  await f.frame();
  await f.frame(nativeSurfaceRetryMs[0] - 1);
  assert.equal(attempt, 1);
  await f.frame(1);
  await f.frame(nativeSurfaceRetryMs[1]);
  assert.deepEqual(f.sent, [rect, rect, rect]);
  assert.ok(f.reads() >= 3, 'Each attempt reads current geometry');
  await f.frame(nativeSurfaceRetryMs[2]);
  await f.frame(10_000);
  assert.equal(attempt, 3);
  assert.deepEqual(f.failures, [true]);
  f.retry();
  await f.frame();
  await f.frame(10_000);
  assert.deepEqual(f.sent, [rect, rect, rect, rect]);
  assert.deepEqual(f.failures, [true, false]);
});

test('a hidden or covered card never retries positively and old responses cannot settle a new revision', async t => {
  const f = fixture();
  t.after(f.dispose);
  let resolve!: (value: boolean) => void;
  f.watch('old', () => new Promise(yes => { resolve = yes; }));
  await f.frame();
  const oldReply = resolve;
  f.watch('new', async () => false);
  await f.frame();
  oldReply(true);
  await flushReplies();
  const attempts = f.sent.length;
  await f.frame(nativeSurfaceRetryMs[0]);
  assert.equal(f.sent.length, attempts + 1, 'An old success must not stop retrying the new revision');
  assert.deepEqual(f.sent.at(-1), rect);
  f.dialog(true);
  await f.frame(nativeSurfaceRetryMs[1]);
  assert.equal(f.sent.at(-1), null);
  const covered = f.sent.length;
  await f.frame(10_000);
  assert.equal(f.sent.length, covered);
  f.dialog(false);
  f.document.hidden = true;
  f.document.dispatchEvent(new Event('visibilitychange'));
  await f.frame(10_000);
  assert.equal(f.sent.length, covered);
  f.stop();
  const hidden = f.sent.length;
  await f.frame(10_000);
  assert.equal(f.sent.length, hidden);
  assert.deepEqual(f.failures, []);
});

test('an overlay-only cover is distinguished from a drag, another overlay, or a tab hide', async t => {
  const f = fixture();
  t.after(f.dispose);
  f.watch('source');
  await f.frame();
  f.popover(true);
  await f.frame();
  assert.equal(f.covers.at(-1), f.picker);
  f.document.dispatchEvent(new Event('dragstart'));
  assert.equal(f.covers.at(-1), undefined);
  f.document.dispatchEvent(new Event('dragend'));
  await f.frame();
  assert.equal(f.covers.at(-1), f.picker);
  f.dialog(true);
  await f.frame();
  assert.equal(f.covers.at(-1), undefined);
  f.dialog(false);
  await f.frame();
  assert.equal(f.covers.at(-1), f.picker);
  f.stop();
  assert.deepEqual(f.sent, [rect, null, null, null, null, null, null]);
  assert.equal(f.covers.at(-1), undefined);
});

test('ordinary native surfaces continue to send only changed bounds', async t => {
  const f = fixture();
  t.after(f.dispose);
  f.watch(undefined, async () => false);
  assert.deepEqual(f.sent, [rect]);
  await f.frame(10_000);
  assert.deepEqual(f.sent, [rect]);
  f.document.dispatchEvent(new Event('dragstart'));
  assert.deepEqual(f.sent, [rect, null]);
  f.document.dispatchEvent(new Event('dragend'));
  await f.frame();
  assert.deepEqual(f.sent, [rect, null, rect]);
});
