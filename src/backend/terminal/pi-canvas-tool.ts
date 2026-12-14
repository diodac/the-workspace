// Installed next to workspace-notify.ts. Keep this schema independent of app-only modules.
const string = { type: 'string' };
const integer = { type: 'integer' };
export const canvasFileParameter = { type: 'string', maxLength: 1024, pattern: '^(?:artefacts/(?:[^/]+/)*)?[a-z0-9][a-z0-9_-]{0,79}\\.canvas\\.json$',
  description: 'Exact task-relative filename or artefacts/.../*.canvas.json path, as returned by list. Never use an absolute path or ..' };
const revision = { type: 'string', pattern: '^"[0-9a-f]{64}"$', description: 'Exact revision from read, including the quotes.' };
const ref = { type: 'string', description: 'An existing ID or $alias from an earlier add in this transaction.' };
const alias = { type: 'string', pattern: '^[a-z][a-z0-9_-]{0,47}$', description: 'Unique local name, without $. Reference it as $alias.' };
const color = { type: 'string', enum: ['slate', 'red', 'orange', 'amber', 'green', 'teal', 'blue', 'violet', 'pink'] };
const object = (properties: Record<string, object>, required: string[]) => ({ type: 'object', additionalProperties: false, properties, required });
const shared = {
  description: { ...string, description: 'Text description. Use an empty string to remove it.' },
  url: { ...string, description: 'Absolute HTTP(S) URL. Use an empty string to remove it.' },
  style: { ...object({ fill: color, stroke: color, width: { type: 'integer', enum: [1, 2, 4] } }, []), description: 'Replace style overrides. Use {} to reset.' },
};
const node = {
  ...shared, title: { ...string, minLength: 1 }, labels: { type: 'array', items: { ...string, minLength: 1 } },
  x: { ...integer, minimum: -1000000, maximum: 1000000 }, y: { ...integer, minimum: -1000000, maximum: 1000000 },
  width: { ...integer, minimum: 96, maximum: 4096 }, height: { ...integer, minimum: 48, maximum: 4096 },
};
const edge = { ...shared, from: ref, to: ref, label: { ...string, minLength: 1 } };
const op = (kind: string, props: Record<string, object>, required: string[]) => object({ kind: { ...string, enum: [kind] }, ...props }, ['kind', ...required]);
const operations = { type: 'array', maxItems: 256, items: { anyOf: [
  op('add-node', { alias, ...node }, ['alias', 'title', 'x', 'y']),
  op('update-node', { id: ref, ...node }, ['id']), op('delete-node', { id: ref }, ['id']),
  op('add-edge', { alias, ...edge }, ['alias', 'from', 'to']),
  op('update-edge', { id: ref, ...edge }, ['id']), op('delete-edge', { id: ref }, ['id']),
] } };

// Keep the root an object (some providers do not accept union schemas at the root).
// The host enforces which fields are meaningful per action, even for direct socket callers.
export const canvasParameters = object({
  action: { ...string, enum: ['list', 'read', 'create', 'edit', 'check', 'open'] }, file: canvasFileParameter, revision,
  view: { ...string, enum: ['layout', 'full'], description: 'Read only. Layout (default) returns IDs, titles, geometry and edge endpoints; full adds labels, styles and properties.' },
  nodeIds: { type: 'array', minItems: 1, maxItems: 128, uniqueItems: true, items: string,
    description: 'Read only. Return only these exact card IDs and no edges. Useful with view: full.' },
  fit: { type: 'boolean', description: 'Open only. Fit the diagram only if the user explicitly asks for it. Defaults to false.' },
  offset: { ...integer, minimum: 0, description: 'List/read only. Continue at the returned nextOffset.' },
  limit: { ...integer, minimum: 1, maximum: 256, description: 'List/read only. Defaults to 128; large results are paged by byte size as well.' },
  operations: { ...operations, description: 'Create/edit only. Applied in order as one transaction. Deleting a node also deletes its incident edges.' },
}, ['action']);
