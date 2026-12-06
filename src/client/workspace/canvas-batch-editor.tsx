import { useId, useMemo, useState } from 'react';
import { Background, Controls, MarkerType, Position, ReactFlow } from '@xyflow/react';
import { batchLimit, listNames, planBatch, type CanvasBatch } from '../../shared/canvas-batch.mts';
import { card, type CanvasSnapshot, type LayoutDirection } from '../../shared/canvas.mts';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '../ui/shadcn/dialog';
import { Button } from '../ui/shadcn/button';
import { Textarea } from '../ui/shadcn/textarea';
import { NativeSelect, NativeSelectOption } from '../ui/shadcn/native-select';
import { displayError } from './display-error';

export function BatchEditor({ initial, snapshot, latest, anchor, direction, close, save }: {
  initial: string; snapshot: CanvasSnapshot; latest?: CanvasSnapshot | null; anchor: string | null; direction: LayoutDirection;
  close(): void; save(revision: string, operation: CanvasBatch): Promise<void>;
}) {
  const id = useId();
  const [base, setBase] = useState(snapshot), [text, setText] = useState(initial);
  const [mode, setMode] = useState<CanvasBatch['mode']>('chain'), [axis, setAxis] = useState(direction);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const request = useMemo((): CanvasBatch => ({ kind: 'batch', names: listNames(text), anchor, mode, direction: axis }), [text, anchor, mode, axis]);
  const preview = useMemo(() => {
    try {
      const p = planBatch(base.diagram, request);
      const horizontal = axis === 'LR';
      const node = (key: number, name: string, position: typeof p.positions[number], size = card) => ({ id: String(key), position, ...size, data: { label: name },
        sourcePosition: horizontal ? Position.Right : Position.Bottom, targetPosition: horizontal ? Position.Left : Position.Top,
        style: { background: key === -1 ? 'var(--muted)' : 'var(--card)', color: 'var(--foreground)', borderColor: key === -1 ? 'var(--border)' : 'var(--color-primary-action)', overflow: 'hidden' } });
      const nodes = p.positions.map((pos,i) => node(i,p.names[i],pos));
      if (p.anchor) nodes.unshift(node(-1,p.anchor.props.name,base.diagram.layout[p.anchor.id],p.anchor.size));
      const edges = p.links.map(l => ({ id: `${l.from}/${l.to}`, source: String(l.from), target: String(l.to), markerEnd: { type: MarkerType.ArrowClosed } }));
      return { nodes, edges };
    } catch (e) { return { error: displayError(e) }; }
  }, [base, request, axis]);
  const stale = latest?.revision !== base.revision;
  async function submit() {
    if (busy || stale || !preview.nodes) return;
    setBusy(true); setError('');
    try { await save(base.revision, request); close(); }
    catch (e) { setError(displayError(e)); setBusy(false); }
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}><DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
    <DialogTitle>Build from list</DialogTitle><DialogDescription>One card per line. Paste plain text, bullets or numbered steps. Existing cards stay in place.</DialogDescription>
    <div className="grid gap-3 sm:grid-cols-2"><label className="grid content-start gap-1 text-xs">Card names<Textarea autoFocus rows={7} disabled={busy} value={text} placeholder={'Build image\nRun migrations\nDeploy service\nVerify health'} onChange={e => setText(e.target.value)} /></label>
    <div className="grid content-start gap-2 text-xs"><span>Starting card: <strong>{base.diagram.nodes.find(n => n.id === anchor)?.props.name ?? 'None'}</strong></span>
      <label>Connections<NativeSelect className="w-full" disabled={busy} value={mode} onChange={e => setMode(e.target.value as CanvasBatch['mode'])}><NativeSelectOption value="chain">Sequence</NativeSelectOption><NativeSelectOption value="branches" disabled={!anchor}>Branches from starting card</NativeSelectOption><NativeSelectOption value="separate">No connections</NativeSelectOption></NativeSelect></label>
      <label>Layout<NativeSelect className="w-full" disabled={busy} value={axis} onChange={e => setAxis(e.target.value as LayoutDirection)}><NativeSelectOption value="LR">Horizontal</NativeSelectOption><NativeSelectOption value="TB">Vertical</NativeSelectOption></NativeSelect></label>
    </div></div>
    {preview.nodes ? <><div className="h-52 rounded border bg-muted/30" aria-label="Batch preview"><ReactFlow key={`${axis}:${mode}:${preview.nodes.length}:${base.revision}`} id={id} nodes={preview.nodes} edges={preview.edges} fitView minZoom={0.01} fitViewOptions={{ padding: 0.15, maxZoom: 1 }} nodesDraggable={false} nodesConnectable={false} elementsSelectable={false} deleteKeyCode={null}><Background/><Controls showInteractive={false}/></ReactFlow></div><p role="status" className="text-xs">{request.names.length} new cards · {preview.edges.length} connections · one undo step</p></> : <p className="text-xs">{request.names.length ? preview.error : `Paste up to ${batchLimit} card names to preview the diagram.`}</p>}
    {stale && <div role="alert" className="text-xs">Canvas changed. Review the updated placement before adding cards. {latest && <Button type="button" size="xs" variant="outline" onClick={() => { setBase(latest); setError(''); }}>Update preview</Button>}</div>}
    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    <div className="flex justify-end gap-2"><Button type="button" variant="outline" disabled={busy} onClick={close}>Cancel</Button><Button type="button" disabled={busy || stale || !preview.nodes} onClick={() => void submit()}>Add cards</Button></div>
  </DialogContent></Dialog>;
}
