import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canvasHoverHighlights, reduceCanvasHover, type CanvasHoverTarget } from './canvas-hover.mts';

const diagram = {
  nodes: ['web', 'api', 'db', 'cache', 'disk', 'isolated'].map(id => ({ id, labels: [], props: { name: id } })),
  edges: [['web', 'api'], ['api', 'db'], ['api', 'cache'], ['db', 'disk'], ['db', 'cache']].map(([from, to]) => ({
    id: `${from}-${to}`, from, to, label: 'CONNECTS', props: { description: '' },
  })),
};

function highlights(hover: CanvasHoverTarget | null, nodes: string[], edges: string[]) {
  assert.deepEqual(canvasHoverHighlights(diagram, hover), { nodes: new Set(nodes), edges: new Set(edges) });
}

test('card hover includes incoming and outgoing edges and only their direct neighbors', () => {
  highlights({ kind: 'node', id: 'api' }, ['api', 'web', 'db', 'cache'], ['web-api', 'api-db', 'api-cache']);
});

test('an isolated card is highlighted on its own', () => {
  highlights({ kind: 'node', id: 'isolated' }, ['isolated'], []);
});

test('edge hover includes just that edge and its two endpoints', () => {
  highlights({ kind: 'edge', id: 'api-db' }, ['api', 'db'], ['api-db']);
});

test('leaving the current target or editor clears hover, without clearing a newer target', () => {
  const node = { kind: 'node', id: 'api' } as const;
  const edge = { kind: 'edge', id: 'api-db' } as const;
  const overNode = reduceCanvasHover(null, { type: 'enter', target: node });
  const overEdge = reduceCanvasHover(overNode, { type: 'enter', target: edge });
  assert.equal(reduceCanvasHover(overEdge, { type: 'leave', target: node }), overEdge);
  highlights(reduceCanvasHover(overEdge, { type: 'leave', target: edge }), [], []);
  highlights(reduceCanvasHover(overNode, { type: 'clear' }), [], []);
});

test('a hover target removed by a diagram refresh does not highlight anything', () => {
  highlights({ kind: 'node', id: 'removed' }, [], []);
  highlights({ kind: 'edge', id: 'removed' }, [], []);
});
