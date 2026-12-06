import type { CanvasSnapshot } from '../../shared/canvas.mts';
import { isNote } from '../../shared/canvas-workshop.mts';

export function questionContext(snapshot: CanvasSnapshot, task: string, file: string, nodeIds: Set<string>, edgeIds: Set<string>) {
  const { diagram, revision } = snapshot;
  const names = new Map(diagram.nodes.map(n => [n.id,n.props.name]));
  const cards = diagram.nodes.filter(n => nodeIds.has(n.id)).map(n => {
    const props = { ...n.props };
    if (isNote(props.workshop)) {
      const { ink, ...note } = props.workshop;
      props.workshop = { ...note, ...(ink?.length ? { sketch: `${ink.length} strokes in the canvas file` } : {}) };
    }
    return { id:n.id, labels:n.labels, props };
  });
  const connections = diagram.edges.filter(e => edgeIds.has(e.id) || (nodeIds.has(e.from) && nodeIds.has(e.to))).map(e => ({
    id:e.id, type:e.label, props:e.props, selected:edgeIds.has(e.id), from:{id:e.from,name:names.get(e.from)}, to:{id:e.to,name:names.get(e.to)},
  }));
  return { task, file, revision, cards, connections };
}
export function selectionQuote(context: ReturnType<typeof questionContext>) {
  return `Canvas selection (snapshot; connections include links between selected cards):\n${JSON.stringify(context,null,2)}`;
}
