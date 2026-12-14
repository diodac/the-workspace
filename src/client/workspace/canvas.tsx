import { Background, ConnectionMode, Controls, Handle, MarkerType, NodeResizeControl, NodeToolbar, Position, ReactFlow, getViewportForBounds, useEdgesState, type ReactFlowInstance, type CoordinateExtent, type EdgeMarker, type Node, type OnNodesChange, type ReactFlowProps } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import './canvas.css';
import { createContext, useContext, useCallback, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { defaultCanvasNodeLabel, defaultCanvasRelation, arrangeCanvas, arrangeCanvasSelection, canvasPathError, canvasNodeEdit, canvasPositionPatch, canvasSuffix, card, formatExtraProps, inferLayoutDirection, isCanvasPath, maxCanvasPathLength, maxCoordinate, minCardSize, maxCardSize, type CanvasFileName, type CanvasPosition, type CanvasSnapshot, type LayoutDirection } from '../../shared/canvas.mts';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '../ui/shadcn/dialog';
import { Lightbulb, ListPlus, MessageSquare, Plus, Search, Undo2 } from 'lucide-react';
import { BrowserLinkNavigation } from '../browser-link-navigation';
import { BrandMark } from '../ui/brand-marks';
import { Button } from '../ui/shadcn/button';
import { NativeSelect, NativeSelectOption } from '../ui/shadcn/native-select';
import { Input } from '../ui/shadcn/input';
import { Textarea } from '../ui/shadcn/textarea';
import { Popover, PopoverClose, PopoverContent, PopoverTitle, PopoverTrigger } from '../ui/shadcn/popover';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../ui/shadcn/tooltip';
import { traceCanvas } from './canvas-trace.mts';
import { CanvasTraceBar, type TraceRequest } from './canvas-trace-bar';
import { BatchEditor } from './canvas-batch-editor';
import { isNote } from '../../shared/canvas-workshop.mts';
import { SketchThumbnail } from './canvas-sketch';
import { CanvasAskPi } from './canvas-ask-pi';
import { selectionQuote, questionContext } from './canvas-question.mts';
import { CanvasWorkshop } from './canvas-workshop';
import { CanvasFind } from './canvas-find';
import { CanvasInlineName } from './canvas-inline-name';
import { CanvasDescriptionTooltipBody } from './canvas-description';
import { canvasNodeLink } from './canvas-node-link';
import { CanvasItemEditor, type CanvasEditTarget } from './canvas-item-editor';
import { displayError } from './display-error';
import { useCanvasCaptionLayout } from './canvas-caption-layout';
import { CanvasStyleToolbar, paint } from './canvas-style-toolbar';
import { CanvasEdgeTools, CanvasEdgePresentation, CanvasEdge, type CanvasConnectionStyle, type CanvasFlowEdge } from './canvas-edge';
import { canvasCardRadius, distributePorts } from './canvas-edge-geometry.mts';
import { canvasHoverHighlights, reduceCanvasHover } from './canvas-hover.mts';
import { createCanvasSessions, initialCanvasState } from './canvas-sync.mts';

export type CanvasNode = Node<{ label: ReactNode }>;
const ResizeActions = createContext<{ start(id: string): void; active(id: string): boolean; end(id: string, bounds: typeof card & CanvasPosition): void } | null>(null);
function FlowCard({ id, data }: { id: string; data: CanvasNode['data'] }) {
  const resize = useContext(ResizeActions);
  return <>{data.label}
    {[Position.Left, Position.Top, Position.Right, Position.Bottom].map(side => <Handle key={side} id={side} type="source" position={side} />)}
    {(['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const).map(corner => <NodeResizeControl key={corner} position={corner} className="canvas-resize-handle nodrag nopan" minWidth={minCardSize.width} minHeight={minCardSize.height} maxWidth={maxCardSize} maxHeight={maxCardSize}
      onResizeStart={() => resize?.start(id)} shouldResize={() => !!resize?.active(id)} onResizeEnd={(_, size) => resize?.end(id, size)} />)}
  </>;
}
function CardDescription({ value }: { value: unknown }) {
  const description = typeof value === 'string' ? value.trim() : '';
  if (!description) return null;
  return <Tooltip>
    <TooltipTrigger asChild>
      <Button type="button" size="icon-xs" variant="compact-ghost" aria-label="Show description" className="nodrag nopan size-4 rounded-sm"
        onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
        <MessageSquare aria-hidden="true" />
      </Button>
    </TooltipTrigger>
    <TooltipContent sideOffset={6} collisionPadding={8} className="max-w-[min(22rem,var(--radix-tooltip-content-available-width))]">
      <CanvasDescriptionTooltipBody text={description} />
    </TooltipContent>
  </Tooltip>;
}

function CardFooter({ link, labels }: { link: ReturnType<typeof canvasNodeLink>; labels: string[] }) {
  const followBrowserLink = useContext(BrowserLinkNavigation);
  const [failedHref, setFailedHref] = useState<string>();
  const tags = labels.filter(label => label !== defaultCanvasNodeLabel).join(' · ');
  if (!link && !tags) return null;
  const failed = !!link && failedHref === link.href;
  return <div className="canvas-card-footer flex min-w-0 shrink-0 flex-col items-start text-xs">
    {tags && <span className="canvas-card-tags max-w-full truncate text-muted-foreground" title={tags}>{tags}</span>}
    {link && <a href={link.href} aria-label={link.accessibleLabel}
      title={failed ? `Could not open link: ${link.href}` : link.href} draggable={false}
      className="canvas-card-link nodrag nopan inline-flex min-w-0 max-w-full items-center gap-1 rounded-xs text-primary-action underline underline-offset-2 focus-visible:outline-ring"
      onAuxClick={event => event.preventDefault()} onDoubleClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}
      onClick={event => {
        event.preventDefault(); event.stopPropagation();
        if (!event.isTrusted || event.detail > 1) return;
        setFailedHref(undefined);
        if (followBrowserLink?.(event.nativeEvent, event.currentTarget, link.href)) return;
        void window.workspace?.openWebLink(link.href).catch(() => setFailedHref(link.href));
      }}>
      {link.brand && <BrandMark brand={link.brand} />}<span className="min-w-0 truncate">{link.label}</span>
    </a>}
    {failed && <span role="alert" className="sr-only">Could not open Canvas link.</span>}
  </div>;
}

export const nodeTypes = { card: FlowCard };
const nodeExtent: CoordinateExtent = [[-maxCoordinate, -maxCoordinate], [maxCoordinate + card.width, maxCoordinate + card.height]];
const fitViewOptions = { padding: 0.15, maxZoom: 1 };
const flowLabels = { 'controls.fitView.ariaLabel': 'Fit diagram (0)' };
const arrow: EdgeMarker = { type: MarkerType.ArrowClosed, color: 'context-stroke' };
export const edgeTypes = { canvas: CanvasEdge };
const sessions = createCanvasSessions((root, taskId, file) => ({
  read: () => window.workspace.readCanvas(root, taskId, file),
  write: (revision, positions) => window.workspace.moveCanvasNodes(root, taskId, file, revision, positions),
  watch: changed => window.workspace.onCanvasChanged(change => {
    if (change.root === root && change.files.some(entry => entry.taskId === taskId && (entry.file === null || entry.file === file))) changed();
  }),
}));

type TaskScope = { root: string; taskId: string };
type CanvasOpenRequest = import('../../shared/canvas-inspection').CanvasOpenRequest;
type FitRequest = { fitRequest?: CanvasOpenRequest; onFit?(request: CanvasOpenRequest): void };

export function Canvas({ root, taskId, selectedFile, onSelect, showCreate, setShowCreate, visible, fitRequest, onFit }: TaskScope & FitRequest & {
  selectedFile?: CanvasFileName; onSelect(file: CanvasFileName): void;
  showCreate: boolean; setShowCreate(open: boolean): void;
  visible: boolean;
}) {
  const [files, setFiles] = useState<CanvasFileName[]>();
  const [listError, setListError] = useState('');
  const refreshList = useRef<() => void>(undefined);
  const [name, setName] = useState('');
  const [example, setExample] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');

  useEffect(() => {
    let generation = 0;
    function refresh() {
      const request = ++generation;
      void window.workspace.listCanvases(root, taskId).then(
        names => { if (request === generation) { setFiles(names); setListError(''); } },
        error => { if (request === generation) setListError(displayError(error)); },
      );
    }
    refreshList.current = refresh;
    const stop = window.workspace.onCanvasChanged(change => {
      if (change.root === root && change.files.some(entry => entry.taskId === taskId)) refresh();
    });
    refresh();
    return () => { generation++; refreshList.current = undefined; stop(); };
  }, [root, taskId]);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (creating) return;
    const file = `${name.trim()}${canvasSuffix}`;
    if (!isCanvasPath(file)) { setCreateError(canvasPathError); return; }
    setCreating(true);
    setCreateError('');
    try {
      await window.workspace.createCanvas(root, taskId, file, example);
      setFiles(previous => [...new Set([...(previous ?? []), file])].sort());
      refreshList.current?.();
      onSelect(file);
      setShowCreate(false);
      setName('');
      setExample(false);
    } catch (error) { setCreateError(displayError(error)); }
    finally { setCreating(false); }
  }

  return <TooltipProvider delayDuration={250}><section aria-label="Canvas" className="flex min-h-0 min-w-0 flex-1 flex-col">
    {(!selectedFile || showCreate || listError || (files && !files.includes(selectedFile))) && <header className="flex flex-wrap items-center gap-2 border-b border-border p-2">
      <select aria-label="Canvas document" value={selectedFile ?? ''} disabled={creating} className="min-w-0 max-w-full rounded border border-border bg-background px-1 text-xs"
        onChange={event => { if (isCanvasPath(event.target.value)) onSelect(event.target.value); }}>
        <option value="" disabled>{files ? 'Choose a canvas' : listError ? 'Canvas list unavailable' : 'Loading canvases…'}</option>
        {selectedFile && !files?.includes(selectedFile) && <option value={selectedFile}>{selectedFile}</option>}
        {files?.map(file => <option key={file} value={file}>{file}</option>)}
      </select>
      <Popover open={showCreate} onOpenChange={open => {
        if (creating) return;
        setShowCreate(open);
        if (!open) { setName(''); setExample(false); setCreateError(''); }
      }}>
        <PopoverTrigger asChild><Button size="xs" variant="compact-outline">New canvas</Button></PopoverTrigger>
        <PopoverContent align="start" collisionPadding={8} aria-label="New canvas" className="w-72 max-w-[calc(100vw-1rem)] p-3">
          <PopoverTitle>New canvas</PopoverTitle>
          <form onSubmit={event => void create(event)} className="grid gap-3 text-xs">
            <label className="grid gap-1">Canvas name or task-relative path
              <span className="flex items-center gap-1.5">
                <Input aria-label="Canvas name" placeholder="e.g. artefacts/design/architecture" title={canvasPathError} value={name} maxLength={maxCanvasPathLength - canvasSuffix.length} required
                  onChange={event => { setName(event.target.value); setCreateError(''); }} disabled={creating} className="min-w-0 flex-1" />
                <code className="text-muted-foreground">{canvasSuffix}</code>
              </span>
            </label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={example} disabled={creating}
              onChange={event => setExample(event.target.checked)} /> Start with example</label>
            {createError && <p role="alert" className="text-destructive">{createError}</p>}
            <div className="flex justify-end gap-2">
              <PopoverClose asChild><Button type="button" size="sm" variant="compact-ghost" disabled={creating}>Cancel</Button></PopoverClose>
              <Button type="submit" size="sm" disabled={creating || !name.trim()}>{creating ? 'Creating…' : 'Create canvas'}</Button>
            </div>
          </form>
        </PopoverContent>
      </Popover>
      {listError && <Button size="xs" variant="compact-outline" onClick={() => refreshList.current?.()}>Retry list</Button>}
    </header>}
    {listError && <p role="alert" className="border-b border-border px-2 py-1 text-xs text-destructive">Could not list canvases: {listError}</p>}
    {selectedFile ? <CanvasEditor key={JSON.stringify([root, taskId, selectedFile])} root={root} taskId={taskId} file={selectedFile} visible={visible} fitRequest={fitRequest} onFit={onFit} />
      : files && <p className="p-3 text-sm text-muted-foreground">{files.length ? 'Choose a canvas or create a new one.' : 'No canvases in this task yet.'}</p>}
  </section></TooltipProvider>;
}

export function flowNodes(canvas: CanvasSnapshot | null): CanvasNode[] {
  return canvas?.diagram.nodes.map(({ id, labels, props, style, size = card }) => {
    const link = canvasNodeLink(props.url);
    return {
      id,
      position: canvas.diagram.layout[id],
      ...size, type: 'card', sourcePosition: Position.Right, targetPosition: Position.Left,
      ariaLabel: `${props.name}, ${labels.join(', ')}`,
      data: { label: <><div className="canvas-card-content flex max-h-full min-w-0 flex-col overflow-hidden text-left">
        <div className="flex min-h-0 items-start gap-1 overflow-hidden">
          <span className="canvas-card-title min-w-0 text-sm font-medium whitespace-pre-wrap [overflow-wrap:anywhere]" title={props.name}>{props.name}</span>
          <CardDescription value={props.description} />
        </div>
        <CardFooter link={link} labels={labels} />
      </div>{isNote(props.workshop) && !!props.workshop.ink?.length && <div className="ml-auto w-2/5 shrink-0" title={props.workshop.body}><SketchThumbnail ink={props.workshop.ink}/></div>}</> },
      style: {
        display: 'flex', alignItems: 'center', boxSizing: 'border-box',
        border: `${style?.width ?? 1}px solid ${paint(style?.stroke) ?? 'var(--border)'}`, borderRadius: canvasCardRadius,
        paddingInline: 14,
        background: paint(style?.fill, true) ?? 'var(--card)', color: 'var(--foreground)',
      },
    };
  }) ?? [];
}

export function flowEdges(canvas: CanvasSnapshot | null): CanvasFlowEdge[] {
  return canvas?.diagram.edges.map(edge => ({
    id: edge.id, source: edge.from, target: edge.to, ariaLabel: `Connection: ${edge.label}`, type: 'canvas', markerEnd: arrow,
    style: { stroke: paint(edge.style?.stroke), strokeWidth: edge.style?.width }, data: { fill: paint(edge.style?.fill, true) },
    label: edge.label === defaultCanvasRelation ? edge.props.description || undefined : <><strong className="block">{edge.label}</strong><span>{edge.props.description}</span></>,
  })) ?? [];
}

export const canvasRoutingKey = (root: string, taskId: string, file: CanvasFileName) =>
  `workspace:canvas:routing:${JSON.stringify([root, taskId, file])}`;

export function readCanvasRouting(key: string): CanvasConnectionStyle {
  try { return localStorage.getItem(key) === 'orthogonal' ? 'orthogonal' : 'straight'; }
  catch { return 'straight'; }
}

export function canvasEdgePorts(nodes: CanvasNode[], edges: CanvasFlowEdge[], direction: LayoutDirection) {
  return distributePorts(new Map(nodes.map(n => [n.id, {
    ...n.position, width: n.measured?.width ?? n.width ?? card.width, height: n.measured?.height ?? n.height ?? card.height,
  }])), edges, direction);
}

function CanvasEditor({ root, taskId, file, visible, fitRequest, onFit }: TaskScope & FitRequest & { file: CanvasFileName; visible: boolean }) {
  const section = useRef<HTMLDivElement>(null);
  const flowId = useId(); // React Flow uses this ID to scope SVG arrow markers.
  const [state, setState] = useState(initialCanvasState);
  const { canvas, dragging, loading, saving, unsaved, diskPending, readError, saveError, notice } = state;
  const [nodes, setNodes] = useState<CanvasNode[]>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<CanvasFlowEdge>([]);
  const [hover, changeHover] = useReducer(reduceCanvasHover, null);
  const clearHover = useCallback(() => changeHover({ type: 'clear' }), []);
  const hoverHandlers = useMemo<Pick<ReactFlowProps<CanvasNode, CanvasFlowEdge>,
    'onNodeMouseEnter' | 'onNodeMouseLeave' | 'onEdgeMouseEnter' | 'onEdgeMouseLeave'>>(() => ({
    onNodeMouseEnter: (_, { id }) => changeHover({ type: 'enter', target: { kind: 'node', id } }),
    onNodeMouseLeave: (_, { id }) => changeHover({ type: 'leave', target: { kind: 'node', id } }),
    onEdgeMouseEnter: (_, { id }) => changeHover({ type: 'enter', target: { kind: 'edge', id } }),
    onEdgeMouseLeave: (_, { id }) => changeHover({ type: 'leave', target: { kind: 'edge', id } }),
  }), []);
  const diagramNodes = canvas?.diagram.nodes, diagramEdges = canvas?.diagram.edges;
  const [trace, setTrace] = useState<TraceRequest>();
  const traced = useMemo(() => trace && diagramNodes?.some(n => n.id === trace.start) && diagramEdges
    ? traceCanvas(diagramEdges, trace.start, trace.mode, trace.target) : undefined, [trace, diagramNodes, diagramEdges]);
  const highlights = useMemo(() => visible && hover && diagramNodes && diagramEdges
    ? canvasHoverHighlights({ nodes: diagramNodes, edges: diagramEdges }, hover) : null, [visible, hover, diagramNodes, diagramEdges]);
  // Project a transient style onto Flow's props, never into its editable node/edge state.
  const displayNodes = useMemo(() => traced ? nodes.map(n => ({ ...n, className: traced.nodes.has(n.id) ? 'canvas-hovered' : 'canvas-trace-muted' })) : highlights?.nodes.size
    ? nodes.map(node => highlights.nodes.has(node.id) ? { ...node, className: 'canvas-hovered' } : node) : nodes, [nodes, highlights, traced]);
  const displayEdges = useMemo(() => traced ? edges.map(e => ({ ...e, className: traced.edges.has(e.id) ? 'canvas-hovered' : 'canvas-trace-muted', data: { ...e.data, muted: !traced.edges.has(e.id) } })) : highlights?.edges.size
    ? edges.map(edge => highlights.edges.has(edge.id) ? { ...edge, className: 'canvas-hovered', data: { ...edge.data, hovered: true } } : edge) : edges, [edges, highlights, traced]);
  useEffect(() => {
    if (hover && !highlights?.nodes.size) clearHover();
  }, [hover, highlights, clearHover]);
  useEffect(() => {
    window.addEventListener('blur', clearHover);
    return () => window.removeEventListener('blur', clearHover);
  }, [clearHover]);
  const [initialFit, setInitialFit] = useState<boolean>();
  const pane = useRef<HTMLDivElement>(null);
  const [flow, setFlow] = useState<ReactFlowInstance<CanvasNode, CanvasFlowEdge>>();
  const fitted = useRef(false);
  const appliedFit = useRef<FitRequest['fitRequest']>(undefined);
  useLayoutEffect(() => {
    const area = pane.current;
    const explicit = fitRequest && appliedFit.current !== fitRequest;
    if (!area || !flow || !visible || (!explicit && (!initialFit || fitted.current))) return;
    if (explicit && canvas && !canvas.diagram.nodes.length) { appliedFit.current = fitRequest; onFit?.(fitRequest); return; }
    let frame = 0;
    function schedule() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!area || !flow || (explicit ? appliedFit.current === fitRequest : fitted.current) || !area.clientWidth || !area.clientHeight) return;
        const bounds = flow.getNodesBounds(flow.getNodes());
        if (!bounds.width || !bounds.height) return;
        // During session restoration the tab can mount before its split pane has a size.
        const view = getViewportForBounds(bounds, area.clientWidth, area.clientHeight, 0.05, fitViewOptions.maxZoom, fitViewOptions.padding);
        fitted.current = true;
        void flow.setViewport(view);
        if (explicit && fitRequest) { appliedFit.current = fitRequest; onFit?.(fitRequest); }
      });
    }
    const observer = new ResizeObserver(schedule);
    observer.observe(area);
    schedule();
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [flow, visible, initialFit, canvas, fitRequest, onFit]);
  const [direction, setDirection] = useState<LayoutDirection>('LR');
  const routingKey = canvasRoutingKey(root, taskId, file);
  const [routing, setRouting] = useState(() => readCanvasRouting(routingKey));
  function selectRouting(next: CanvasConnectionStyle) {
    setRouting(next);
    try { localStorage.setItem(routingKey, next); } catch { /* Keep the choice for this view. */ }
  }
  const captions = useCanvasCaptionLayout(pane, initialFit !== undefined && visible);
  const ports = useMemo(() => routing === 'orthogonal' ? canvasEdgePorts(nodes, edges, direction) : undefined, [nodes, edges, direction, routing]);
  const edgePresentation = useMemo(() => ({ routing, direction, captions, ports }), [routing, direction, captions, ports]);
  const [layoutError, setLayoutError] = useState('');
  const [confirmRefresh, setConfirmRefresh] = useState(false);
  const sync = useRef<ReturnType<typeof sessions.connect> | null>(null);
  const live = useRef({ state: initialCanvasState, nodes: [] as CanvasNode[], dragging: false });

  const replaceNodes = useCallback((next: CanvasNode[]) => {
    live.current.nodes = next;
    setNodes(next);
  }, []);
  const positionPatch = useCallback(() => {
    const { state: { canvas }, nodes } = live.current;
    return canvas ? canvasPositionPatch(canvas.diagram.layout, nodes) : {};
  }, []);
  const startDrag = useCallback(() => {
    if (live.current.dragging) return;
    if (sync.current?.startDrag()) {
      live.current.dragging = true;
      setConfirmRefresh(false);
    }
  }, []);
  const stopDrag = useCallback(() => {
    if (!live.current.dragging) return;
    live.current.dragging = false;
    sync.current?.finishDrag(positionPatch());
  }, [positionPatch]);
  const resizing = useRef<{ id: string; revision: string; before: typeof card & CanvasPosition } | null>(null);
  const onNodesChange: OnNodesChange<CanvasNode> = useCallback(changes => {
    // Top and left handles emit position changes too; the resize owns the whole gesture.
    if (resizing.current) { replaceNodes(changes.applyTo(live.current.nodes)); return; }
    const positions = changes.getByType('position');
    const previouslyDragging = positions.length && live.current.nodes.some(node => node.dragging);
    if (positions.some(change => change.dragging)) startDrag();
    const { state, dragging } = live.current;
    if (positions.length && (state.loading || (state.dragging && !dragging))) return;
    const next = changes.applyTo(live.current.nodes);
    replaceNodes(next);
    if (!positions.length) return;
    if (!dragging) {
      setConfirmRefresh(false);
      sync.current?.move(positionPatch()); // Arrow keys emit one batch for the whole selection.
    } else if (previouslyDragging && positions.every(change => change.dragging === false) && !next.some(node => node.dragging)) {
      stopDrag(); // Also handles releases reported by Flow without a drag-stop callback.
    }
  }, [positionPatch, replaceNodes, startDrag, stopDrag]);

  useLayoutEffect(() => {
    const connection = sessions.connect(root, taskId, file, (next) => {
      const previous = live.current.state.canvas;
      live.current.state = next;
      if (previous !== next.canvas) {
        if (!previous && next.canvas) setDirection(inferLayoutDirection(next.canvas.diagram));
        const nodeCount = next.canvas?.diagram.nodes.length;
        if (nodeCount !== undefined) setInitialFit(previous => previous ?? (nodeCount > 0));
        // Preserve selection across write acknowledgements so rapid arrow keys keep moving the same cards.
        const current = new Map(live.current.nodes.map(node => [node.id, node]));
        replaceNodes(flowNodes(next.canvas ?? null).map(node => ({ ...node, selected: current.get(node.id)?.selected })));
        if (previous?.diagram.edges !== next.canvas?.diagram.edges) setEdges(old => {
          const selected = new Set(old.filter(e=>e.selected).map(e=>e.id));
          return flowEdges(next.canvas ?? null).map(e=>({...e, selected:selected.has(e.id)}));
        });
      }
      setState(next);
    });
    sync.current = connection;
    return () => { live.current.dragging = false; sync.current = null; connection.close(); };
  }, [root, taskId, file, replaceNodes, setEdges]);

  const unavailable = loading || dragging;
  const [editing, setEditing] = useState<CanvasEditTarget>();
  function editItem(kind: 'node' | 'edge', id: string) {
    if (!canvas || traced || unavailable || saving || unsaved) return;
    if (kind === 'node') {
      const node = canvas.diagram.nodes.find(n => n.id === id);
      if (node) setEditing({ snapshot: canvas, item: canvasNodeEdit(node) });
    } else {
      const edge = canvas.diagram.edges.find(e => e.id === id);
      if (edge) setEditing({ snapshot: canvas, item: { kind, id, from: edge.from, to: edge.to, label: edge.label, description: edge.props.description ?? '', extraPropsJson: formatExtraProps(edge.props, 'edge') } });
    }
  }

  function autoLayout(nextDirection: LayoutDirection) {
    if (autoLayoutDisabled) return;
    const { canvas, loading, dragging } = live.current.state;
    if (!canvas || loading || dragging) return;
    try {
      // Layout dimensions, unlike boundingClientRect, do not include viewport zoom.
      const sizes = new Map(Array.from(section.current!.querySelectorAll<HTMLElement>('[data-canvas-caption]'),
        el => [el.dataset.canvasCaption, { width: el.offsetWidth, height: el.offsetHeight }] as const));
      const measure = (edge: { id: string }) => sizes.get(edge.id);
      const arranged = hasLayoutSelection ? arrangeCanvasSelection(canvas.diagram, selectedNodes, measure, nextDirection)
        : arrangeCanvas(canvas.diagram, measure, nextDirection);
      sync.current?.move(arranged);
      setLayoutError('');
      setConfirmRefresh(false);
    } catch (failure) { setLayoutError(displayError(failure)); }
  }

  const [picked, pick] = useState<{ kind: 'edge' | 'node'; id: string }>();
  const [styling, setStyling] = useState(false);
  const [styleError, setStyleError] = useState('');
  const item = picked?.kind === 'edge' ? diagramEdges?.find(e => e.id === picked.id) : diagramNodes?.find(n => n.id === picked?.id);
  const [deletion, setDeletion] = useState<{ kind: 'edge' | 'node'; id: string; revision: string; count: number }>();
  const [deleteError, setDeleteError] = useState('');
  const [newCard, setNewCard] = useState<{ revision: string; position: CanvasPosition | null }>();
  const [cardName, setCardName] = useState('');
  const [createError, setCreateError] = useState('');
  const [draft, setDraft] = useState<{ snapshot: CanvasSnapshot; position: CanvasPosition; id?: string; from?: string }>();
  const draftNode = draft?.snapshot.diagram.nodes.find(n => n.id === draft.id);
  const sourceNode = draft?.snapshot.diagram.nodes.find(n => n.id === draft.from);
  const sourcePosition = draft && sourceNode && draft.snapshot.diagram.layout[sourceNode.id];
  const [batch, setBatch] = useState<{ snapshot: CanvasSnapshot; anchor: string | null; initial: string }>();
  const [finding, setFinding] = useState(false);
  const [workshop,setWorkshop] = useState(false);
  const selectedNodes = new Set(nodes.filter(n=>n.selected).map(n=>n.id));
  const selectedEdges = new Set(edges.filter(e=>e.selected).map(e=>e.id));
  const selectedItems = [...(diagramNodes ?? []).filter(n=>selectedNodes.has(n.id)), ...(diagramEdges ?? []).filter(e=>selectedEdges.has(e.id))];
  const hasLayoutSelection = selectedItems.length > 0;
  const autoLayoutDisabled = !!traced || unavailable || !nodes.length || (hasLayoutSelection && selectedNodes.size < 2);
  const layoutScope = hasLayoutSelection ? 'selected cards' : 'all cards';
  const single = selectedItems.length === 1 ? { kind: selectedNodes.size ? 'node' as const : 'edge' as const, id:selectedItems[0].id } : undefined;
  const idle = !!canvas && visible && !workshop && !batch && !traced && !finding && !draft && !newCard && !editing && !deletion && !styling && !unavailable && !saving && !unsaved;
  function openBatch(initial: string) {
    if (canvas && idle) setBatch({ snapshot: canvas, anchor: picked?.kind === 'node' && item ? picked.id : null, initial });
  }
  function openNewCard(position: CanvasPosition | null) {
    if (!canvas || !idle) return;
    setCardName(''); setCreateError(''); setNewCard({ revision: canvas.revision, position });
  }
  const [undoError, setUndoError] = useState('');
  async function undo() {
    if (!idle || !canvas?.canUndo) return;
    setStyling(true); setUndoError('');
    try { await window.workspace.editCanvasItem(root, taskId, file, canvas.revision, { kind: 'undo' }); pick(undefined); }
    catch (e) { setUndoError(displayError(e)); }
    finally { await sync.current?.refresh(); setStyling(false); section.current?.focus({ preventScroll: true }); }
  }
  const [duplicateError, setDuplicateError] = useState('');
  async function duplicateCard(id: string) {
    if (!idle || !canvas) return;
    setStyling(true); setDuplicateError('');
    try {
      const saved = await window.workspace.editCanvasItem(root, taskId, file, canvas.revision, { kind: 'duplicate-node', id });
      const copy = saved.diagram.nodes.find(n => !Object.hasOwn(canvas.diagram.layout, n.id));
      await sync.current?.refresh();
      if (copy) focusCard(copy.id);
    } catch (e) { setDuplicateError(displayError(e)); }
    finally { setStyling(false); }
  }
  function focusCard(id: string) {
    const node = live.current.nodes.find(n => n.id === id);
    if (!node || !flow) return;
    pick({ kind: 'node', id });
    replaceNodes(live.current.nodes.map(n => ({ ...n, selected: n.id === id })));
    void flow.setCenter(node.position.x + (node.width ?? card.width) / 2, node.position.y + (node.height ?? card.height) / 2, { zoom: flow.getZoom() });
    section.current?.focus({ preventScroll: true });
  }
  function requestDelete(selection: { kind: 'node' | 'edge'; id: string }) {
    if (!idle || !canvas) return;
    setDeleteError(''); setDeletion({ ...selection, revision: canvas.revision,
      count: canvas.diagram.edges.filter(e => e.to === selection.id || e.from === selection.id).length });
  }
  const toolbar = canvas && selectedItems.length > 0 && !traced && !draft && !editing && !dragging && visible && <CanvasStyleToolbar edge={!selectedNodes.size} styles={selectedItems.map(i=>i.style)}
    trace={single?.kind === 'node' ? () => { setTrace({ start: single.id, mode: 'outgoing' }); section.current?.focus(); } : undefined}
    duplicate={single?.kind === 'node' ? () => void duplicateCard(single.id) : undefined}
    details={single?.kind === 'node' ? () => editItem('node', single.id) : undefined} remove={single ? () => requestDelete(single) : undefined}
    disabled={styling || saving || unsaved || unavailable} apply={async (key,value) => {
      if (!canvas || styling) return;
      setStyling(true); setStyleError('');
      try {
        await window.workspace.editCanvasItem(root, taskId, file, canvas.revision, { kind: 'selection-style', nodes:[...selectedNodes], edges:[...selectedEdges], key, value });
        await sync.current?.refresh();
      } catch (e) { setStyleError(displayError(e)); await sync.current?.refresh(); }
      finally { setStyling(false); }
    }}><CanvasAskPi disabled={!idle} quote={()=>selectionQuote(questionContext(canvas,taskId,file,selectedNodes,selectedEdges))}/></CanvasStyleToolbar>;
  const [resizeError, setResizeError] = useState('');
  const resizeActions = {
    start(id: string) {
      const node = canvas?.diagram.nodes.find(n => n.id === id);
      if (!idle || !node || !canvas || !sync.current?.startDrag()) return;
      resizing.current = { id, revision: canvas.revision, before: { ...canvas.diagram.layout[id], ...(node.size ?? card) } }; setResizeError('');
    },
    active: (id: string) => resizing.current?.id === id,
    async end(id: string, dimensions: typeof card & CanvasPosition) {
      const gesture = resizing.current;
      if (!gesture || gesture.id !== id) return;
      const position = { x: Math.round(dimensions.x), y: Math.round(dimensions.y) };
      const size = { width: Math.round(dimensions.width), height: Math.round(dimensions.height) };
      const changed = size.width !== gesture.before.width || size.height !== gesture.before.height || position.x !== gesture.before.x || position.y !== gesture.before.y;
      try {
        if (changed) await window.workspace.editCanvasItem(root, taskId, file, gesture.revision, { kind: 'resize', id, size, position });
      } catch (e) { setResizeError(displayError(e)); }
      finally { resizing.current = null; sync.current?.finishDrag(); if (changed) await sync.current?.refresh(); }
    },
  };
  const connectable = idle;
  const [connectionError, setConnectionError] = useState('');
  function dropNewCard(from: string, screen: CanvasPosition) {
    if (!flow || !canvas || !connectable) return;
    const p = flow.screenToFlowPosition(screen);
    const position = { x: Math.round(p.x - card.width / 2), y: Math.round(p.y - card.height / 2) };
    pick(undefined); setDraft({ snapshot: canvas, position, from });
  }
  async function newConnection(from: string, to: string) {
    if (!canvas || !connectable || from === to) return;
    const base = `edge-${from}-to-${to}`;
    const ids = new Set(canvas.diagram.edges.map(edge => edge.id));
    let id = base;
    for (let suffix = 2; ids.has(id); suffix++) id = `${base}-${suffix}`;
    pick(undefined);
    setStyling(true); setConnectionError('');
    try { await window.workspace.editCanvasItem(root, taskId, file, canvas.revision, { kind: 'create-edge', id, from, to, label: defaultCanvasRelation, description: '', extraPropsJson: '{}' }); }
    catch (failure) { setConnectionError(displayError(failure)); }
    finally { await sync.current?.refresh(); setStyling(false); }
  }
  return <div ref={section} tabIndex={-1} className="flex min-h-0 min-w-0 flex-1 flex-col outline-none" onPaste={e => {
    if (!idle || !(e.target instanceof Element) || !section.current?.contains(e.target) || e.target.closest('input,textarea,[contenteditable=true],[role=dialog]')) return;
    const text = e.clipboardData.getData('text/plain');
    if (text.trim().includes('\n')) { e.preventDefault(); openBatch(text); }
  }} onKeyDownCapture={e => {
    const target = e.target;
    if (traced && e.key === 'Escape' && !(target instanceof HTMLSelectElement)) { e.stopPropagation(); setTrace(undefined); return; }
    if (!(target instanceof HTMLElement || target instanceof SVGElement) || !section.current?.contains(target)
      || target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="dialog"],[role="combobox"]') || e.nativeEvent.isComposing || e.altKey || e.shiftKey) return;
    if (e.key === '0' && !e.metaKey && !e.ctrlKey && visible && canvas && flow && nodes.length && !unavailable) {
      e.preventDefault(); e.stopPropagation();
      if (!e.repeat) void flow.fitView(fitViewOptions);
      return;
    }
    if (!idle) return;
    if (e.key.toLowerCase() === 'f' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault(); e.stopPropagation(); setFinding(true);
    } else if (e.key.toLowerCase() === 'd' && (e.metaKey || e.ctrlKey) && picked?.kind === 'node') {
      e.preventDefault(); e.stopPropagation(); if (!e.repeat) void duplicateCard(picked.id);
    } else if (e.key.toLowerCase() === 'z' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault(); e.stopPropagation(); if (!e.repeat) void undo();
    } else if (e.key === 'Backspace' && !e.metaKey && !e.ctrlKey) {
      const focused = target.closest<HTMLElement>('.react-flow__node,.react-flow__edge');
      const selection = focused?.dataset.id ? { kind: focused.classList.contains('react-flow__node') ? 'node' as const : 'edge' as const, id: focused.dataset.id } : item && picked;
      if (selection) { e.preventDefault(); e.stopPropagation(); if (!e.repeat) requestDelete(selection); }
    }
  }}> 
    {workshop && canvas && <CanvasWorkshop snapshot={canvas} close={()=>setWorkshop(false)} reveal={id=>{setWorkshop(false);focusCard(id);}} save={async(revision,change)=>{
      try { await window.workspace.editCanvasItem(root,taskId,file,revision,change); } finally { await sync.current?.refresh(); }
    }}/>}
    {batch && <BatchEditor {...batch} latest={canvas} direction={direction} close={() => setBatch(undefined)} save={async (revision, operation) => {
      try { await window.workspace.editCanvasItem(root, taskId, file, revision, operation); }
      finally { await sync.current?.refresh(); }
    }} />}
    {finding && canvas && <CanvasFind nodes={canvas.diagram.nodes} close={() => setFinding(false)} choose={id => { setFinding(false); focusCard(id); }} />}
    {newCard && <Dialog open onOpenChange={open => { if (!open && !styling) setNewCard(undefined); }}>
      <DialogContent showCloseButton={false}><DialogTitle>Add card</DialogTitle>
        <DialogDescription>Create a card without connections.</DialogDescription>
        <form className="grid gap-3" onSubmit={async e => {
          e.preventDefault();
          if (styling || !cardName.trim()) return;
          setStyling(true); setCreateError('');
          try {
            await window.workspace.editCanvasItem(root, taskId, file, newCard.revision, { kind: 'create-node', name: cardName, position: newCard.position });
            pick(undefined); setNewCard(undefined); await sync.current?.refresh();
          } catch (failure) { setCreateError(displayError(failure)); }
          finally { setStyling(false); }
        }}>
          <label className="grid gap-1 text-xs">Card name<Textarea rows={2} autoFocus required disabled={styling} value={cardName} onChange={e => setCardName(e.target.value)} /></label>
          {createError && <p role="alert" className="text-xs text-destructive">{createError}</p>}
          <div className="flex justify-end gap-2"><Button type="button" variant="outline" disabled={styling} onClick={() => setNewCard(undefined)}>Cancel</Button>
            <Button type="submit" disabled={styling || !cardName.trim()}>Create card</Button></div>
        </form>
      </DialogContent></Dialog>}
    {deletion && <Dialog open onOpenChange={open => { if (!open && !styling) setDeletion(undefined); }}><DialogContent showCloseButton={false}>
      <DialogTitle>Delete {deletion.kind}?</DialogTitle><DialogDescription>Remove {deletion.kind === 'node' ? `“${diagramNodes?.find(n => n.id === deletion.id)?.props.name ?? 'card'}”` : 'this connection'}{deletion.kind === 'node' && deletion.count > 0 ? ` and its connections (${deletion.count})` : ''} from this canvas?</DialogDescription>
      {deleteError && <p role="alert" className="text-destructive">{deleteError}</p>}
      <div className="flex justify-end gap-2"><Button variant="outline" disabled={styling} onClick={() => setDeletion(undefined)}>Cancel</Button>
      <Button variant="destructive" disabled={styling || !!deleteError} onClick={async () => {
        setStyling(true);
        try { await window.workspace.editCanvasItem(root, taskId, file, deletion.revision, { kind: 'delete', target: deletion.kind, id: deletion.id });
          pick(undefined); setDeletion(undefined); await sync.current?.refresh(); section.current?.focus({ preventScroll: true }); }
        catch (e) { setDeleteError(displayError(e)); await sync.current?.refresh(); } finally { setStyling(false); }
      }}>Delete</Button></div>
    </DialogContent></Dialog>}
    {editing && <CanvasItemEditor target={editing} close={() => setEditing(undefined)} apply={async change => {
      await window.workspace.editCanvasItem(root, taskId, file, editing.snapshot.revision, change);
      void sync.current?.refresh();
    }} />}
    <header className="flex flex-wrap items-center gap-1 border-b border-border p-2">
      {canvas && <>
        <Button type="button" size="icon-sm" variant="compact-outline" aria-label="Add card" title="Add card" disabled={!idle} onClick={() => openNewCard(null)}><Plus aria-hidden="true" /></Button>
        <Button type="button" size="icon-sm" variant="compact-outline" aria-label="Undo" title="Undo last canvas change (⌘Z / Ctrl+Z)" disabled={!idle || !canvas.canUndo} onClick={() => void undo()}><Undo2 aria-hidden="true" /></Button>
        <Button type="button" size="sm" variant="compact-outline" aria-label="Idea workshop" title="Brainstorm, sketch and collect decisions" disabled={!idle} onClick={()=>setWorkshop(true)}><Lightbulb/>Workshop</Button>
        <Button type="button" size="icon-sm" variant="compact-outline" aria-label="Build from list" title="Build from list · paste multiple lines onto the canvas" disabled={!idle} onClick={() => openBatch('')}><ListPlus aria-hidden="true" /></Button>
        <Button type="button" size="icon-sm" variant="compact-outline" aria-label="Find card" title="Find card (⌘F / Ctrl+F)" disabled={!idle} onClick={() => setFinding(true)}><Search aria-hidden="true" /></Button>
        <Button type="button" size="sm" variant="compact-outline" disabled={autoLayoutDisabled}
          aria-label={hasLayoutSelection ? 'Auto-layout selection' : undefined}
          title={hasLayoutSelection && selectedNodes.size < 2 ? 'Select at least two cards to arrange a selection' : `Arrange ${layoutScope} and save the positions automatically`}
          onClick={() => autoLayout(direction)}>Auto-layout</Button>
        <NativeSelect size="sm" aria-label="Auto-layout direction" title={`Change direction and arrange ${layoutScope}`} value={direction}
          disabled={autoLayoutDisabled}
          onChange={event => {
            const next = event.target.value === 'TB' ? 'TB' : 'LR';
            setDirection(next);
            autoLayout(next);
          }}>
          <NativeSelectOption value="LR">Horizontal →</NativeSelectOption><NativeSelectOption value="TB">Vertical ↓</NativeSelectOption>
        </NativeSelect>
        <NativeSelect size="sm" aria-label="Connection style" title="Change only how connections are drawn" value={routing}
          onChange={event => selectRouting(event.target.value === 'orthogonal' ? 'orthogonal' : 'straight')}>
          <NativeSelectOption value="straight">Straight</NativeSelectOption><NativeSelectOption value="orthogonal">Orthogonal</NativeSelectOption>
        </NativeSelect>
      </>}
      {!!saveError && <Button size="xs" variant="compact-outline" disabled={unavailable || saving}
        onClick={() => sync.current?.retry()}>Retry autosave</Button>}
      {!!(readError || saveError) && <Button size="xs" variant="compact-outline" disabled={unavailable || saving} onClick={() => {
        if (live.current.state.unsaved) setConfirmRefresh(true);
        else void sync.current?.refresh();
      }}>Refresh from disk</Button>}
      <span role="status" className="ml-1 text-xs text-muted-foreground">{loading ? 'Loading…' : saving ? 'Autosaving…' : unsaved ? 'Unsaved positions.' : notice}</span>
    </header>
    {trace && traced && canvas && <CanvasTraceBar request={trace} result={traced} diagram={canvas.diagram} change={setTrace} close={() => setTrace(undefined)} fit={() => void flow?.fitView({ nodes: [...traced.nodes].map(id => ({ id })), padding: 0.18, maxZoom: 1.2 })} />}
    {duplicateError && <p role="alert" className="px-2 text-xs text-destructive">Could not duplicate card: {duplicateError}</p>}
    {connectionError && <p role="alert" className="px-2 text-xs text-destructive">Could not create connection: {connectionError}</p>}
    {resizeError && <p role="alert" className="px-2 text-xs text-destructive">Could not save node size: {resizeError}</p>}
    {undoError && <p role="alert" className="px-2 text-xs text-destructive">Could not undo: {undoError}</p>}
    {styleError && <p role="alert" className="px-2 text-xs text-destructive">Could not save style: {styleError}</p>}
    {!!saveError && <p role="alert" className="border-b border-border px-2 py-1 text-xs text-destructive">Autosave failed: {displayError(saveError)}</p>}
    {!!readError && <p role="alert" className="border-b border-border px-2 py-1 text-xs text-destructive">Could not read canvas: {displayError(readError)}</p>}
    {layoutError && <p role="alert" className="border-b border-border px-2 py-1 text-xs text-destructive">Could not arrange canvas: {layoutError}</p>}
    {confirmRefresh && unsaved && <div className="flex flex-wrap items-center gap-1 border-b border-border p-2 text-xs">
      <span className="mr-1">Refreshing will discard unsaved positions.</span>
      <Button size="xs" variant="destructive" disabled={unavailable || saving} onClick={() => {
        setConfirmRefresh(false);
        void sync.current?.refresh(true);
      }}>Discard changes and refresh</Button>
      <Button size="xs" variant="compact-ghost" onClick={() => setConfirmRefresh(false)}>Keep editing</Button>
    </div>}
    {canvas === null && <p className="p-3 text-sm text-muted-foreground">{file} is missing. Choose another canvas or restore the file on disk.</p>}
    {canvas && canvas.diagram.nodes.length > 0 && <p className="sr-only">Drag a handle onto another card to connect it, or onto empty canvas to create a connected card.</p>}
    {canvas && !canvas.diagram.nodes.length && <p className="p-3 text-sm text-muted-foreground">This canvas is empty. Choose Add card or double-click the canvas to start.</p>}
    {/* Keep the same flow instance, including its viewport, across updates and file removal. */}
    {initialFit !== undefined && <div ref={pane} className={`relative min-h-0 min-w-0 flex-1 bg-muted/40${canvas ? '' : ' invisible'}`} onMouseLeave={clearHover}>
        <ResizeActions value={resizeActions}><CanvasEdgeTools value={{ id: !selectedNodes.size ? selectedEdges.values().next().value : undefined, toolbar, select: (id, additive) => { section.current?.focus({ preventScroll: true }); if(!additive) replaceNodes(live.current.nodes.map(n=>({...n,selected:false}))); setEdges(old=>old.map(e=>({...e,selected:e.id===id ? !(additive && e.selected) : additive && e.selected}))); pick({ kind: 'edge', id }); } }}><CanvasEdgePresentation value={edgePresentation}>
          <ReactFlow multiSelectionKeyCode={['Meta','Control']} selectionKeyCode="Shift" id={flowId} tabIndex={0} aria-label="Diagram" aria-keyshortcuts="0" nodes={displayNodes} edges={displayEdges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} connectionMode={ConnectionMode.Loose} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange}
            onPointerDownCapture={e => {
              if (e.button === 0 && e.target instanceof Element && e.target.classList.contains('react-flow__pane')) {
                e.currentTarget.focus({ preventScroll: true });
              }
            }} zoomOnDoubleClick={false} onDoubleClick={e => {
              if (!(e.target instanceof Element) || !e.target.classList.contains('react-flow__pane') || !flow) return;
              const p = flow.screenToFlowPosition({ x: e.clientX, y: e.clientY });
              if (idle && canvas) { pick(undefined); setDraft({ snapshot: canvas, position: { x: Math.round(p.x), y: Math.round(p.y) } }); }
            }}
            onNodeClick={(_, node) => { if (traced && trace?.mode === 'path') setTrace({ ...trace, target: node.id === trace.start ? undefined : node.id }); else if (!traced) pick({ kind: 'node', id: node.id }); }} onEdgeClick={(_, edge) => pick({ kind: 'edge', id: edge.id })} onPaneClick={() => pick(undefined)}
            {...hoverHandlers} onNodeDoubleClick={(event, node) => { event.stopPropagation(); if (idle && canvas) setDraft({ snapshot: canvas, position: node.position, id: node.id }); }}
            onEdgeDoubleClick={(event, edge) => { event.stopPropagation(); editItem('edge', edge.id); }}
            className="canvas-flow" style={{ colorScheme: 'inherit' }}
            nodeExtent={nodeExtent} nodesDraggable={!traced && !loading && (!dragging || live.current.dragging)} nodesConnectable={connectable} connectOnClick={false} connectionRadius={18}
            isValidConnection={connection => connection.source !== connection.target}
            onConnect={({ source, target }) => newConnection(source, target)}
            onConnectEnd={(event, connection) => {
              // Flow snaps to handles; also accept a drop on the body of a card in this canvas.
              if (connection.isValid || !connection.fromNode || event.type.endsWith('cancel')) return;
              const point = 'changedTouches' in event ? event.changedTouches[0] : event;
              if (!point) return;
              const hit = document.elementFromPoint(point.clientX, point.clientY);
              if (!hit || !pane.current?.contains(hit)) return;
              if (hit.classList.contains('react-flow__pane') && !connection.toNode) {
                void dropNewCard(connection.fromNode.id, { x: point.clientX, y: point.clientY });
                return;
              }
              const other = hit.closest<HTMLElement>('.react-flow__node')?.dataset.id;
              if (!other) return;
              if (connection.fromHandle?.type === 'target') newConnection(other, connection.fromNode.id);
              else newConnection(connection.fromNode.id, other);
            }} edgesReconnectable={false} deleteKeyCode={null}
            onNodeDragStart={startDrag} onNodeDragStop={stopDrag}
            ariaLabelConfig={flowLabels} onInit={setFlow} minZoom={0.05}>
            {draft && <CanvasInlineName initial={draftNode?.props.name ?? ''} position={draft.position} size={draftNode?.size}
              source={sourceNode && sourcePosition ? { x: sourcePosition.x + (sourceNode.size ?? card).width / 2, y: sourcePosition.y + (sourceNode.size ?? card).height / 2 } : undefined}
              close={() => setDraft(undefined)} save={async name => {
                const change = draftNode ? { ...canvasNodeEdit(draftNode), name }
                  : draft.from ? { kind: 'create-connected-node' as const, from: draft.from, name, position: draft.position }
                  : { kind: 'create-node' as const, name, position: draft.position };
                await window.workspace.editCanvasItem(root, taskId, file, draft.snapshot.revision, change);
                await sync.current?.refresh();
              }} />}
            {!!selectedNodes.size && toolbar && <NodeToolbar nodeId={[...selectedNodes]} isVisible position={Position.Bottom}>{toolbar}</NodeToolbar>}
            <Background color="var(--border)" />
            <Controls showInteractive={false} fitViewOptions={fitViewOptions} />
          </ReactFlow>
        </CanvasEdgePresentation></CanvasEdgeTools></ResizeActions>
        {diskPending && <p role="status" className="pointer-events-none absolute top-2 right-2 z-10 rounded border border-border bg-background px-2 py-1 text-xs">Canvas changed on disk.</p>}
      </div>}
  </div>;
}
