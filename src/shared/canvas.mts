import { Graph, layout } from '@dagrejs/dagre';

export const canvasSuffix = '.canvas.json';
export const canvasFileNameError = 'Use 1–80 lowercase letters, digits, hyphens or underscores, starting with a letter or digit, followed by .canvas.json.';
export const canvasArtifactRoot = 'artefacts';
export const maxCanvasPathLength = 1024;
export const canvasPathError = `Use a Canvas filename or a path under artefacts/ in this task, with no symbolic links or parent traversal. ${canvasFileNameError}`;
// A document reference is either a basename in the task root or a task-relative path.
export type CanvasFileName = `${string}.canvas.json`;
export const isCanvasFileName = (value: unknown): value is CanvasFileName =>
  typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,79}\.canvas\.json$/.exec(value)?.[0] === value;

export function isCanvasArtifactFolder(value: string) {
  const [base, ...parts] = value.split('/');
  return value.length + 1 + ('a' + canvasSuffix).length <= maxCanvasPathLength && base === canvasArtifactRoot
    && parts.every(part => part.length > 0 && part.length <= 255 && !/[\\:\p{Cc}\p{Cf}]/u.test(part) && !/[ .]$/.test(part)
      && part.toLowerCase() !== '.git');
}

export function isCanvasPath(value: unknown): value is CanvasFileName {
  if (typeof value !== 'string' || value.length > maxCanvasPathLength) return false;
  const slash = value.lastIndexOf('/');
  return isCanvasFileName(value.slice(slash + 1)) && (slash < 0 || isCanvasArtifactFolder(value.slice(0, slash)));
}

export type CanvasFileChange = { taskId: string; file: CanvasFileName | null };
export type CanvasesChanged = { root: string; files: CanvasFileChange[] };

export const emptyCanvas: CanvasDiagram = { version: 1, nodes: [], edges: [], layout: {} };
export const card = { width: 172, height: 68 };
export const minCardSize = { width: 96, height: 48 };
export const maxCardSize = 4096;
export const defaultCanvasNodeLabel = 'Node';
export const defaultCanvasRelation = 'LINKED_WITH';
export type CanvasCreateNode = { kind: 'create-node'; name: string; position: CanvasPosition | null }
  | { kind: 'duplicate-node'; id: string }
  | { kind: 'create-connected-node'; name: string; from: string; position: CanvasPosition };
export type CanvasResize = { kind: 'resize'; id: string; size: typeof card; position: CanvasPosition };
export const captionMaxWidth = 160;
export const maxCoordinate = 1_000_000;

export type CanvasPosition = { x: number; y: number };
export type CanvasPositions = Record<string, CanvasPosition>;
export const canvasColors = ['slate', 'red', 'orange', 'amber', 'green', 'teal', 'blue', 'violet', 'pink'] as const;
export type CanvasColor = typeof canvasColors[number];
export type CanvasStyle = { fill?: CanvasColor; stroke?: CanvasColor; width?: 1 | 2 | 4 };
export type CanvasDelete = { kind: 'delete'; target: 'node' | 'edge'; id: string };
export type CanvasSelectionStyle = { kind: 'selection-style'; nodes: string[]; edges: string[]; key: keyof CanvasStyle; value: CanvasStyle[keyof CanvasStyle] | null };
export type CanvasStyleEdit = { kind: 'style'; target: 'node' | 'edge'; id: string; style: CanvasStyle };
export function validateStyle(style: unknown): asserts style is CanvasStyle {
  check(record(style) && Object.entries(style).every(([k, v]) => k === 'width' ? [1, 2, 4].includes(v as number)
    : (k === 'fill' || k === 'stroke') && canvasColors.includes(v as CanvasColor)), 'Invalid canvas style');
}

type CanvasNode = { size?: typeof card; style?: CanvasStyle; id: string; labels: string[]; props: Record<string, unknown> & { name: string } };
type CanvasEdge = { style?: CanvasStyle; id: string; from: string; to: string; label: string; props: Record<string, unknown> & { description?: string } };
export type CanvasDiagram = { version: 1; nodes: CanvasNode[]; edges: CanvasEdge[]; layout: CanvasPositions };
export type CanvasSnapshot = { diagram: CanvasDiagram; revision: string; canUndo?: boolean };

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const id = (value: unknown): value is string => typeof value === 'string' && /^[a-z][a-z0-9-]*$/.test(value);
export const isNodeId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const coordinate = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && Math.abs(value) <= maxCoordinate;

function shape<K extends string>(value: unknown, keys: readonly K[], kind: string): asserts value is Record<K, unknown> {
  check(record(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)),
    `${kind} requires exactly: ${keys.join(', ')}`);
}

function validateNode(node: unknown): asserts node is CanvasNode {
  check(record(node), 'Expected a node');
  const keys = ['id', 'labels', 'props'];
  if ('style' in node) { validateStyle(node.style); keys.push('style'); }
  if ('size' in node) { validateSize(node.size); keys.push('size'); }
  shape(node, keys, 'Node');
  check(isNodeId(node.id) && Array.isArray(node.labels) && node.labels.every(text)
    && record(node.props) && text(node.props.name), 'Node requires a UUIDv7 ID, labels and props.name');
}

export function validateSize(size: unknown): asserts size is typeof card {
  shape(size, ['width', 'height'], 'Node size');
  for (const key of ['width', 'height'] as const) {
    const n = size[key];
    check(typeof n === 'number' && Number.isInteger(n) && n >= minCardSize[key] && n <= maxCardSize, `Invalid node ${key}`);
  }
}

function validateEdge(edge: unknown, nodeIds: Set<string>): asserts edge is CanvasEdge {
  if (record(edge) && 'style' in edge) { validateStyle(edge.style); shape(edge, ['id', 'from', 'to', 'label', 'props', 'style'], 'Edge'); }
  else shape(edge, ['id', 'from', 'to', 'label', 'props'], 'Edge');
  check(id(edge.id) && isNodeId(edge.from) && isNodeId(edge.to) && nodeIds.has(edge.from) && nodeIds.has(edge.to) && edge.from !== edge.to,
    'Edge requires a valid ID and two distinct existing node IDs');
  check(text(edge.label) && record(edge.props) && (!Object.hasOwn(edge.props, 'description') || typeof edge.props.description === 'string'),
    'Edge requires a label; description must be text if supplied');
}

export function validatePosition(position: unknown): asserts position is CanvasPosition {
  shape(position, ['x', 'y'], 'Position');
  check(coordinate(position.x) && coordinate(position.y), `Position requires integer x and y between -${maxCoordinate} and ${maxCoordinate}`);
}

export function validate(value: unknown): CanvasDiagram {
  shape(value, ['version', 'nodes', 'edges', 'layout'], 'Diagram');
  const { version, nodes, edges, layout } = value;
  check(version === 1 && Array.isArray(nodes) && Array.isArray(edges) && record(layout), 'Expected a version 1 diagram');
  const nodeIds = new Set(nodes.map((node: unknown) => { validateNode(node); return node.id; }));
  const edgeIds = new Set(edges.map((edge: unknown) => { validateEdge(edge, nodeIds); return edge.id; }));
  check(nodeIds.size === nodes.length, 'Duplicate node ID');
  check(edgeIds.size === edges.length, 'Duplicate edge ID');
  check(Object.keys(layout).length === nodeIds.size && [...nodeIds].every(key => Object.hasOwn(layout, key)),
    'Layout must contain exactly one position per node ID');
  Object.values(layout).forEach(validatePosition);
  return value as CanvasDiagram;
}

const byId = (a: { id: string }, b: { id: string }) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
const sorted = (_key: string, value: unknown) => record(value)
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
  : value;

export function semanticView({ nodes, edges }: Pick<CanvasDiagram, 'nodes' | 'edges'>) {
  return { nodes: [...nodes].sort(byId), edges: [...edges].sort(byId) };
}

export function inspect(diagram: CanvasDiagram) {
  return JSON.stringify(semanticView(diagram), sorted) + '\n';
}

export function canonical(diagram: CanvasDiagram) {
  return JSON.stringify({ ...diagram, ...semanticView(diagram) }, sorted, 2) + '\n';
}

export function move(diagram: CanvasDiagram, positions: unknown): CanvasDiagram {
  check(record(positions), 'Expected positions keyed by node ID');
  const layout = { ...diagram.layout };
  for (const [key, position] of Object.entries(positions)) {
    check(Object.hasOwn(layout, key), `Unknown node ID: ${key}`);
    validatePosition(position);
    layout[key] = position;
  }
  return { ...diagram, layout };
}

const nodeGap = 36;

type LabelSize = { width: number; height: number };

export type LayoutDirection = 'LR' | 'TB';

// A saved layout has positions, not a rankdir. A fan's row or column is a
// stronger signal than a long diagonal to its outermost child.
export function inferLayoutDirection(diagram: CanvasDiagram): LayoutDirection {
  const groups = new Map<string, CanvasPosition[]>();
  for (const { from, to } of diagram.edges) {
    const group = groups.get(from) ?? [];
    group.push(diagram.layout[to]);
    groups.set(from, group);
  }
  let votes = 0;
  let aligned = 0;
  for (const [from, points] of groups) {
    const source = diagram.layout[from];
    const xs = points.map(p => p.x), ys = points.map(p => p.y);
    if (points.length > 1) {
      if (new Set(ys).size === 1 && new Set(xs).size > 1) aligned += points.length;
      if (new Set(xs).size === 1 && new Set(ys).size > 1) aligned -= points.length;
    }
    const dx = xs.reduce((sum, x) => sum + x - source.x, 0);
    const dy = ys.reduce((sum, y) => sum + y - source.y, 0);
    votes += Math.sign(Math.abs(dy) - Math.abs(dx));
  }
  return (aligned || votes) > 0 ? 'TB' : 'LR';
}

function dagrePositions(diagram: Pick<CanvasDiagram, 'nodes' | 'edges'>, measure?: (edge: CanvasEdge) => LabelSize | undefined, direction: LayoutDirection = 'LR'): CanvasPositions {
  const { nodes, edges } = semanticView(diagram);
  const graph = new Graph<unknown, { width: number; height: number; x: number; y: number }>({ multigraph: true });
  graph.setGraph({ rankdir: direction, ranksep: 88, nodesep: nodeGap, marginx: 32, marginy: 32 });
  graph.setDefaultEdgeLabel(() => ({}));
  const key = (nodeId: string) => `node:${nodeId}`;
  for (const { id, size = card } of nodes) graph.setNode(key(id), { ...size, x: 0, y: 0 });
  for (const edge of edges) {
    const size = measure?.(edge);
    const label = size ? { width: size.width + 16, height: size.height + 8, labelpos: 'c' } : {};
    graph.setEdge(key(edge.from), key(edge.to), label, edge.id);
  }
  layout(graph);
  return Object.fromEntries(nodes.map(({ id }) => {
    const { x, y, width, height } = graph.node(key(id))!;
    const position = { x: Math.round(x - width / 2), y: Math.round(y - height / 2) };
    validatePosition(position);
    return [id, position];
  }));
}

export function arrangeCanvas(diagram: CanvasDiagram, measure?: (edge: CanvasEdge) => LabelSize | undefined, direction: LayoutDirection = 'LR'): CanvasPositions {
  return dagrePositions(diagram, measure, direction);
}

export function arrangeCanvasSelection(diagram: CanvasDiagram, selected: ReadonlySet<string>,
  measure?: (edge: CanvasEdge) => LabelSize | undefined, direction: LayoutDirection = 'LR'): CanvasPositions {
  const nodes = diagram.nodes.filter(({ id }) => selected.has(id));
  if (nodes.length < 2) return {};
  const edges = diagram.edges.filter(({ from, to }) => selected.has(from) && selected.has(to));
  const positions = Object.entries(dagrePositions({ nodes, edges }, measure, direction));
  // Anchor the new layout to the selection, translating it as a block at coordinate limits.
  const offset = (axis: keyof CanvasPosition) => {
    const oldStart = Math.min(...nodes.map(({ id }) => diagram.layout[id][axis]));
    const coordinates = positions.map(([, position]) => position[axis]);
    const start = Math.min(...coordinates), end = Math.max(...coordinates);
    return Math.max(-maxCoordinate - start, Math.min(maxCoordinate - end, oldStart - start));
  };
  const dx = offset('x'), dy = offset('y');
  return Object.fromEntries(positions.map(([id, { x, y }]) => [id, { x: x + dx, y: y + dy }]));
}

export function canvasPositionPatch(saved: CanvasPositions, nodes: readonly { id: string; position: CanvasPosition }[]): CanvasPositions {
  const quantize = (value: number) => Math.min(maxCoordinate, Math.max(-maxCoordinate, Math.round(value)));
  const patch: CanvasPositions = {};
  for (const { id, position } of nodes) {
    if (!Object.hasOwn(saved, id)) continue;
    const next = { x: quantize(position.x), y: quantize(position.y) };
    if (next.x !== saved[id].x || next.y !== saved[id].y) patch[id] = next;
  }
  return patch;
}

type CanvasNodeEdit = { kind: 'node'; id: string; name: string; description: string; labels: string[]; extraPropsJson: string };
export type CanvasItemEdit = CanvasNodeEdit
  | { kind: 'edge' | 'create-edge'; id: string; from: string; to: string; label: string; description: string; extraPropsJson: string };

const reservedProps = (kind: CanvasItemEdit['kind']) => kind === 'node' ? ['name', 'description'] : ['description'];

export function formatExtraProps(props: Record<string, unknown>, kind: CanvasItemEdit['kind']) {
  const reserved = reservedProps(kind);
  return JSON.stringify(Object.fromEntries(Object.entries(props).filter(([key]) => !reserved.includes(key))), null, 2);
}

export function canvasNodeEdit(node: CanvasNode): CanvasNodeEdit {
  const { name, description } = node.props;
  return { kind: 'node', id: node.id, name, description: typeof description === 'string' ? description : '',
    labels: node.labels, extraPropsJson: formatExtraProps(node.props, 'node') };
}

export function parseExtraProps(raw: unknown, kind: CanvasItemEdit['kind']) {
  check(typeof raw === 'string', 'Additional properties must be a JSON object.');
  const props: unknown = JSON.parse(raw, (_key, value: unknown) => {
    check(typeof value !== 'number' || Number.isFinite(value), 'Property numbers must be finite.');
    return value;
  });
  check(record(props), 'Additional properties must be a JSON object.');
  for (const key of reservedProps(kind)) check(!Object.hasOwn(props, key), `Edit ${key} in its separate field.`);
  return props;
}

export function setCanvasStyle(diagram: CanvasDiagram, operation: unknown): CanvasDiagram {
  shape(operation, ['target', 'id', 'style'], 'Set style operation');
  const { target, id: itemId, style } = operation;
  check(target === 'node' || target === 'edge', 'Expected node or edge target');
  check(target === 'node' ? isNodeId(itemId) : id(itemId), 'Expected a valid item ID');
  validateStyle(style);
  const items = target === 'node' ? diagram.nodes : diagram.edges;
  const item = items.find(entry => entry.id === itemId);
  check(item, `Unknown ${target} ID: ${itemId}`);
  // A partial CLI edit preserves other overrides; an empty object restores all defaults.
  const next = Object.keys(style).length ? { ...item.style, ...style } : {};
  return editCanvasItem(diagram, { kind: 'style', target, id: itemId, style: next });
}

export function editCanvasItem(diagram: CanvasDiagram, change: unknown): CanvasDiagram {
  check(record(change), 'Invalid canvas edit');
  if (change.kind === 'selection-style') {
    shape(change, ['kind', 'nodes', 'edges', 'key', 'value'], 'Selection style');
    const { key, value } = change;
    check(key === 'fill' || key === 'stroke' || key === 'width', 'Invalid style property');
    if (value !== null) validateStyle({ [key]: value });
    function patch<T extends CanvasNode | CanvasEdge>(items: T[], ids: unknown) {
      check(Array.isArray(ids) && ids.every(v => typeof v === 'string'), 'Invalid selection');
      const remaining = new Set(ids);
      const result = items.map(item => {
        if (!remaining.delete(item.id)) return item;
        const style = { ...item.style, [key as keyof CanvasStyle]: value };
        if (value === null) delete style[key as keyof CanvasStyle];
        validateStyle(style);
        const next = { ...item };
        if (Object.keys(style).length) next.style = style; else delete next.style;
        return next;
      });
      check(!remaining.size, 'Selected item no longer exists');
      return result;
    }
    return { ...diagram, nodes: patch(diagram.nodes, change.nodes), edges: patch(diagram.edges, change.edges) };
  }
  if (change.kind === 'resize') {
    shape(change, ['kind', 'id', 'size', 'position'], 'Resize node');
    const { id, size, position } = change;
    validateSize(size);
    validatePosition(position);
    check(isNodeId(id) && diagram.nodes.some(n => n.id === id), 'Node no longer exists');
    return { ...diagram, layout: { ...diagram.layout, [id]: position }, nodes: diagram.nodes.map(n => {
      if (n.id !== id) return n;
      const next = { ...n, size: n.size };
      if (size.width === card.width && size.height === card.height) delete next.size; else next.size = size;
      return next;
    }) };
  }
  if (change.kind === 'delete') {
    shape(change, ['kind', 'id', 'target'], 'Delete item');
    const { id, target } = change;
    if (target === 'edge') return deleteEdge(diagram, { id });
    check(target === 'node', 'Invalid delete target');
    return deleteNode(diagram, { id, cascade: true });
  }
  if (change.kind === 'style') {
    shape(change, ['kind', 'id', 'target', 'style'], 'Style edit');
    const { target, style } = change;
    check(target === 'node' || target === 'edge', 'Invalid style target');
    validateStyle(style);
    const validatedStyle = style;
    function update<T extends CanvasNode | CanvasEdge>(items: T[]) {
      check(items.some(item => item.id === changeId), 'Styled item no longer exists');
      return items.map(item => {
        if (item.id !== changeId) return item;
        const next = { ...item };
        if (Object.keys(validatedStyle).length) next.style = validatedStyle; else delete next.style;
        return next;
      });
    }
    const changeId = change.id;
    return target === 'node' ? { ...diagram, nodes: update(diagram.nodes) } : { ...diagram, edges: update(diagram.edges) };
  }
  if (change.kind === 'node') {
    shape(change, ['kind', 'id', 'name', 'description', 'labels', 'extraPropsJson'], 'Node edit');
    const node = diagram.nodes.find(item => item.id === change.id);
    check(node, 'Node no longer exists');
    check(typeof change.description === 'string', 'Description must be text.');
    const props: Record<string, unknown> = { ...parseExtraProps(change.extraPropsJson, 'node'), name: change.name };
    if (change.description !== '') props.description = change.description;
    // Older diagrams allowed any JSON value here. An unrelated edit must not erase it.
    else if (Object.hasOwn(node.props, 'description') && typeof node.props.description !== 'string') props.description = node.props.description;
    const edited = { ...node, labels: change.labels, props };
    validateNode(edited);
    return { ...diagram, nodes: diagram.nodes.map(item => item === node ? edited : item) };
  }
  shape(change, ['kind', 'id', 'from', 'to', 'label', 'description', 'extraPropsJson'], 'Edge edit');
  const props = { ...parseExtraProps(change.extraPropsJson, 'edge'), description: change.description };
  if (change.kind === 'create-edge') return insertEdge(diagram, { id: change.id, from: change.from, to: change.to, label: change.label, props });
  check(change.kind === 'edge', 'Invalid edit kind');
  const edge = diagram.edges.find(item => item.id === change.id);
  check(edge, 'Edge no longer exists');
  const edited = { ...edge, from: change.from, to: change.to, label: change.label, props };
  validateEdge(edited, new Set(diagram.nodes.map(item => item.id)));
  return { ...diagram, edges: diagram.edges.map(item => item === edge ? edited : item) };
}

export function setEdgeDescription(diagram: CanvasDiagram, operation: unknown): CanvasDiagram {
  shape(operation, ['id', 'description'], 'Set edge description operation');
  const { id: edgeId, description } = operation;
  check(id(edgeId), 'Expected a valid edge ID');
  check(typeof description === 'string', 'Expected a text edge description');
  const edge = diagram.edges.find(item => item.id === edgeId);
  check(edge, `Unknown edge ID: ${edgeId}`);
  if (edge.props.description === description) return diagram;
  return {
    ...diagram,
    edges: diagram.edges.map(item => item === edge ? { ...edge, props: { ...edge.props, description } } : item),
  };
}

export function deleteEdge(diagram: CanvasDiagram, operation: unknown): CanvasDiagram {
  shape(operation, ['id'], 'Delete edge operation');
  const { id: edgeId } = operation;
  check(id(edgeId), 'Expected a valid edge ID');
  const edges = diagram.edges.filter(edge => edge.id !== edgeId);
  check(edges.length !== diagram.edges.length, `Unknown edge ID: ${edgeId}`);
  return { ...diagram, edges };
}

export function deleteNode(diagram: CanvasDiagram, operation: unknown): CanvasDiagram {
  let cascade = false;
  if (record(operation) && Object.hasOwn(operation, 'cascade')) {
    shape(operation, ['id', 'cascade'], 'Delete node operation');
    check(typeof operation.cascade === 'boolean', 'Expected cascade to be a boolean');
    cascade = operation.cascade;
  } else shape(operation, ['id'], 'Delete node operation');
  const { id: nodeId } = operation;
  check(isNodeId(nodeId), 'Expected a valid node ID');
  const nodes = diagram.nodes.filter(node => node.id !== nodeId);
  check(nodes.length !== diagram.nodes.length, `Unknown node ID: ${nodeId}`);
  const edges = diagram.edges.filter(edge => edge.from !== nodeId && edge.to !== nodeId);
  const connected = diagram.edges.length - edges.length;
  check(!connected || cascade, `Node has ${connected} connected ${connected === 1 ? 'edge' : 'edges'}. Pass "cascade": true to delete the node and its edges.`);
  const layout = { ...diagram.layout };
  delete layout[nodeId];
  return { ...diagram, nodes, edges, layout };
}

export function addEdge(diagram: CanvasDiagram, operation: unknown): CanvasDiagram {
  if (record(operation) && !Object.hasOwn(operation, 'description')) {
    shape(operation, ['id', 'from', 'to', 'label'], 'Add edge operation');
    return insertEdge(diagram, { ...operation, props: {} });
  }
  shape(operation, ['id', 'from', 'to', 'label', 'description'], 'Add edge operation');
  const { description, ...fields } = operation;
  return insertEdge(diagram, { ...fields, props: { description } });
}

function insertEdge(diagram: CanvasDiagram, edge: unknown): CanvasDiagram {
  validateEdge(edge, new Set(Object.keys(diagram.layout)));
  check(!diagram.edges.some(other => other.id === edge.id), `Edge ID already exists: ${edge.id}`);
  return { ...diagram, edges: [...diagram.edges, edge] };
}

export function createCanvasCard(diagram: CanvasDiagram, change: unknown, id: string): CanvasDiagram {
  if (record(change) && change.kind === 'duplicate-node') {
    shape(change, ['kind', 'id'], 'Duplicate node');
    const source = diagram.nodes.find(n => n.id === change.id);
    check(source, 'Card no longer exists');
    const node = { ...structuredClone(source), id, props: { ...structuredClone(source.props), name: `${source.props.name} (copy)` } };
    const size = source.size ?? card;
    const anchor = diagram.layout[source.id];
    const position = freeCardPosition(diagram, { x: anchor.x + size.width + nodeGap, y: anchor.y }, size);
    validatePosition(position);
    return { ...diagram, nodes: [...diagram.nodes, node], layout: { ...diagram.layout, [id]: position } };
  }
  if (record(change) && change.kind === 'create-connected-node') {
    shape(change, ['kind', 'name', 'from', 'position'], 'Create connected node');
    check(text(change.name), 'Enter a card name');
    validatePosition(change.position);
    const next = addStandaloneNode(diagram, { props: { name: change.name.trim() } }, id, change.position);
    return addEdge(next, { id: `edge-${change.from}-to-${id}`, from: change.from, to: id, label: defaultCanvasRelation });
  }
  shape(change, ['kind', 'name', 'position'], 'Create node');
  check(change.kind === 'create-node' && text(change.name), 'Enter a card name');
  if (change.position !== null) validatePosition(change.position);
  return addStandaloneNode(diagram, { props: { name: change.name.trim() } }, id, change.position);
}

export function addStandaloneNode(diagram: CanvasDiagram, operation: unknown, nodeId: string, placement: CanvasPosition | null = null): CanvasDiagram {
  check(record(operation), 'Expected node properties');
  const fields = { labels: [], ...operation };
  shape(fields, ['labels', 'props'], 'New node');
  const node = { ...fields, id: nodeId };
  validateNode(node);
  check(!Object.hasOwn(diagram.layout, node.id), `Node ID already exists: ${node.id}`);
  const position = placement ?? freeCardPosition(diagram);
  validatePosition(position);
  return { ...diagram, nodes: [...diagram.nodes, node], layout: { ...diagram.layout, [node.id]: position } };
}

function freeCardPosition(diagram: CanvasDiagram, position = { x: 32, y: 32 }, size = card) {
  // Find the first free slot in the starting column without moving existing cards.
  const boxes = diagram.nodes.map(n => ({ ...diagram.layout[n.id], ...(n.size ?? card) }))
    .filter(b => b.x < position.x + size.width + nodeGap && position.x < b.x + b.width + nodeGap)
    .sort((a, b) => a.y - b.y);
  for (const b of boxes) {
    if (position.y + size.height + nodeGap <= b.y) break;
    position.y = Math.max(position.y, b.y + b.height + nodeGap);
  }
  return position;
}

export function addGeneratedNode(diagram: CanvasDiagram, operation: unknown, nodeId: string): CanvasDiagram {
  shape(operation, ['node', 'edge'], 'Add operation');
  check(record(operation.node), 'Expected node properties');
  const node = { labels: [], ...operation.node };
  shape(node, ['labels', 'props'], 'New node');
  shape(operation.edge, ['id', 'from', 'label', 'props'], 'Incoming edge');
  return addLinked(diagram, { node: { ...node, id: nodeId }, edge: { ...operation.edge, to: nodeId } });
}

export function addLinked(diagram: CanvasDiagram, operation: unknown): CanvasDiagram {
  shape(operation, ['node', 'edge'], 'Add operation');
  const { node, edge } = operation;
  validateNode(node);
  check(!Object.hasOwn(diagram.layout, node.id), `Node ID already exists: ${node.id}`);
  validateEdge(edge, new Set([...Object.keys(diagram.layout), node.id]));
  check(edge.to === node.id, 'Edge must point from an existing node to the new node');
  check(!diagram.edges.some(other => other.id === edge.id), `Edge ID already exists: ${edge.id}`);

  const anchor = diagram.layout[edge.from];
  const source = diagram.nodes.find(item => item.id === edge.from)!;
  // The CLI has no DOM to measure. Reserve the rendered caption's maximum width.
  const local = dagrePositions({ nodes: [source, node], edges: [edge] }, () => ({ width: captionMaxWidth, height: 0 }));
  // Anchor the new branch to the source as placed by the user. Dagre does not pin existing nodes.
  const position = { x: anchor.x + local[node.id].x - local[source.id].x, y: anchor.y + local[node.id].y - local[source.id].y };
  const size = node.size ?? card;
  const column = diagram.nodes.map(n => ({ ...diagram.layout[n.id], ...(n.size ?? card) }))
    .filter(other => other.x < position.x + size.width + 16 && position.x < other.x + other.width + 16);
  if (column.some(other => other.y < position.y + size.height + 16 && position.y < other.y + other.height + 16)) {
    position.y = column.reduce((bottom, other) => Math.max(bottom, other.y + other.height + nodeGap), position.y);
  }
  validatePosition(position);
  return {
    ...diagram,
    nodes: [...diagram.nodes, node],
    edges: [...diagram.edges, edge],
    layout: { ...diagram.layout, [node.id]: position },
  };
}

