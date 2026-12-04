import { randomUUIDv7 } from 'node:crypto';
import { resolve } from 'node:path';
import { addEdge, addGeneratedNode, addStandaloneNode, inspect, setCanvasStyle, setEdgeDescription } from '../../src/shared/canvas.mts';
import { canvasPath, load, save } from '../../src/backend/canvas-file.mts';

const writes = new Map([
  ['add-node', (diagram, operation) => addStandaloneNode(diagram, operation, randomUUIDv7())],
  ['add', (diagram, operation) => addGeneratedNode(diagram, operation, randomUUIDv7())],
  ['set-edge-description', setEdgeDescription],
  ['add-edge', addEdge],
  ['set-style', setCanvasStyle],
]);

try {
  const [command, taskDirectory, name, operation, ...extra] = process.argv.slice(2);
  const apply = writes.get(command);
  if (!taskDirectory || !name || extra.length || (command === 'read' ? operation !== undefined : !apply || operation === undefined)) {
    throw new Error('Usage: canvas.mjs <read|add-node|add|set-edge-description|add-edge|set-style> TASK_DIRECTORY NAME.canvas.json [JSON]');
  }
  const file = canvasPath(resolve(taskDirectory), name);
  const current = load(file);
  if (command === 'read') process.stdout.write(inspect(current.diagram));
  else {
    const next = apply(current.diagram, JSON.parse(operation));
    save(file, current, next);
    if (command === 'add' || command === 'add-node') console.log(next.nodes.at(-1).id);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
