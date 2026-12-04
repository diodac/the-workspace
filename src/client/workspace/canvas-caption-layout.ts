import { useLayoutEffect, useState, type RefObject } from 'react';

type Point = { x: number; y: number };
type Box = Point & { width: number; height: number };
const gap = 5;

// Work in flow coordinates; zoom never changes the separation between captions.
export function useCanvasCaptionLayout(ref: RefObject<HTMLDivElement | null>, enabled: boolean) {
  const [positions, setPositions] = useState<Record<string, Point>>({});
  useLayoutEffect(() => {
    const area = ref.current;
    if (!area || !enabled) return;
    let frame = 0;
    const resize = new ResizeObserver(schedule);
    function schedule() { cancelAnimationFrame(frame); frame = requestAnimationFrame(place); }
    function place() {
      if (!area) return;
      const paths = new Map(Array.from(area.querySelectorAll<SVGPathElement>('.react-flow__edge-path'), p => [p.closest('.react-flow__edge')?.getAttribute('data-id'), p]));
      const occupied: Box[] = [];
      const matrix = paths.values().next().value?.getScreenCTM();
      if (!matrix?.a || !matrix.d) return;
      for (const node of area.querySelectorAll('.react-flow__node')) {
        const r = node.getBoundingClientRect();
        occupied.push({ x: (r.left - matrix.e) / matrix.a, y: (r.top - matrix.f) / matrix.d, width: r.width / matrix.a, height: r.height / matrix.d });
      }
      const next: Record<string, Point> = Object.create(null);
      const labels = Array.from(area.querySelectorAll<HTMLElement>('[data-canvas-caption]')).sort((a,b) => a.dataset.canvasCaption!.localeCompare(b.dataset.canvasCaption!));
      for (const el of labels) {
        resize.observe(el);
        const id = el.dataset.canvasCaption!, path = paths.get(id);
        if (!path) continue;
        const length = path.getTotalLength(), w = el.offsetWidth, h = el.offsetHeight;
        const at = (fraction: number) => path.getPointAtLength(length * fraction);
        const box = (p: Point) => ({ x: p.x - w / 2, y: p.y - h / 2, width: w, height: h });
        const overlaps = (a: Box, b: Box) => a.x < b.x+b.width+gap && a.x+w+gap > b.x && a.y < b.y+b.height+gap && a.y+h+gap > b.y;
        const mid = at(.5);
        let point: Point | undefined = [.5,.4,.6,.3,.7,.2,.8].map(at).find(p => !occupied.some(b => overlaps(box(p), b)));
        if (!point) {
          // Short or identical paths: choose the nearest free space beside the midpoint.
          const candidates = occupied.flatMap(b => [{ x: mid.x, y: b.y-h/2-gap }, { x: mid.x, y: b.y+b.height+h/2+gap },
            { x: b.x-w/2-gap, y: mid.y }, { x: b.x+b.width+w/2+gap, y: mid.y }]);
          candidates.sort((a,b) => Math.hypot(a.x-mid.x,a.y-mid.y) - Math.hypot(b.x-mid.x,b.y-mid.y));
          point = candidates.find(p => !occupied.some(b => overlaps(box(p), b))) ?? mid;
        }
        next[id] = { x: point.x, y: point.y }; occupied.push(box(point));
      }
      setPositions(old => Object.keys(old).length === Object.keys(next).length && Object.entries(next).every(([k,p]) => old[k]?.x === p.x && old[k]?.y === p.y) ? old : next);
    }
    const mutations = new MutationObserver(schedule);
    mutations.observe(area, { childList: true, subtree: true, attributes: true, attributeFilter: ['d'] });
    schedule();
    return () => { mutations.disconnect(); resize.disconnect(); cancelAnimationFrame(frame); };
  }, [ref, enabled]);
  return positions;
}
