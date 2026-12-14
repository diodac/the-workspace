import { card, canvasPathError, isCanvasPath, isNodeId, type CanvasSnapshot } from '../shared/canvas.mts';
import type { CanvasLayoutReport, CanvasOpenRequest } from '../shared/canvas-inspection';
import type { CanvasCaptureInput } from '../shared/canvas-screenshot';
import { canvasRevisionPattern } from './canvas-transaction';
import type { createTaskCanvas } from './task-canvas';

type TaskCanvas = ReturnType<typeof createTaskCanvas>;
type Context = { root: string; taskId: string; checkScope(): void };
const maxPageBytes = 46 * 1024;

function page<T>(items: readonly T[], offset: number, length: number, bytes: (item: T) => number) {
  const result: T[] = [];
  let used = 0;
  while (offset + result.length < items.length && result.length < length) {
    const item = items[offset + result.length];
    const size = bytes(item);
    if (used + size > maxPageBytes && result.length) break;
    used += size;
    result.push(item);
  }
  const end = offset + result.length;
  return { result, nextOffset: end < items.length ? end : null };
}
const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
function readPage({ revision, diagram }: CanvasSnapshot, offset: number, limit: number, view: 'layout' | 'full', nodeIds?: Set<string>) {
  const { layout, version } = diagram;
  const nodes = nodeIds ? diagram.nodes.filter(node => nodeIds.has(node.id)) : diagram.nodes;
  if (nodeIds && nodes.length !== nodeIds.size) throw new Error('At least one requested card does not exist in this Canvas.');
  const edges = nodeIds ? [] : diagram.edges;
  const counts = { nodes: nodes.length, edges: edges.length };
  const abbreviated = (abbreviatedOffsets: number[]) => abbreviatedOffsets.length ? {
    abbreviatedOffsets, note: 'An item exceeds the tool output budget. Read the saved file directly for its full content.',
  } : {};
  if (view === 'layout') {
    const cardEntries = nodes.map(({ id, props, size = card }) => ({ id,
      title: props.name.length > 160 ? `${props.name.slice(0, 159)}…` : props.name,
      ...layout[id], ...size,
    }));
    const edgeEntries = edges.map(({ id, from, to }) => ({ id, from, to }));
    const { result, nextOffset } = page([...cardEntries, ...edgeEntries], offset, limit, value => jsonBytes(value) + 2);
    const abbreviatedOffsets: number[] = [];
    const cards: typeof cardEntries = [], relations: typeof edgeEntries = [];
    for (const [index, item] of result.entries()) {
      if ('title' in item) cards.push(item);
      else if (item.id.length < maxPageBytes - 256) relations.push(item);
      else abbreviatedOffsets.push(offset + index);
    }
    return { view, revision, nodes: cards, edges: relations, counts, offset, nextOffset, ...abbreviated(abbreviatedOffsets) };
  }
  // Retain native item shapes; include the position alongside its node on every page.
  const entries = [...nodes.map(value => ({ kind: 'node' as const, value })), ...edges.map(value => ({ kind: 'edge' as const, value }))];
  const { result, nextOffset } = page(entries, offset, limit, ({ kind, value }) => jsonBytes(value)
    + (kind === 'node' ? value.id.length + jsonBytes(layout[value.id]) : 0) + 10);
  const abbreviatedOffsets: number[] = [];
  const slice = { version, nodes: [] as typeof nodes, edges: [] as typeof edges, layout: {} as typeof layout };
  result.forEach(({ kind, value }, i) => {
    const oversized = jsonBytes(value) > maxPageBytes - 256;
    if (oversized) abbreviatedOffsets.push(offset + i);
    // Even when arbitrary metadata exceeds a page, retain the card's ID and geometry.
    if (kind === 'node') {
      slice.nodes.push(oversized ? { ...value, labels: [], props: { name: value.props.name.slice(0, 512) } } : value);
      slice.layout[value.id] = layout[value.id];
    } else if (!oversized) slice.edges.push(value);
    else if (value.id.length < maxPageBytes - 4096) slice.edges.push({ ...value, label: value.label.slice(0, 512), props: {} });
  });
  return { view, revision, diagram: slice, defaultCardSize: card, counts, offset, nextOffset, ...abbreviated(abbreviatedOffsets) };
}

export type PiCanvasPresentation = {
  inspectCanvas?(input: CanvasCaptureInput, signal: AbortSignal): Promise<CanvasLayoutReport>;
  openCanvas?(input: CanvasOpenRequest): void;
};

export function createPiCanvasHandler(canvas: TaskCanvas, identify: (token: string, signal: AbortSignal) => Promise<Context>, presentation: PiCanvasPresentation = {}) {
  return async (token: string, input: unknown, signal: AbortSignal) => {
    const { root, taskId, checkScope } = await identify(token, signal);
    checkScope();
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Expected a Canvas request.');
    const request = input as Record<string, unknown>;
    const { action, file, revision, operations } = request;
    const args = (...keys: string[]) => {
      if (Object.keys(request).some(key => key !== 'action' && !keys.includes(key))) throw new Error('Unexpected Canvas request field.');
    };
    const paging = () => {
      const { offset = 0, limit = 128 } = request;
      if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 || typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 256) {
        throw new Error('Use a zero-based offset and a limit between 1 and 256.');
      }
      return { offset, limit };
    };
    if (action === 'list') {
      args('offset', 'limit');
      const { offset, limit } = paging();
      const names = await canvas.list(root, taskId, checkScope);
      const { result, nextOffset } = page(names, offset, limit, name => jsonBytes(name) + 1);
      return { files: result, nextOffset };
    }
    if (!isCanvasPath(file)) throw new Error(canvasPathError);
    if (action === 'create' || action === 'edit') {
      args('file', 'operations', ...(action === 'edit' ? ['revision'] : []));
      if (action === 'edit' && (typeof revision !== 'string' || !canvasRevisionPattern.test(revision) || !Array.isArray(operations) || !operations.length)) {
        throw new Error('Edit requires a revision from workspace_canvas read and at least one operation.');
      }
      return { file, ...await canvas.transact(root, taskId, file, action === 'create' ? null : revision as string,
        action === 'create' && !Object.hasOwn(request, 'operations') ? [] : operations, checkScope) };
    }
    if (action === 'read') args('file', 'offset', 'limit', 'revision', 'view', 'nodeIds');
    else if (action === 'check') args('file', 'revision');
    else if (action === 'open') args('file', 'fit');
    else throw new Error('Unknown Canvas action.');
    const { fit = false } = request;
    if (typeof fit !== 'boolean') throw new Error('Fit must be true or false.');
    if (revision !== undefined && (typeof revision !== 'string' || !canvasRevisionPattern.test(revision))) throw new Error('Invalid Canvas revision.');
    const snapshot = await canvas.read(root, taskId, file, checkScope);
    checkScope();
    if (!snapshot) throw new Error('The Canvas document does not exist in this task.');
    if (revision !== undefined && snapshot.revision !== revision) throw new Error('The Canvas changed on disk. Read again from offset 0.');
    if (action === 'check') {
      if (!presentation.inspectCanvas) throw new Error('Canvas layout checks are unavailable in this app instance.');
      const report = await presentation.inspectCanvas({ root, taskId, file, snapshot }, signal);
      checkScope();
      return { file, revision: snapshot.revision, ...report };
    }
    if (action === 'open') {
      if (!presentation.openCanvas) throw new Error('The Workspace Canvas view is unavailable.');
      presentation.openCanvas({ root, taskId, file, fit });
      return { file, openRequested: true, fit };
    }
    const { offset, limit } = paging();
    const { view = 'layout', nodeIds } = request;
    if (view !== 'layout' && view !== 'full') throw new Error('Use layout or full as the Canvas read view.');
    if (nodeIds !== undefined && (!Array.isArray(nodeIds) || !nodeIds.length || nodeIds.length > 128
      || !nodeIds.every(isNodeId) || new Set(nodeIds).size !== nodeIds.length)) throw new Error('Provide between 1 and 128 distinct Canvas card IDs.');
    return { file, ...readPage(snapshot, offset, limit, view, nodeIds === undefined ? undefined : new Set(nodeIds)) };
  };
}
