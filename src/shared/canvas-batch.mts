import { card, defaultCanvasRelation, maxCoordinate, validate, type CanvasDiagram, type CanvasPosition, type LayoutDirection } from './canvas.mts';

export const batchLimit = 64;
export type CanvasBatch = { kind: 'batch'; anchor: string | null; names: string[]; mode: 'chain' | 'branches' | 'separate'; direction: LayoutDirection };
export function listNames(text: string) {
  return text.split(/\r?\n/).map(line => line.trim().replace(/^(?:[-*•]|\d+[.)])\s+/, '').trim()).filter(Boolean);
}
export function planBatch(diagram: CanvasDiagram, input: unknown) {
  const request = input as CanvasBatch;
  if (!request || request.kind !== 'batch' || !Array.isArray(request.names) || request.names.length < 1 || request.names.length > batchLimit || !request.names.every(n => typeof n === 'string' && n.trim() && n.length <= 512)) throw new Error(`Use 1–${batchLimit} names, up to 512 characters each.`);
  if (!['chain','branches','separate'].includes(request.mode) || !['LR','TB'].includes(request.direction)) throw new Error('Invalid batch layout');
  const anchor = diagram.nodes.find(n => n.id === request.anchor);
  if (request.anchor !== null && !anchor) throw new Error('The starting card no longer exists.');
  if (request.mode === 'branches' && !anchor) throw new Error('Select a starting card for branches.');
  const occupied = diagram.nodes.map(n => ({ ...diagram.layout[n.id], ...(n.size ?? card) }));
  const horizontal = request.direction === 'LR';
  const origin = anchor ? diagram.layout[anchor.id] : { x: 32, y: 32 };
  const first = { ...origin };
  const along = horizontal ? 'x' : 'y', across = horizontal ? 'y' : 'x';
  const width = horizontal ? 'width' : 'height', height = horizontal ? 'height' : 'width';
  if (anchor) first[along] += (anchor.size ?? card)[width] + 88;
  const positions: CanvasPosition[] = [];
  const links: { from: number; to: number }[] = []; // -1 represents the existing anchor.
  for (const [i] of request.names.entries()) {
    const p = i ? { ...positions[i - 1] } : { ...first };
    if (i) { if (request.mode === 'chain') p[along] += card[width] + 88; else p[across] += card[height] + 36; }
    const blockers = occupied.filter(b => p[along] < b[along] + b[width] + 20 && b[along] < p[along] + card[width] + 20).sort((a,b) => a[across] - b[across]);
    for (const b of blockers) {
      if (p[across] + card[height] + 20 <= b[across]) break;
      p[across] = Math.max(p[across], b[across] + b[height] + 36);
    }
    if (Math.max(Math.abs(p.x), Math.abs(p.y)) > maxCoordinate) throw new Error('Not enough room here. Choose a different starting card.');
    positions.push(p); occupied.push({ ...p, ...card });
    if (request.mode !== 'separate' && (i || anchor)) links.push({ from: request.mode === 'branches' ? -1 : i - 1, to: i });
  }
  return { positions, links, names: request.names.map(n => n.trim()), anchor };
}

export function applyBatch(diagram: CanvasDiagram, input: unknown, generate: () => string) {
  const plan = planBatch(diagram, input);
  const nodes = plan.names.map(name => ({ id: generate(), labels: [], props: { name } }));
  const edges = plan.links.map(link => {
    const from = link.from === -1 ? plan.anchor!.id : nodes[link.from].id, to = nodes[link.to].id;
    return { id: `edge-${from}-to-${to}`, from, to, label: defaultCanvasRelation, props: {} };
  });
  return validate({ ...diagram, nodes: [...diagram.nodes, ...nodes], edges: [...diagram.edges, ...edges], layout: { ...diagram.layout, ...Object.fromEntries(nodes.map((n,i) => [n.id, plan.positions[i]])) } });
}
