import type { CanvasLayoutProblem, CanvasLayoutReport } from '../../shared/canvas-inspection';

type Box = { left: number; top: number; right: number; bottom: number };
const intersects = (a: Box, b: Box) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.1
  && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.1;

export function inspectRenderedCanvas(host: HTMLElement): CanvasLayoutReport {
  const nodes = [...host.querySelectorAll<HTMLElement>('.react-flow__node[data-id]')].map(el => ({ el, id: el.dataset.id!, box: el.getBoundingClientRect() }));
  const problems: CanvasLayoutProblem[] = [];
  let budget = 32 * 1024;
  function add(problem: CanvasLayoutProblem) {
    // IDs from imported documents can be longer than generated IDs. Do not copy unknown volume to Pi.
    budget -= JSON.stringify(problem).length + 1; // IDs and field names are ASCII.
    if (budget < 0 || problems.length === 200) return false;
    problems.push(problem);
    return true;
  }
  const report = (truncated = false) => ({ problems, truncated });
  for (const { el, id } of nodes) {
    for (const [kind, selector] of [['clipped-title', '.canvas-card-title'], ['clipped-labels', '.canvas-card-tags']] as const) {
      const text = el.querySelector<HTMLElement>(selector);
      if (text && (text.scrollHeight > text.clientHeight || text.scrollWidth > text.clientWidth) && !add({ kind, nodeId: id })) return report(true);
    }
  }
  // Sweep in x order; edge-touching rectangles do not overlap.
  const ordered = [...nodes].sort((a, b) => a.box.left - b.box.left);
  for (const [i, a] of ordered.entries()) {
    for (let j = i + 1; j < ordered.length && ordered[j].box.left < a.box.right; j++) {
      const b = ordered[j];
      if (intersects(a.box, b.box) && !add({ kind: 'overlapping-cards', nodeIds: [a.id, b.id] })) return report(true);
    }
  }
  for (const caption of host.querySelectorAll<HTMLElement>('[data-canvas-caption-placed]')) {
    if (host.ownerDocument.defaultView?.getComputedStyle(caption).visibility !== 'visible') continue;
    const edgeId = caption.dataset.canvasCaption!;
    const box = caption.getBoundingClientRect();
    for (const node of ordered) {
      if (node.box.left >= box.right) break;
      if (intersects(box, node.box) && !add({ kind: 'caption-overlaps-card', edgeId, nodeId: node.id })) return report(true);
    }
  }
  return report();
}
