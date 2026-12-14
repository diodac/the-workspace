import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspectRenderedCanvas } from './canvas-inspection';

const box = (left: number, top: number, width: number, height: number) => ({ left, top, right: left + width, bottom: top + height });
const card = (id: string, rect: ReturnType<typeof box>, titleHeight = 16, labelWidth = 100) => ({
  dataset: { id }, getBoundingClientRect: () => rect,
  querySelector: (selector: string) => selector === '.canvas-card-title'
    ? { clientHeight: 16, scrollHeight: titleHeight, clientWidth: 100, scrollWidth: 100 }
    : { clientHeight: 16, scrollHeight: 16, clientWidth: 100, scrollWidth: labelWidth },
});
const caption = (id: string, rect: ReturnType<typeof box>, visibility = 'visible') => ({
  dataset: { canvasCaption: id }, getBoundingClientRect: () => rect, visibility,
});
function host(nodes: ReturnType<typeof card>[], captions: ReturnType<typeof caption>[]) {
  return {
    querySelectorAll: (selector: string) => selector === '[data-canvas-caption-placed]' ? captions : nodes,
    ownerDocument: { defaultView: { getComputedStyle: (element: ReturnType<typeof caption>) => ({ visibility: element.visibility }) } },
  } as unknown as HTMLElement;
}

test('inspection reports IDs for clipped text, overlapping cards and visible caption collisions, not touching or hidden boxes', () => {
  const layout = host([
    card('a', box(-100, -50, 20, 40), 32), card('b', box(-80, -60, 30, 50), 16, 200), card('c', box(-70, -50, 10, 40)),
  ], [caption('e1', box(-103, -45, 4, 10)), caption('e2', box(-120, -45, 20, 10)), caption('e3', box(-101, -45, 4, 10), 'hidden')]);
  assert.deepEqual(inspectRenderedCanvas(layout), { truncated: false, problems: [
    { kind: 'clipped-title', nodeId: 'a' }, { kind: 'clipped-labels', nodeId: 'b' },
    { kind: 'overlapping-cards', nodeIds: ['b', 'c'] }, { kind: 'caption-overlaps-card', edgeId: 'e1', nodeId: 'a' },
  ] });
});

test('dense diagnostics have a bounded result and mark omitted problems', () => {
  const layout = host(Array.from({ length: 42 }, (_, i) => card(`id-${i}`, box(0, 0, 100, 50))), []);
  const report = inspectRenderedCanvas(layout);
  assert.equal(report.problems.length, 200);
  assert.equal(report.truncated, true);
});
