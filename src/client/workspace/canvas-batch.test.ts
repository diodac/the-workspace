import test from 'node:test';
import assert from 'node:assert/strict';
import { batchLimit, listNames, planBatch, type CanvasBatch } from '../../shared/canvas-batch.mts';
import { emptyCanvas } from '../../shared/canvas.mts';
const base = { ...emptyCanvas, nodes: ['anchor', 'obstacle'].map(id => ({ id, props: { name: id }, labels: ['Node'], size: { width: 320, height: 190 } })), layout: { anchor: { x: -40, y: -70 }, obstacle: { x: 368, y: -70 } } };
const op: CanvasBatch = { kind: 'batch', anchor: 'anchor', names: listNames('1. Build\r\n\n- Deploy\n• Verify'), mode: 'branches', direction: 'LR' };
test('branch preview avoids resized cards, keeps input order, and does not change the document', () => {
  const before = structuredClone(base);
  const p = planBatch(base, op);
  assert.deepEqual(p.names, ['Build','Deploy','Verify']);
  assert.deepEqual(p.links.map(l => l.from), [-1,-1,-1]);
  assert.ok(p.positions[0].y >= 120);
  assert.ok(p.positions.every((pos,i) => pos.x === 368 && (!i || pos.y >= p.positions[i-1].y + 68)));
  assert.deepEqual(before, base);
});
test('empty canvas supports independent cards or sequence; branches need an anchor', () => {
  for (const mode of ['chain','separate'] as const) {
    const p = planBatch(emptyCanvas, { ...op, anchor: null, direction: 'TB', mode });
    assert.equal(p.links.length, mode === 'chain' ? 2 : 0);
    assert.ok(mode === 'chain' ? p.positions[1].y > p.positions[0].y : p.positions[1].x > p.positions[0].x);
  }
  assert.throws(() => planBatch(emptyCanvas, { ...op, anchor: null }), /starting card/);
  assert.throws(() => planBatch(base, { ...op, names: Array(batchLimit + 1).fill('X') }), /names/);
});
