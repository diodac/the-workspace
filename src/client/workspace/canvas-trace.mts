export type TraceMode = 'outgoing' | 'incoming' | 'path';
type Relation = { id: string; from: string; to: string };

// Follow the document's directions, not an inferred meaning of a relation label.
// First discovery in BFS is a shortest path even with parallel edges and cycles.
export function traceCanvas(edges: readonly Relation[], start: string, mode: TraceMode, target?: string) {
  const adj = new Map<string, Relation[]>();
  const reverse = mode === 'incoming';
  for (const edge of edges) {
    const key = reverse ? edge.to : edge.from;
    const list = adj.get(key);
    if (list) list.push(edge); else adj.set(key, [edge]);
  }
  const distance = new Map([[start, 0]]), previous = new Map<string, Relation>();
  const queue = [start], activeEdges = new Set<string>();
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i];
    if (mode === 'path' && (!target || id === target)) break;
    for (const edge of adj.get(id) ?? []) {
      activeEdges.add(edge.id);
      const next = reverse ? edge.from : edge.to;
      if (distance.has(next)) continue;
      previous.set(next, edge); distance.set(next, distance.get(id)! + 1); queue.push(next);
    }
  }
  if (mode !== 'path') return { nodes: new Set(queue), edges: activeEdges, distance, path: [] as string[], found: false };
  const found = target !== undefined && distance.has(target);
  const path: string[] = [], nodes = new Set([start]);
  if (found) for (let id = target; id !== start;) {
    const edge = previous.get(id)!;
    nodes.add(id); path.push(edge.id); id = edge.from;
  }
  path.reverse();
  return { nodes, edges: new Set(path), distance, path, found };
}
