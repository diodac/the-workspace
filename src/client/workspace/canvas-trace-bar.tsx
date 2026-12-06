import { Focus, X } from 'lucide-react';
import type { CanvasDiagram } from '../../shared/canvas.mts';
import { defaultCanvasRelation } from '../../shared/canvas.mts';
import { Button } from '../ui/shadcn/button';
import { NativeSelect, NativeSelectOption } from '../ui/shadcn/native-select';
import { type TraceMode, type traceCanvas } from './canvas-trace.mts';

export type TraceRequest = { start: string; mode: TraceMode; target?: string };
export function CanvasTraceBar({ diagram, request, result, change, close, fit }: {
  diagram: CanvasDiagram; request: TraceRequest; result: ReturnType<typeof traceCanvas>;
  change(next: TraceRequest): void; close(): void; fit(): void;
}) {
  const names = new Map(diagram.nodes.map(n => [n.id, n.props.name]));
  const relations = new Map(diagram.edges.map(e => [e.id, e]));
  const target = request.target && names.has(request.target) ? request.target : '';
  return <section aria-label="Trace connections" className="grid gap-1 border-b bg-muted/40 px-2 py-1 text-xs">
    <div className="flex flex-wrap items-center gap-2">
      <strong className="max-w-56 truncate" title={names.get(request.start)}>Trace: {names.get(request.start)}</strong>
      <NativeSelect size="sm" aria-label="Trace direction" value={request.mode} onChange={e => change({ ...request, mode: e.target.value as TraceMode })}>
        <NativeSelectOption value="outgoing">Follow outgoing</NativeSelectOption><NativeSelectOption value="incoming">Follow incoming</NativeSelectOption><NativeSelectOption value="path">Shortest path to…</NativeSelectOption>
      </NativeSelect>
      {request.mode === 'path' && <NativeSelect size="sm" aria-label="Trace destination" className="max-w-64" value={target} onChange={e => change({ ...request, target: e.target.value })}>
        <NativeSelectOption value="">Pick a card on the canvas</NativeSelectOption>{diagram.nodes.filter(n => n.id !== request.start).map(n => <NativeSelectOption key={n.id} value={n.id}>{n.props.name}</NativeSelectOption>)}
      </NativeSelect>}
      <Button type="button" size="icon-sm" variant="ghost" title="Fit traced cards" aria-label="Fit traced cards" onClick={fit}><Focus /></Button>
      <Button type="button" size="icon-sm" variant="ghost" title="Close trace" aria-label="Close trace" onClick={close}><X /></Button>
    </div>
    <p role="status" className="max-h-20 overflow-auto break-words">{request.mode !== 'path'
      ? `${result.nodes.size - 1} ${request.mode === 'incoming' ? 'upstream' : 'downstream'} cards · ${result.edges.size} connections`
      : !target ? 'Choose a destination to trace a directed path.' : !result.found ? 'No directed path to this card.' : <>{result.path.length} hops: {names.get(request.start)}{result.path.map(id => { const e = relations.get(id)!; return <span key={id}> {e.label === defaultCanvasRelation ? '→' : `—${e.label}→`} {names.get(e.to)}</span>; })}</>}</p>
  </section>;
}
