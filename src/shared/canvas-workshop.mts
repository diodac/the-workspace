import { addEdge, addStandaloneNode, type CanvasDiagram } from './canvas.mts';

export const lanes = ['ideas', 'questions', 'experiments', 'decisions'] as const;
export type Lane = typeof lanes[number];
export const laneNames: Record<Lane, string> = { ideas: 'Ideas', questions: 'Open questions', experiments: 'To try', decisions: 'Decisions' };
export type Ink = [number, number][][];
export type WorkshopNote = { lane: Lane; body: string; pinned: boolean; ink?: Ink };
export const inkWidth = 480, inkHeight = 180, maxStrokes = 100, maxPoints = 600;
function validInk(value: unknown): value is Ink {
  return Array.isArray(value) && value.length <= maxStrokes && value.every(s => Array.isArray(s) && s.length > 0 && s.length <= maxPoints && s.every(p => Array.isArray(p) && p.length === 2 && p.every((v,i) => Number.isInteger(v) && v >= 0 && v <= (i ? inkHeight : inkWidth))));
}
export type WorkshopChange = { kind: 'workshop'; id: string | null; name: string; note: WorkshopNote; sources?: [string,string] };
export function isNote(value: unknown): value is WorkshopNote {
  if (!value || typeof value !== 'object') return false;
  const n = value as WorkshopNote;
  return lanes.includes(n.lane) && typeof n.body === 'string' && typeof n.pinned === 'boolean' && (n.ink === undefined || validInk(n.ink));
}
export function applyWorkshop(diagram: CanvasDiagram, change: unknown, generate: () => string): CanvasDiagram {
  const c = change as WorkshopChange;
  if (!c || c.kind !== 'workshop' || typeof c.name !== 'string' || !c.name.trim() || !isNote(c.note)) throw new Error('Provide a title and valid note.');
  const note = { lane: c.note.lane, body: c.note.body, pinned: c.note.pinned, ...(c.note.ink ? { ink: c.note.ink } : {}) };
  const props = { name: c.name.trim(), workshop: note };
  if (c.sources !== undefined && (c.id !== null || !Array.isArray(c.sources) || c.sources.length !== 2 || new Set(c.sources).size !== 2 || !c.sources.every(id => diagram.nodes.some(n => n.id === id)))) throw new Error('Choose two different existing source cards.');
  if (c.id === null) {
    const id = generate();
    let next = addStandaloneNode(diagram, { props }, id);
    for (const from of c.sources ?? []) next = addEdge(next, { id: `inspires-${from}-to-${id}`, from, to: id, label: 'INSPIRES' });
    return next;
  }
  const source = diagram.nodes.find(n => n.id === c.id);
  if (!source) throw new Error('This card no longer exists.');
  if ('workshop' in source.props && !isNote(source.props.workshop)) throw new Error('This card already has an unrelated workshop property.');
  return { ...diagram, nodes: diagram.nodes.map(n => n === source ? { ...n, props: { ...n.props, ...props, workshop: { ...(isNote(n.props.workshop) ? n.props.workshop : {}), ...note } } } : n) };
}

export function workshopNotes(diagram: CanvasDiagram) {
  return diagram.nodes.flatMap(n => isNote(n.props.workshop) ? [{ id: n.id, name: n.props.name, ...n.props.workshop }] : [])
    .sort((a,b) => Number(b.pinned) - Number(a.pinned) || a.id.localeCompare(b.id));
}
export function workshopMarkdown(diagram: CanvasDiagram) {
  const notes = workshopNotes(diagram);
  return lanes.flatMap(lane => {
    const group = notes.filter(n => n.lane === lane);
    return group.length ? [`## ${laneNames[lane]}\n\n` + group.map(n => `- ${n.pinned ? '★ ' : ''}${n.name.replace(/\s*\n\s*/g,' ')}${n.body ? '\n' + n.body.split('\n').map(l => '  ' + l).join('\n') : ''}`).join('\n')] : [];
  }).join('\n\n');
}
