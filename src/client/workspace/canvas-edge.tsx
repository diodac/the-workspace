import { BaseEdge, EdgeToolbar, EdgeLabelRenderer, StraightEdge, useInternalNode, type Edge, type EdgeProps, type InternalNode } from '@xyflow/react';
import { createContext, useContext, type ReactNode } from 'react';
import { captionMaxWidth, card, type LayoutDirection } from '../../shared/canvas.mts';
import { floatingEdgeEndpoints, orthogonalEdgeGeometry, type PortSlots } from './canvas-edge-geometry.mts';

export type CanvasConnectionStyle = 'straight' | 'orthogonal';
export type CanvasFlowEdge = Edge<{ hovered?: boolean; muted?: boolean; fill?: string }>;
export const CanvasEdgeTools = createContext<{ id?: string; toolbar?: ReactNode; select?(id: string, additive: boolean): void }>({});
export const CanvasEdgePresentation = createContext<{ routing: CanvasConnectionStyle; direction: LayoutDirection; ports?: Map<string, PortSlots>; captions?: Record<string, { x: number; y: number }> }>({
  routing: 'straight', direction: 'LR',
});


function bounds(node: InternalNode) {
  return {
    ...node.internals.positionAbsolute,
    width: node.measured.width ?? node.width ?? card.width,
    height: node.measured.height ?? node.height ?? card.height,
  };
}

export function CanvasEdge({ id, source, target, label, style, markerEnd, interactionWidth, data }: EdgeProps<CanvasFlowEdge>) {
  const tools = useContext(CanvasEdgeTools);
  const { routing, direction, ports, captions } = useContext(CanvasEdgePresentation);
  // Subscribe to both live positions, not the last saved diagram or static handles.
  const from = useInternalNode(source);
  const to = useInternalNode(target);
  const straight = routing === 'straight' && from && to && floatingEdgeEndpoints(bounds(from), bounds(to));
  const orthogonal = routing === 'orthogonal' && from && to && orthogonalEdgeGeometry(bounds(from), bounds(to), direction, ports?.get(id));
  const placement = captions?.[id];
  const { x, y } = placement ?? (orthogonal ? orthogonal.caption : { x: straight ? (straight.sourceX + straight.targetX) / 2 : 0, y: straight ? (straight.sourceY + straight.targetY) / 2 : 0 });
  return <>
    {straight && <StraightEdge {...straight} style={style} markerEnd={markerEnd} interactionWidth={interactionWidth} />}
    {orthogonal && <BaseEdge path={orthogonal.path} style={style} markerEnd={markerEnd} interactionWidth={interactionWidth} />}
    {tools.id === id && <EdgeToolbar edgeId={id} x={x} y={y} isVisible alignY="bottom"><div className="-translate-y-6">{tools.toolbar}</div></EdgeToolbar>}
    {label && <EdgeLabelRenderer><div data-canvas-caption={id} data-canvas-caption-placed={placement ? '' : undefined} className={data?.hovered ? 'canvas-caption canvas-hovered' : data?.muted ? 'canvas-caption canvas-trace-muted' : 'canvas-caption'}
      onClick={event => { event.stopPropagation(); tools.select?.(id, event.metaKey || event.ctrlKey); }} style={{ background: data?.fill,
        maxWidth: captionMaxWidth, visibility: straight || orthogonal ? 'visible' : 'hidden', transform: `translate(-50%, -50%) translate(${x}px, ${y}px)`,
      }}>{label}</div></EdgeLabelRenderer>}
  </>;
}
