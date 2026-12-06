import test from 'node:test';
import assert from 'node:assert/strict';
import { traceCanvas } from './canvas-trace.mts';
const edges = [['A','B'], ['A','B'], ['B','C'], ['C','B'], ['D','A'], ['A','C']].map(([from,to], i) => ({ id: `${i}`, from, to }));
test('trace respects direction, handles cycles and includes parallel relations', () => {
  const out = traceCanvas(edges, 'A', 'outgoing');
  assert.deepEqual([...out.nodes], ['A','B','C']);
  assert.deepEqual(out.edges, new Set(['0','1','2','3','5']));
  assert.deepEqual([...traceCanvas(edges, 'A', 'incoming').nodes], ['A','D']);
});
test('shortest directed path excludes detours and distinguishes unreachable destinations', () => {
  assert.deepEqual(traceCanvas(edges, 'D', 'path', 'C').path, ['4','5']);
  assert.deepEqual(traceCanvas(edges, 'A', 'path', 'B').path, ['0']);
  assert.equal(traceCanvas(edges, 'C', 'path', 'A').found, false);
  assert.equal(traceCanvas([], 'A', 'path', 'A').found, true);
  assert.equal(traceCanvas([], 'A', 'path').found, false);
});
