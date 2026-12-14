import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canvasScreenshotRegion, readCanvasScreenshotRequest } from '../shared/canvas-screenshot';
import { maxCoordinate, type CanvasDiagram } from '../shared/canvas.mts';

const file = 'architecture.canvas.json';
const web = '01a23c3b-348c-7996-9611-9fe7ab5b8b0a';
const api = '01a23c3b-348c-7b46-9400-e2397f738716';
const layout = { [web]: { x: -180, y: 80 }, [api]: { x: 620, y: -120 } };
const diagram: CanvasDiagram = { version: 1, nodes: [
  { id: web, labels: [], props: { name: 'Web' } },
  { id: api, labels: [], props: { name: 'API' }, size: { width: 250, height: 110 } },
], edges: [], layout };

test('Canvas screenshot keeps the legacy whole-diagram request and validates fragments', () => {
  assert.deepEqual(readCanvasScreenshotRequest(file), { file });
  assert.deepEqual(readCanvasScreenshotRequest({ file }), { file });
  const region = { x: -200, y: 40, width: 400, height: 180 };
  assert.deepEqual(readCanvasScreenshotRequest({ file, region }), { file, region });
  const artifact = `artefacts/Design notes/Iteration 1/${file}`;
  assert.deepEqual(readCanvasScreenshotRequest(artifact), { file: artifact });
  assert.deepEqual(readCanvasScreenshotRequest({ file: artifact, region }), { file: artifact, region });
  assert.deepEqual(readCanvasScreenshotRequest({ file: artifact, nodeIds: [web] }), { file: artifact, nodeIds: [web] });
  assert.deepEqual(canvasScreenshotRegion(diagram, { file, region }), region);
  assert.throws(() => readCanvasScreenshotRequest({ file, nodeIds: [web], region }), /either region or nodeIds/);
  assert.throws(() => readCanvasScreenshotRequest({ file, nodeIds: [] }), /distinct Canvas node IDs/);
  assert.throws(() => readCanvasScreenshotRequest({ file, nodeIds: [web, web] }), /distinct Canvas node IDs/);
  for (const badPath of [`../${file}`, `artefacts/../${file}`, `/artefacts/${file}`, `other/${file}`, `artefacts\\${file}`]) {
    assert.throws(() => readCanvasScreenshotRequest({ file: badPath, region }), /path under artefacts/);
  }
  for (const bad of [{ ...region, width: 0 }, { ...region, x: -maxCoordinate - 100 }, { ...region, height: 0.25 }, { ...region, height: Infinity }, { ...region, top: 10 }]) {
    assert.throws(() => readCanvasScreenshotRequest({ file, region: bad }), /Canvas screenshot region/);
  }
});

test('card IDs frame the saved sizes and positions without altering the diagram', () => {
  const before = structuredClone(diagram);
  assert.deepEqual(canvasScreenshotRegion(diagram, readCanvasScreenshotRequest({ file, nodeIds: [api] })),
    { x: 588, y: -152, width: 314, height: 174 });
  assert.deepEqual(canvasScreenshotRegion(diagram, readCanvasScreenshotRequest({ file, nodeIds: [web, api] })),
    { x: -212, y: -152, width: 1114, height: 332 });
  assert.throws(() => canvasScreenshotRegion(diagram, readCanvasScreenshotRequest({ file, nodeIds: ['01a23c3b-348c-7996-9611-9fe7ab5b8b0c'] })), /does not exist/);
  assert.deepEqual(diagram, before);
});
