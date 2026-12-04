import { getSmoothStepPath, Position } from '@xyflow/react';
import type { LayoutDirection } from '../../shared/canvas.mts';

type Point = { x: number; y: number };
type CardBounds = Point & { width: number; height: number };

export const canvasCardRadius = 3;

function outlineDistance(card: CardBounds, ray: Point) {
  const halfWidth = card.width / 2;
  const halfHeight = card.height / 2;
  const radius = Math.min(canvasCardRadius, halfWidth, halfHeight);
  const vx = Math.abs(ray.x), vy = Math.abs(ray.y);
  const distance = Math.min(halfWidth / vx, halfHeight / vy);
  const ox = distance * vx - (halfWidth - radius);
  const oy = distance * vy - (halfHeight - radius);
  if (ox <= 0 || oy <= 0) return distance;

  // In the corner, step back from the bounding-box hit to the rounded border.
  const along = ox * vx + oy * vy;
  const across = ox * vy - oy * vx;
  return distance - along + Math.sqrt(Math.max(0, radius ** 2 - across ** 2));
}

export function floatingEdgeEndpoints(source: CardBounds, target: CardBounds) {
  if (Math.min(source.width, source.height, target.width, target.height) <= 0) return null;
  const start = { x: source.x + source.width / 2, y: source.y + source.height / 2 };
  const end = { x: target.x + target.width / 2, y: target.y + target.height / 2 };
  const dx = end.x - start.x, dy = end.y - start.y;
  const distance = Math.hypot(dx, dy);
  if (!distance) return null;
  const ray = { x: dx / distance, y: dy / distance };
  const from = outlineDistance(source, ray);
  const to = outlineDistance(target, ray);
  // There is no visible segment if the borders meet or cross along the ray.
  if (distance - from - to <= 1e-6) return null;
  return {
    sourceX: start.x + ray.x * from,
    sourceY: start.y + ray.y * from,
    targetX: end.x - ray.x * to,
    targetY: end.y - ray.y * to,
  };
}

function midpoint(points: Point[]) {
  const lengths = points.slice(1).map((p, i) => Math.hypot(p.x - points[i].x, p.y - points[i].y));
  let rest = lengths.reduce((a, b) => a + b, 0) / 2;
  for (const [i, length] of lengths.entries()) {
    if (length && rest <= length) return { x: points[i].x + (points[i + 1].x - points[i].x) * rest / length, y: points[i].y + (points[i + 1].y - points[i].y) * rest / length };
    rest -= length;
  }
  return points[0];
}

function facingSides(source: CardBounds, target: CardBounds, direction: LayoutDirection) {
  const horizontal = direction === 'LR';
  const axis = horizontal ? 'x' : 'y';
  const size = horizontal ? 'width' : 'height';
  const forward = source[axis] < target[axis];
  const sign = forward ? 1 : -1;
  const start = source[axis] + (forward ? source[size] : 0);
  const end = target[axis] + (forward ? 0 : target[size]);
  const gap = (end - start) * sign;
  if (gap <= 0) return null;

  const across = horizontal ? 'y' : 'x';
  const crossSize = horizontal ? 'height' : 'width';
  const sourceCross = source[across] + source[crossSize] / 2;
  const targetCross = target[across] + target[crossSize] / 2;
  const near = horizontal ? Position.Left : Position.Top;
  const far = horizontal ? Position.Right : Position.Bottom;
  return { horizontal, sign, start, end, gap, sourceCross, targetCross,
    sourcePosition: forward ? far : near, targetPosition: forward ? near : far };
}

function routeSides(source: CardBounds, target: CardBounds, direction: LayoutDirection) {
  return facingSides(source, target, direction) ?? facingSides(source, target, direction === 'LR' ? 'TB' : 'LR');
}

export type PortSlots = Partial<Record<'source' | 'target', number>>;

// Fractions along a side. Incoming and outgoing edges share the same pool.
export function distributePorts(cards: Map<string, CardBounds>, edges: readonly { id: string; source: string; target: string }[], direction: LayoutDirection) {
  type Entry = { id: string; end: 'source' | 'target'; cross: number };
  const groups = new Map<string, Entry[]>();
  const slots = new Map<string, PortSlots>();
  for (const edge of edges) {
    const from = cards.get(edge.source), to = cards.get(edge.target);
    if (!from || !to) continue;
    const sides = routeSides(from, to, direction);
    if (!sides) continue;
    for (const end of ['source', 'target'] as const) {
      const key = `${edge[end]}:${sides[`${end}Position`]}`;
      const entries = groups.get(key) ?? [];
      entries.push({ id: edge.id, end, cross: end === 'source' ? sides.targetCross : sides.sourceCross });
      groups.set(key, entries);
    }
  }
  for (const entries of groups.values()) {
    if (entries.length < 2) continue;
    entries.sort((a, b) => a.cross - b.cross || (a.id < b.id ? -1 : 1));
    entries.forEach(({ id, end }, i) => {
      const slot = slots.get(id) ?? {};
      slot[end] = (i + 1) / (entries.length + 1);
      slots.set(id, slot);
    });
  }
  return slots;
}

export function orthogonalEdgeGeometry(source: CardBounds, target: CardBounds, direction: LayoutDirection, slots?: PortSlots) {
  if (Math.min(source.width, source.height, target.width, target.height) <= 0) return null;
  // Respect the selected axis when it has room; manually positioned cards may only have a gap on the other axis.
  const sides = routeSides(source, target, direction);
  if (!sides) return null;
  const { horizontal, start, end, gap, sourcePosition, targetPosition } = sides;
  const size = horizontal ? 'height' : 'width';
  const cross = (mid: number, length: number, fraction = 0.5) => mid + (fraction - 0.5) * Math.max(0, length - 2 * canvasCardRadius);
  const sourceCross = cross(sides.sourceCross, source[size], slots?.source);
  const targetCross = cross(sides.targetCross, target[size], slots?.target);
  const point = (along: number, across: number) => horizontal ? { x: along, y: across } : { x: across, y: along };
  const from = point(start, sourceCross);
  const to = point(end, targetCross);
  // Give the final approach more room than the initial leg, especially for wrapped captions.
  const bend = start + (end - start) / 3;
  const [path] = getSmoothStepPath({
    sourceX: from.x, sourceY: from.y, sourcePosition,
    targetX: to.x, targetY: to.y, targetPosition,
    ...(horizontal ? { centerX: bend } : { centerY: bend }),
    offset: Math.min(20, gap / 4), borderRadius: 0,
  });

  const caption = midpoint([from, point(bend, sourceCross), point(bend, targetCross), to]);
  return { path, caption };
}
