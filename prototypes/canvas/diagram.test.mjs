import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { NodeChangeset, Position } from '@xyflow/react';
import { canvasCardRadius, distributePorts, floatingEdgeEndpoints, orthogonalEdgeGeometry } from '../../src/client/workspace/canvas-edge-geometry.mts';
import { addLinked, arrangeCanvas, arrangeCanvasSelection, canonical, canvasPositionPatch, card, inferLayoutDirection, inspect, maxCoordinate, move, validate } from '../../src/shared/canvas.mts';
import { load, save } from '../../src/backend/canvas-file.mts';

const apiId = '01a23c3b-348c-7b46-9400-e2397f738716';
const webId = '01a23c3b-348c-7996-9611-9fe7ab5b8b0a';
const dbId = '01a23c3b-348d-71b9-964b-ad46c1e503c3';
const redisId = '01a23c3b-348d-785e-aab3-e0d024a79d1d';
const cacheId = '01a23c3b-348d-7ecd-832a-fda2dae96ee3';
const s3Id = '01a23c3b-348d-74c0-ba4b-9cd466081f9d';

const sample = readFileSync(new URL('./example.canvas.json', import.meta.url), 'utf8');
const operation = JSON.parse(readFileSync(new URL('./add-db.json', import.meta.url), 'utf8'));
operation.node.id = dbId; operation.edge.to = dbId;
const example = () => validate(JSON.parse(sample));

function localFile(t, content) {
  const dir = mkdtempSync(fileURLToPath(new URL('./.test-', import.meta.url)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'test.canvas.json');
  writeFileSync(file, content);
  return file;
}

test('only UUIDv7 is accepted for node identity', () => {
  for (const id of ['api', apiId.replace('-7', '-4'), apiId.replace(/-9([0-9a-f]{3})-/, '-0$1-')]) {
    const diagram = example();
    diagram.nodes[0].id = id;
    assert.throws(() => validate(diagram), /UUIDv7/);
  }
});

test('drag across the origin, save and reopen without shifting other cards', t => {
  const file = localFile(t, sample);
  const before = load(file);
  const patch = canvasPositionPatch(before.diagram.layout, [{ id: apiId, position: { x: -145.7, y: -84.2 } }]);
  save(file, before, move(before.diagram, patch));
  assert.deepEqual(load(file).diagram.layout, { ...before.diagram.layout, [apiId]: { x: -146, y: -84 } });
});

test('canonical writing ignores insertion order, but preserves JSON array order in props', () => {
  assert.equal(canonical(example()), sample);
  const diagram = addLinked(example(), operation);
  diagram.nodes[0].props.extra = { b: { z: 1, a: 2 }, a: [2, 1] };
  const reordered = structuredClone(diagram);
  reordered.nodes.reverse();
  reordered.edges.reverse();
  reordered.layout = Object.fromEntries(Object.entries(reordered.layout).reverse());
  reordered.nodes.at(-1).props.extra = { a: [2, 1], b: { a: 2, z: 1 } };
  assert.equal(canonical(reordered), canonical(diagram));
  reordered.nodes.at(-1).props.extra.a.reverse();
  assert.notEqual(canonical(reordered), canonical(diagram));
});

test('move, reopen, add by ID, reopen, move again, preserving unrelated data', t => {
  const file = localFile(t, sample);
  const initial = load(file);
  const moved = move(initial.diagram, { [apiId]: { x: 420, y: 130 } });
  save(file, initial, moved);
  const before = load(file);
  assert.deepEqual(before.diagram, moved);
  const after = addLinked(before.diagram, operation);
  save(file, before, after);
  const reopened = load(file);
  assert.deepEqual(reopened.diagram.nodes.find(n => n.id === dbId), operation.node);
  assert.deepEqual(reopened.diagram.edges.find(e => e.id === 'api-to-db'), operation.edge);
  const { [dbId]: db, ...remainingLayout } = reopened.diagram.layout;
  assert.equal(db.y, before.diagram.layout[apiId].y);
  assert.ok(db.x - before.diagram.layout[apiId].x - card.width >= 160 + 16);
  assert.deepEqual({ ...reopened.diagram, layout: remainingLayout,
    nodes: reopened.diagram.nodes.filter(n => n.id !== dbId),
    edges: reopened.diagram.edges.filter(e => e.id !== 'api-to-db') }, before.diagram);
  const edited = move(reopened.diagram, { [dbId]: { x: 680, y: 260 } });
  save(file, reopened, edited);
  assert.deepEqual(load(file).diagram, edited);
});

test('saving without edits leaves even noncanonical JSON byte for byte unchanged', t => {
  for (const original of [sample, JSON.stringify(example()) + '\r\n']) {
    const file = localFile(t, original);
    const before = load(file);
    assert.equal(save(file, before, move(before.diagram, {})).etag, before.etag);
    assert.deepEqual(readFileSync(file), Buffer.from(original));
  }
});

test('Dagre places a branch without moving the manual cards in its way', () => {
  const slot = addLinked(example(), operation).layout[dbId];
  const diagram = move(example(), { [webId]: slot });
  const placed = addLinked(diagram, operation);
  assert.deepEqual(placed.layout, { ...diagram.layout, [dbId]: { x: slot.x, y: slot.y + card.height + 36 } });
  assert.equal(canonical(placed), canonical(addLinked(diagram, operation)));
});

test('auto-layout reserves horizontal space for the full edge caption', () => {
  const diagram = example();
  const edge = diagram.edges[0];
  const layout = arrangeCanvas(diagram, item => {
    assert.equal(item.id, edge.id);
    return { width: 160, height: 72 };
  });
  assert.ok(layout[edge.to].x - layout[edge.from].x - card.width >= 160 + 16);
});

test('reopening a saved fan recovers its layout direction without arranging it again', () => {
  const diagram = addLinked(addLinked(example(), operation), {
    node: { id: redisId, labels: ['Cache'], props: { name: 'Redis' } },
    edge: { id: 'uses', from: apiId, to: redisId, label: 'USES', props: { description: 'Cache' } },
  });
  for (const direction of ['TB', 'LR']) {
    const saved = move(diagram, arrangeCanvas(diagram, undefined, direction));
    assert.equal(inferLayoutDirection(JSON.parse(canonical(saved))), direction);
  }
});

test('vertical auto-layout stacks Web above API with room for the wrapped caption', () => {
  const diagram = example();
  const vertical = arrangeCanvas(diagram, () => ({ width: 140, height: 72 }), 'TB');
  assert.equal(vertical[webId].x, vertical[apiId].x);
  assert.ok(vertical[apiId].y - vertical[webId].y >= card.height + 72);
  assert.deepEqual(arrangeCanvas(diagram, undefined, 'LR'), arrangeCanvas(diagram));
});

test('explicit Dagre layout follows relations, separates siblings and ignores input order', () => {
  const start = move(example(), { [apiId]: { x: 45, y: 680 } });
  const withDb = addLinked(start, operation);
  const diagram = addLinked(withDb, {
    node: { id: cacheId, labels: ['Storage'], props: { name: 'Cache' } },
    edge: { id: 'api-to-cache', from: apiId, to: cacheId, label: 'USES', props: { description: 'Caches results' } },
  });
  const layout = arrangeCanvas(diagram);
  assert.ok(layout[webId].x + card.width < layout[apiId].x);
  assert.ok(layout[apiId].x + card.width < layout[dbId].x);
  assert.equal(layout[dbId].x, layout[cacheId].x);
  assert.ok(Math.abs(layout[dbId].y - layout[cacheId].y) >= card.height);
  assert.deepEqual(arrangeCanvas({ ...diagram, nodes: [...diagram.nodes].reverse(), edges: [...diagram.edges].reverse() }), layout);
  assert.deepEqual(arrangeCanvas(move(diagram, layout)), layout);
  assert.deepEqual(diagram.layout[apiId], { x: 45, y: 680 });
});

test('auto-layout anchors the selected subgraph and preserves the rest of the diagram', () => {
  const diagram = addLinked(example(), operation);
  const selection = new Set([webId, apiId]);
  const measured = [];
  const positions = arrangeCanvasSelection(diagram, selection, edge => { measured.push(edge.id); }, 'TB');
  assert.deepEqual(measured, ['web-to-api'], 'Edges outside the selected subgraph do not affect layout');
  assert.deepEqual(Object.keys(positions).sort(), [apiId, webId].sort());
  assert.deepEqual(positions[webId], diagram.layout[webId], 'The first card stays at the selection anchor');
  assert.equal(positions[apiId].x, positions[webId].x);
  assert.ok(positions[apiId].y > positions[webId].y);
  const updated = move(diagram, positions);
  assert.deepEqual(updated, { ...diagram, layout: { ...diagram.layout, ...positions } });
  assert.deepEqual(arrangeCanvasSelection(updated, selection, undefined, 'TB'), positions);
  assert.deepEqual(arrangeCanvasSelection(diagram, new Set([apiId, 'absent'])), {});
});

test('auto-layout keeps a selection within coordinate limits without collapsing its spacing', () => {
  const diagram = move(example(), { [webId]: { x: maxCoordinate, y: 0 }, [apiId]: { x: maxCoordinate, y: 10 } });
  const positions = arrangeCanvasSelection(diagram, new Set([webId, apiId]));
  assert.equal(positions[apiId].x, maxCoordinate);
  assert.ok(positions[apiId].x - positions[webId].x > card.width);
  assert.doesNotThrow(() => move(diagram, positions));
});

test('React Flow selection and measurements do not save; moving a card saves only rounded coordinates', t => {
  const file = localFile(t, sample);
  const before = load(file);
  const nodes = before.diagram.nodes.map(({ id }) => ({ id, position: before.diagram.layout[id], data: {} }));
  const selected = new NodeChangeset([
    { id: apiId, type: 'select', selected: true },
    { id: apiId, type: 'dimensions', dimensions: card },
  ]).applyTo(nodes);
  assert.deepEqual(canvasPositionPatch(before.diagram.layout, selected), {});
  save(file, before, move(before.diagram, canvasPositionPatch(before.diagram.layout, selected)));
  assert.deepEqual(readFileSync(file), before.bytes);
  const dragged = new NodeChangeset([{ id: apiId, type: 'position', position: { x: 412.6, y: 171.2 }, dragging: false }]).applyTo(selected);
  const patch = canvasPositionPatch(before.diagram.layout, dragged);
  assert.deepEqual(patch, { [apiId]: { x: 413, y: 171 } });
  save(file, before, move(before.diagram, patch));
  const moved = load(file);
  assert.deepEqual(moved.diagram, { ...before.diagram, layout: { ...before.diagram.layout, ...patch } });
  assert.deepEqual(canvasPositionPatch(moved.diagram.layout, dragged), {});
});

test('floating edge endpoints reverse direction and follow cards directly above or below', () => {
  const source = { x: 20, y: 30, width: 100, height: 60 };
  const right = { ...source, x: 180 };
  const below = { ...source, y: 130 };
  assert.deepEqual(floatingEdgeEndpoints(source, right), { sourceX: 120, sourceY: 60, targetX: 180, targetY: 60 });
  assert.deepEqual(floatingEdgeEndpoints(source, below), { sourceX: 70, sourceY: 90, targetX: 70, targetY: 130 });
  assert.deepEqual(floatingEdgeEndpoints(below, source), { sourceX: 70, sourceY: 130, targetX: 70, targetY: 90 });
});

test('diagonal endpoints slide along both outlines, including unequal card dimensions', () => {
  const source = { x: 0, y: 0, width: 100, height: 60 };
  const target = { x: 180, y: 60, width: 40, height: 100 };
  const points = floatingEdgeEndpoints(source, target);
  assert.deepEqual(points, { sourceX: 100, sourceY: 30 + 80 / 3, targetX: 180, targetY: 110 - 80 * 2 / 15 });
  const shifted = floatingEdgeEndpoints(source, { ...target, y: 85 });
  assert.ok(Math.abs(shifted.sourceY - 60) < 1e-8);
  assert.ok(shifted.sourceX > 50 && shifted.sourceX < 100);
});

test('corner rays meet the rounded border rather than the bounding-box corner', () => {
  const points = floatingEdgeEndpoints({ x: 0, y: 0, width: 100, height: 100 }, { x: 160, y: 160, width: 100, height: 100 });
  const inset = canvasCardRadius * (1 - 1 / Math.SQRT2);
  assert.ok(Math.abs(points.sourceX - (100 - inset)) < 1e-8);
  assert.ok(Math.abs(points.sourceY - points.sourceX) < 1e-8);
  assert.ok(Math.abs(points.targetX - (160 + inset)) < 1e-8);
  assert.ok(Math.abs(points.targetY - points.targetX) < 1e-8);
});

test('touching, overlapping and coincident cards do not produce a reversed or degenerate line', () => {
  const source = { x: 40, y: 20, width: 100, height: 60 };
  assert.equal(floatingEdgeEndpoints(source, source), null);
  assert.equal(floatingEdgeEndpoints(source, { ...source, x: 140 }), null);
  assert.equal(floatingEdgeEndpoints(source, { ...source, x: 105, y: 65 }), null);
  assert.equal(floatingEdgeEndpoints(source, { x: 55, y: 34, width: 20, height: 24 }), null);
  assert.equal(floatingEdgeEndpoints(source, { ...source, width: 0 }), null);
  assert.ok(floatingEdgeEndpoints(source, { ...source, x: 141 }));
});

function stepPoints(path) {
  // At radius zero React Flow can emit a quadratic with both points at the corner.
  const points = [];
  for (const [_, x, y] of path.matchAll(/(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)/g)) {
    if (points.at(-1)?.[0] !== +x || points.at(-1)?.[1] !== +y) points.push([+x, +y]);
  }
  return points;
}

test('orthogonal edges leave and enter facing sides along either layout axis in both directions', () => {
  const source = { x: 20, y: 30, width: 100, height: 60 };
  const target = { x: 210, y: 180, width: 80, height: 100 };
  for (const [direction, from, to, expectedPoints, expectedCaption] of [
    ['TB', source, target, [[70, 90], [70, 120], [250, 120], [250, 180]], { x: 175, y: 120 }],
    ['TB', target, source, [[250, 180], [250, 150], [70, 150], [70, 90]], { x: 145, y: 150 }],
    ['LR', source, target, [[120, 60], [150, 60], [150, 230], [210, 230]], { x: 150, y: 160 }],
    ['LR', target, source, [[210, 230], [180, 230], [180, 60], [120, 60]], { x: 180, y: 130 }],
  ]) {
    const { path, caption } = orthogonalEdgeGeometry(from, to, direction);
    assert.deepEqual(stepPoints(path), expectedPoints);
    assert.deepEqual(caption, expectedCaption);
  }
});

test('orthogonal edges share one ordered set of ports per side regardless of edge direction or list order', () => {
  for (const direction of ['TB', 'LR']) {
    const box = (across, along) => ({ ...card, x: direction === 'TB' ? across : along, y: direction === 'TB' ? along : across });
    const cards = new Map([['hub', box(0, 400)], ['a', box(-300, 0)], ['b', box(0, 0)], ['c', box(300, 0)]]);
    const edges = [{ id: 'z', source: 'a', target: 'hub' }, { id: 'x', source: 'hub', target: 'b' }, { id: 'y', source: 'c', target: 'hub' }];
    const ports = distributePorts(cards, edges, direction);
    assert.deepEqual(ports, distributePorts(cards, edges.toReversed(), direction));
    const tips = edges.map(({ id, source, target }) => {
      const points = stepPoints(orthogonalEdgeGeometry(cards.get(source), cards.get(target), direction, ports.get(id)).path);
      return points.at(target === 'hub' ? -1 : 0);
    });
    const across = direction === 'TB' ? 0 : 1;
    assert.ok(tips[0][across] < tips[1][across] && tips[1][across] < tips[2][across]);
    assert.ok(tips.every(p => p[1 - across] === 400));
  }
});

test('vertical Dagre layout leaves distinct final legs for wrapped S3 and Redis captions', () => {
  const base = example();
  const diagram = [s3Id, redisId].reduce((draft, id) => addLinked(draft, {
    node: { id, labels: ['Storage'], props: { name: id } },
    edge: { id: `api-to-${id}`, from: apiId, to: id, label: 'USES', props: { description: 'A wrapped description' } },
  }), base);
  const label = { width: 160, height: 72 };
  const original = canonical(diagram);
  const layout = arrangeCanvas(diagram, () => label, 'TB');
  const captions = [s3Id, redisId].map(id => {
    const target = { ...layout[id], ...card };
    const { path, caption } = orthogonalEdgeGeometry({ ...layout[apiId], ...card }, target, 'TB');
    const [bend, tip] = stepPoints(path).slice(-2);
    assert.deepEqual(tip, [target.x + target.width / 2, target.y]);
    assert.equal(bend[0], tip[0]);
    assert.ok(caption.y < tip[1], 'Center the caption along the route, not on the destination arrow');
    return caption;
  });
  assert.notDeepEqual(captions[0], captions[1]);
  assert.equal(canonical(diagram), original, 'Layout and edge geometry leave the input diagram unchanged');
});

test('manually placed cards use the other axis if needed and retain the arrow on a short leg', () => {
  const source = { x: 0, y: 0, width: 100, height: 60 };
  const horizontal = orthogonalEdgeGeometry(source, { ...source, x: 104 }, 'TB');
  assert.deepEqual(stepPoints(horizontal.path), [[100, 30], [104, 30]]);
  assert.deepEqual(horizontal.caption, { x: 102, y: 30 });
  const vertical = orthogonalEdgeGeometry(source, { ...source, y: 64 }, 'LR');
  assert.deepEqual(stepPoints(vertical.path), [[50, 60], [50, 64]]);
  assert.deepEqual(vertical.caption, { x: 50, y: 62 });
  assert.equal(orthogonalEdgeGeometry(source, { ...source, x: 85, y: 45 }, 'TB'), null);
});

test('invalid IDs, missing endpoints and coordinates in the agent operation are rejected', () => {
  const diagram = example();
  assert.throws(() => addLinked(diagram, { ...operation, node: { ...operation.node, x: 50 } }), /exactly/);
  assert.throws(() => addLinked(diagram, { ...operation, node: { ...operation.node, id: apiId } }), /already exists/);
  assert.throws(() => addLinked(diagram, { ...operation, edge: { ...operation.edge, id: 'web-to-api' } }), /already exists/);
  assert.throws(() => addLinked(diagram, { ...operation, edge: { ...operation.edge, from: 'missing' } }), /existing node IDs/);
  assert.throws(() => move(diagram, { missing: { x: 0, y: 0 } }), /Unknown node ID/);
  assert.throws(() => move(diagram, { [apiId]: { x: 0, y: 0.1 } }), /integer/);
  assert.equal(canonical(diagram), sample);
});

test('agent read returns current labels, props and relations, without layout', () => {
  const diagram = move(example(), { [apiId]: { x: 420, y: 130 } });
  assert.deepEqual(JSON.parse(inspect(diagram)), { nodes: diagram.nodes, edges: diagram.edges });
  const changed = addLinked(diagram, operation);
  assert.ok(JSON.parse(inspect(changed)).nodes.some(n => n.id === dbId));
  assert.ok(JSON.parse(inspect(changed)).edges.some(e => e.id === 'api-to-db'));
});
