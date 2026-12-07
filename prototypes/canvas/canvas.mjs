import { randomUUIDv7 } from 'node:crypto';
import { resolve } from 'node:path';
import { addEdge, addGeneratedNode, addStandaloneNode, deleteEdge, deleteNode, inspect, move, setCanvasStyle, setEdgeDescription } from '../../src/shared/canvas.mts';
import { canvasPath, load, save } from '../../src/backend/canvas-file.mts';

const reads = new Map([
  ['read', ({ diagram }) => inspect(diagram)],
  ['read-layout', ({ diagram, etag }) => JSON.stringify({ revision: etag, layout: diagram.layout }) + '\n'],
]);

function moveNodes(diagram, operation, revision) {
  if (!operation || typeof operation !== 'object' || Object.keys(operation).length !== 2
    || !Object.hasOwn(operation, 'revision') || !Object.hasOwn(operation, 'positions')
    || typeof operation.revision !== 'string' || !/^"[0-9a-f]{64}"$/.test(operation.revision)) {
    throw new Error('Move nodes requires a revision from read-layout and positions keyed by node ID.');
  }
  if (operation.revision !== revision) throw new Error('The canvas changed on disk. Run read-layout again before moving nodes.');
  return move(diagram, operation.positions);
}

const writes = new Map([
  ['add-node', (diagram, operation) => addStandaloneNode(diagram, operation, randomUUIDv7())],
  ['add', (diagram, operation) => addGeneratedNode(diagram, operation, randomUUIDv7())],
  ['set-edge-description', setEdgeDescription],
  ['add-edge', addEdge],
  ['delete-edge', deleteEdge],
  ['delete-node', deleteNode],
  ['move-nodes', moveNodes],
  ['set-style', setCanvasStyle],
]);

try {
  const [command, taskDirectory, name, operation, ...extra] = process.argv.slice(2);
  const read = reads.get(command);
  const apply = writes.get(command);
  if (!taskDirectory || !name || extra.length || (read ? operation !== undefined : !apply || operation === undefined)) {
    throw new Error(`Usage: canvas.mjs <${[...reads.keys(), ...writes.keys()].join('|')}> TASK_DIRECTORY NAME.canvas.json [JSON]`);
  }
  const file = canvasPath(resolve(taskDirectory), name);
  const current = load(file);
  if (read) process.stdout.write(read(current));
  else {
    const next = apply(current.diagram, JSON.parse(operation), current.etag);
    save(file, current, next);
    if (command === 'add' || command === 'add-node') console.log(next.nodes.at(-1).id);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
