import { useRef, useState, type PointerEvent } from 'react';
import { inkHeight, inkWidth, maxPoints, maxStrokes, type Ink } from '../../shared/canvas-workshop.mts';
import { Button } from '../ui/shadcn/button';

function Lines({ strokes }: { strokes: Ink }) {
  return strokes.map((line,i) => line.length === 1 ? <circle key={i} cx={line[0][0]} cy={line[0][1]} r="1.5" fill="currentColor"/> : <polyline key={i} points={line.map(p=>p.join(',')).join(' ')} fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"/>);
}
const view = `0 0 ${inkWidth} ${inkHeight}`;
export function SketchThumbnail({ink}: {ink:Ink}) {return <svg viewBox={view} aria-label="Sketch" role="img" className="w-full rounded bg-muted/40"><Lines strokes={ink}/></svg>;}
export function SketchPad({ ink, change, disabled }: { ink:Ink; change(value:Ink):void; disabled:boolean }) {
  const active = useRef<number|null>(null), points = useRef<Ink[number]>([]);
  const [preview,setPreview] = useState<Ink[number]>([]);
  function point(e:PointerEvent<SVGSVGElement>):[number,number] {
    const rect=e.currentTarget.getBoundingClientRect();
    const scaled=(n:number,max:number)=>Math.round(Math.min(max,Math.max(0,n)));
    return [scaled((e.clientX-rect.left)*inkWidth/rect.width,inkWidth),scaled((e.clientY-rect.top)*inkHeight/rect.height,inkHeight)];
  }
  function append(e:PointerEvent<SVGSVGElement>) { const p=point(e), prev=points.current.at(-1); if(points.current.length<maxPoints && (!prev || p[0]!==prev[0] || p[1]!==prev[1])) points.current.push(p); }
  function reset(){active.current=null; points.current=[];setPreview([]);}
  return <div><div className="flex items-center justify-between"><span className="text-xs">Sketch · draw with mouse, pen or touch</span><Button type="button" size="xs" variant="ghost" disabled={disabled || !ink.length} onClick={()=>change(ink.slice(0,-1))}>Undo stroke</Button></div>
    <svg viewBox={view} preserveAspectRatio="none" aria-label="Sketch pad" className="block aspect-[8/3] max-h-44 w-full touch-none cursor-crosshair rounded border bg-muted/30" onPointerDown={e=>{if(disabled || e.button!==0 || active.current!==null || ink.length>=maxStrokes)return;active.current=e.pointerId;e.currentTarget.setPointerCapture(e.pointerId);append(e);setPreview([...points.current]);}} onPointerMove={e=>{if(active.current===e.pointerId){append(e);setPreview([...points.current]);}}} onPointerUp={e=>{if(active.current!==e.pointerId)return;append(e);change([...ink,points.current]);reset();}} onLostPointerCapture={reset} onPointerCancel={reset}>
      <Lines strokes={preview.length?[...ink,preview]:ink}/></svg>
    {ink.length>=maxStrokes && <p className="text-xs">Sketch is full. Undo a stroke to continue.</p>}
  </div>;
}
