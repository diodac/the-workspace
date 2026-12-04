import type { CanvasDiagram } from '../../shared/canvas.mts';

export type CanvasHoverTarget = { kind: 'node' | 'edge'; id: string };
type CanvasHoverAction = { type: 'enter' | 'leave'; target: CanvasHoverTarget } | { type: 'clear' };

export function reduceCanvasHover(current: CanvasHoverTarget | null, action: CanvasHoverAction): CanvasHoverTarget | null {
  if (action.type === 'clear') return null;
  const same = current?.kind === action.target.kind && current.id === action.target.id;
  if (action.type === 'enter') return same ? current : action.target;
  return same ? null : current;
}

export function canvasHoverHighlights(diagram: Pick<CanvasDiagram, 'nodes' | 'edges'>, hover: CanvasHoverTarget | null) {
  const nodes = new Set<string>();
  const edges = new Set<string>();
  if (hover?.kind === 'node' && diagram.nodes.some(node => node.id === hover.id)) {
    nodes.add(hover.id);
    for (const { id, from, to } of diagram.edges) {
      if (from !== hover.id && to !== hover.id) continue;
      edges.add(id);
      nodes.add(from);
      nodes.add(to);
    }
  } else if (hover?.kind === 'edge') {
    const edge = diagram.edges.find(edge => edge.id === hover.id);
    if (edge) {
      edges.add(edge.id);
      nodes.add(edge.from);
      nodes.add(edge.to);
    }
  }
  return { nodes, edges };
}
