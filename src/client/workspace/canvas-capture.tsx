import { Background, ConnectionMode, ReactFlow, getNodesBounds, getViewportForBounds, type ReactFlowInstance } from '@xyflow/react';
import { useMemo, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { inferLayoutDirection } from '../../shared/canvas.mts';
import type { CanvasCaptureFrame, CanvasCaptureInput, CanvasCaptureRegion } from '../../shared/canvas-screenshot';
import { TooltipProvider } from '../ui/shadcn/tooltip';
import { canvasEdgePorts, canvasRoutingKey, edgeTypes, flowEdges, flowNodes, nodeTypes, readCanvasRouting, type CanvasNode } from './canvas';
import { useCanvasCaptionLayout } from './canvas-caption-layout';
import { CanvasEdgePresentation, type CanvasFlowEdge } from './canvas-edge';

const minZoom = 0.00001;
const maxZoom = 1.5;
const padding = 0.15;
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
type Flow = ReactFlowInstance<CanvasNode, CanvasFlowEdge>;

function CaptureView({ nodes, edges, direction, routing, region, ready }: {
  nodes: CanvasNode[]; edges: CanvasFlowEdge[]; direction: ReturnType<typeof inferLayoutDirection>;
  routing: ReturnType<typeof readCanvasRouting>; region?: CanvasCaptureRegion; ready(flow: Flow): void;
}) {
  const area = useRef<HTMLDivElement>(null);
  const captions = useCanvasCaptionLayout(area, true);
  const ports = useMemo(() => routing === 'orthogonal' ? canvasEdgePorts(nodes, edges, direction) : undefined, [nodes, edges, direction, routing]);
  const captureMaxZoom = region ? 3 : maxZoom;
  const viewport = getViewportForBounds(region ?? getNodesBounds(nodes), innerWidth, innerHeight, minZoom, captureMaxZoom, region ? 0 : padding);
  return <div ref={area} className="h-screen w-screen bg-background text-foreground">
    {nodes.length ? <TooltipProvider><CanvasEdgePresentation value={{ routing, direction, captions, ports }}>
      <ReactFlow className="canvas-flow" nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} connectionMode={ConnectionMode.Loose} onInit={ready}
        minZoom={minZoom} maxZoom={captureMaxZoom} defaultViewport={viewport} nodesDraggable={false} nodesConnectable={false} nodesFocusable={false}
        edgesFocusable={false} elementsSelectable={false} panOnDrag={false} zoomOnScroll={false}>
        <Background color="var(--border)" />
      </ReactFlow>
    </CanvasEdgePresentation></TooltipProvider> : <p className="p-4 text-sm text-muted-foreground">This canvas is empty.</p>}
  </div>;
}

export async function renderCanvasCapture({ snapshot, root: workspaceRoot, taskId, file, region }: CanvasCaptureInput): Promise<CanvasCaptureFrame | undefined> {
  const host = document.getElementById('root')!;
  const nodes = flowNodes(snapshot), edges = flowEdges(snapshot);
  const root = createRoot(host);
  if (!nodes.length) {
    root.render(<CaptureView nodes={nodes} edges={edges} direction="LR" routing="straight" ready={() => {}} />);
    await frame(); await frame();
    return;
  }
  const flow = await new Promise<Flow>(ready => root.render(<CaptureView nodes={nodes} edges={edges}
    direction={inferLayoutDirection(snapshot.diagram)} routing={readCanvasRouting(canvasRoutingKey(workspaceRoot, taskId, file))} region={region} ready={ready} />));
  await document.fonts.ready;
  for (let attempts = 0; host.querySelectorAll('.react-flow__edge-path').length < edges.length; attempts++) {
    if (attempts === 120) throw new Error('Some Canvas edges did not render.');
    await frame();
  }
  await frame(); await frame();

  const view = flow.getViewport();
  const area = host.querySelector('.canvas-flow')!.getBoundingClientRect();
  if (region) {
    return { viewportWidth: innerWidth, viewportHeight: innerHeight, rect: {
      x: area.left + view.x + region.x * view.zoom, y: area.top + view.y + region.y * view.zoom,
      width: region.width * view.zoom, height: region.height * view.zoom,
    } };
  }
  // React Flow fits the cards. Fit the edge paths and captions too, including labels outside the card bounds.
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const element of host.querySelectorAll('.react-flow__node,.react-flow__edge-path,[data-canvas-caption]')) {
    const rect = element.getBoundingClientRect();
    left = Math.min(left, rect.left); top = Math.min(top, rect.top);
    right = Math.max(right, rect.right); bottom = Math.max(bottom, rect.bottom);
  }
  const bounds = { x: (left - area.left - view.x) / view.zoom, y: (top - area.top - view.y) / view.zoom,
    width: (right - left) / view.zoom, height: (bottom - top) / view.zoom };
  await flow.setViewport(getViewportForBounds(bounds, area.width, area.height, minZoom, maxZoom, padding));
  await frame(); await frame();
}
