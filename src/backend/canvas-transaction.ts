import { randomUUIDv7 } from 'node:crypto';
import { card, defaultCanvasRelation, validate, validatePosition, validateSize, validateStyle, type CanvasDiagram } from '../shared/canvas.mts';
import { webUrl } from '../shared/web-url';

export const canvasOperationLimit = 256;
export const canvasRevisionPattern = /^"[0-9a-f]{64}"$/;
const aliasPattern = /^[a-z][a-z0-9_-]{0,47}$/;
const nodeFields = ['title', 'labels', 'description', 'url', 'style', 'x', 'y', 'width', 'height'];
const edgeFields = ['label', 'from', 'to', 'description', 'url', 'style'];
const fields = {
  'add-node': ['alias', ...nodeFields], 'update-node': ['id', ...nodeFields], 'delete-node': ['id'],
  'add-edge': ['alias', ...edgeFields], 'update-edge': ['id', ...edgeFields], 'delete-edge': ['id'],
} as const;

// The request is an ordered patch, not a document format. Both paths write a version 1
// Canvas via canvas-file; the draft and its aliases never escape on a failed operation.
export function applyCanvasTransaction(diagram: CanvasDiagram, operations: unknown) {
  if (!Array.isArray(operations) || operations.length > canvasOperationLimit) throw new Error(`Use up to ${canvasOperationLimit} Canvas operations.`);
  const nodes = new Map(diagram.nodes.map(node => [node.id, node]));
  const edges = new Map(diagram.edges.map(edge => [edge.id, edge]));
  const positions = { ...diagram.layout };
  const aliases = new Map<string, string>();
  function allocate(alias: unknown, edge: boolean) {
    if (typeof alias !== 'string' || !aliasPattern.test(alias)) throw new Error('Invalid local alias. Use 1–48 lowercase letters, digits, hyphens or underscores, starting with a letter.');
    if (aliases.has(alias)) throw new Error(`Duplicate local alias: ${alias}`);
    const uuid = randomUUIDv7();
    const id = edge ? `edge-${uuid}` : uuid;
    if (nodes.has(id) || edges.has(id)) throw new Error('Generated Canvas ID already exists. Retry the transaction.');
    aliases.set(alias, id);
    return id;
  }
  function lookup<T>(items: Map<string, T>, ref: unknown, target: string): T {
    if (typeof ref !== 'string') throw new Error(`Expected a ${target} reference (ID or $alias).`);
    const item = items.get(ref.startsWith('$') ? aliases.get(ref.slice(1)) ?? '' : ref);
    if (!item) throw new Error(`Unknown ${target} reference: ${ref.length > 100 ? `${ref.slice(0, 100)}…` : ref}`);
    return item;
  }
  const text = (value: unknown, name: string) => {
    if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} must be non-empty text.`);
    return value;
  };
  for (const [index, raw] of operations.entries()) {
    try {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Expected an operation object.');
      const op = raw as Record<string, unknown>;
      const kind = op.kind as keyof typeof fields;
      if (typeof kind !== 'string' || !Object.hasOwn(fields, kind)) throw new Error('Unknown kind.');
      const allowed: readonly string[] = fields[kind];
      if (Object.keys(op).some(key => key !== 'kind' && !allowed.includes(key))) throw new Error(`Unexpected field for ${kind}.`);
      if (kind === 'delete-node') {
        const { id } = lookup(nodes, op.id, 'node');
        nodes.delete(id);
        delete positions[id];
        for (const [edgeId, edge] of edges) if (edge.from === id || edge.to === id) edges.delete(edgeId);
        continue;
      }
      if (kind === 'delete-edge') {
        edges.delete(lookup(edges, op.id, 'edge').id);
        continue;
      }
      function props<T extends Record<string, unknown>>(before: T): T {
        const next: Record<string, unknown> = { ...before };
        for (const key of ['description', 'url'] as const) {
          if (!Object.hasOwn(op, key)) continue;
          const value = op[key];
          if (typeof value !== 'string') throw new Error(`${key} must be text.`);
          if (key === 'url' && value !== '' && !webUrl(value)) throw new Error('URL must be absolute HTTP(S) without credentials.');
          if (value === '') delete next[key]; else next[key] = value;
        }
        return next as T;
      }
      let style;
      if (Object.hasOwn(op, 'style')) { validateStyle(op.style); style = op.style; }
      if (kind === 'add-node' || kind === 'update-node') {
        const before = kind === 'update-node' ? lookup(nodes, op.id, 'node') : undefined;
        const id = before?.id ?? allocate(op.alias, false);
        const name = !before || Object.hasOwn(op, 'title') ? text(op.title, 'Title') : before.props.name;
        const labels = Object.hasOwn(op, 'labels') ? op.labels : before?.labels ?? [];
        if (!Array.isArray(labels)) throw new Error('Labels must be an array of non-empty strings.');
        const node = { ...before, id, labels: labels.map(label => text(label, 'Label')), props: { ...props(before?.props ?? {}), name } };
        const position = { x: Object.hasOwn(op, 'x') ? op.x : positions[id]?.x, y: Object.hasOwn(op, 'y') ? op.y : positions[id]?.y };
        validatePosition(position);
        positions[id] = position;
        if (Object.hasOwn(op, 'width') || Object.hasOwn(op, 'height')) {
          const size = { width: Object.hasOwn(op, 'width') ? op.width : (before?.size ?? card).width,
            height: Object.hasOwn(op, 'height') ? op.height : (before?.size ?? card).height };
          validateSize(size);
          node.size = size;
        }
        if (style) { if (Object.keys(style).length) node.style = style; else delete node.style; }
        nodes.set(id, node);
      } else {
        const before = kind === 'update-edge' ? lookup(edges, op.id, 'edge') : undefined;
        const id = before?.id ?? allocate(op.alias, true);
        const from = !before || Object.hasOwn(op, 'from') ? lookup(nodes, op.from, 'node').id : before.from;
        const to = !before || Object.hasOwn(op, 'to') ? lookup(nodes, op.to, 'node').id : before.to;
        if (from === to) throw new Error('An edge requires two distinct cards.');
        const label = Object.hasOwn(op, 'label') ? text(op.label, 'Edge label') : before?.label ?? defaultCanvasRelation;
        const edge = { ...before, id, from, to, label, props: props(before?.props ?? {}) };
        if (style) { if (Object.keys(style).length) edge.style = style; else delete edge.style; }
        edges.set(id, edge);
      }
    } catch (error) {
      throw new Error(`Canvas operation ${index + 1}: ${error instanceof Error ? error.message : 'Invalid operation.'}`);
    }
  }
  return { diagram: validate({ ...diagram, nodes: [...nodes.values()], edges: [...edges.values()], layout: positions }), aliases: Object.fromEntries(aliases) as Record<string, string> };
}
