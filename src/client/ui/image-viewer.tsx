import { Copy, Scan, ZoomIn, ZoomOut } from 'lucide-react';
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from './shadcn/button';

type Point = { x: number; y: number };
type View = Point & { zoom: number };
const fitView: View = { x: 0, y: 0, zoom: 1 };
const maxZoom = 16;
const zoomStep = 1.25;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

async function toPng(blob: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not decode image for copying.');
    context.drawImage(bitmap, 0, 0);
    return canvas.convertToBlob({ type: 'image/png' });
  } finally {
    bitmap.close();
  }
}

export function ImageViewer({ image, label, alt, toolbarEnd }: {
  image: { width: number; height: number; blob: Blob }; label: string; alt: string; toolbarEnd?: ReactNode;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const pointer = useRef<(Point & { id: number }) | undefined>(undefined);
  const [dragging, setDragging] = useState(false);
  const [src, setSrc] = useState<string>();
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [view, setView] = useState(fitView);
  const [copyStatus, setCopyStatus] = useState('');
  const fit = Math.min(size.width / image.width, size.height / image.height) || 1;

  async function copyImage() {
    setCopyStatus('');
    try {
      const { blob } = image;
      // Pass conversion as a promise so the clipboard write starts on the user gesture.
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob.type === 'image/png' ? blob : toPng(blob) })]);
      setCopyStatus('Image copied.');
    } catch { setCopyStatus('Could not copy image.'); }
  }

  useEffect(() => {
    const url = URL.createObjectURL(image.blob);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [image.blob]);

  useLayoutEffect(() => {
    const element = stage.current!;
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = element;
      if (width && height) setSize((current) => current.width === width && current.height === height ? current : { width, height });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, []);

  function bound(next: View): View {
    const scale = fit * next.zoom;
    const x = Math.max(0, (image.width * scale - size.width) / 2);
    const y = Math.max(0, (image.height * scale - size.height) / 2);
    return { zoom: next.zoom, x: clamp(next.x, -x, x), y: clamp(next.y, -y, y) };
  }

  function pan(dx: number, dy: number) {
    setView((current) => {
      const { x, y, zoom } = bound(current);
      return bound({ x: x + dx, y: y + dy, zoom });
    });
  }

  function zoomBy(factor: number, anchor: Point = { x: 0, y: 0 }) {
    setView((current) => {
      const { x, y, zoom } = bound(current);
      const next = clamp(zoom * factor, 1, maxZoom);
      const ratio = next / zoom;
      return bound({ x: anchor.x + (x - anchor.x) * ratio, y: anchor.y + (y - anchor.y) * ratio, zoom: next });
    });
  }

  const wheelZoom = useEffectEvent((event: WheelEvent) => {
    if (!src || !event.deltaY) return;
    event.preventDefault();
    const { left, top, width, height } = stage.current!.getBoundingClientRect();
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1);
    zoomBy(Math.exp(clamp(-delta * 0.004, -0.5, 0.5)), { x: event.clientX - left - width / 2, y: event.clientY - top - height / 2 });
  });
  useEffect(() => {
    const element = stage.current!;
    const onWheel = (event: WheelEvent) => wheelZoom(event);
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, []);

  const { x, y, zoom } = bound(view);
  const scale = fit * zoom;
  const controls = [
    { label: 'Zoom out', icon: ZoomOut, disabled: zoom <= 1, run: () => zoomBy(1 / zoomStep) },
    { label: 'Fit image', icon: Scan, disabled: zoom === 1, run: () => setView(fitView) },
    { label: 'Zoom in', icon: ZoomIn, disabled: zoom >= maxZoom, run: () => zoomBy(zoomStep) },
  ];
  return <section aria-label={label} className="flex min-h-0 min-w-0 flex-1 flex-col">
    <div role="group" aria-label="Image controls" className="flex shrink-0 items-center gap-1 border-b border-border px-2 py-1">
      {controls.map(({ label, icon: Icon, disabled, run }) => (
        <Button key={label} type="button" variant="compact-ghost" size="icon-xs" aria-label={label} title={label} disabled={!src || disabled}
          className="rounded-sm hover:text-accent-foreground disabled:pointer-events-auto" onClick={run}>
          <Icon aria-hidden className="size-3.5" />
        </Button>
      ))}
      <span className="px-1 text-xs tabular-nums text-muted-foreground" title="Zoom relative to fit">{Number(zoom.toFixed(2))}×</span>
      <Button type="button" variant="compact-outline" size="status" disabled={!src} onClick={() => void copyImage()}>
        <Copy aria-hidden className="size-3.5" />Copy image
      </Button>
      <span role="status" title={copyStatus || undefined} className="truncate text-xs text-muted-foreground">{copyStatus}</span>
      {toolbarEnd}
    </div>
    <div ref={stage} role="group" aria-label="Pan and zoom image" tabIndex={0}
      className={`relative grid min-h-0 flex-1 touch-none select-none place-items-center overflow-hidden bg-muted/40 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring ${dragging ? 'cursor-grabbing' : zoom > 1 ? 'cursor-grab' : ''}`}
      onPointerDown={(event) => {
        if (!src || zoom <= 1 || event.button !== 0 || !event.isPrimary) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
        setDragging(true);
      }}
      onPointerMove={(event) => {
        const previous = pointer.current;
        if (!previous || previous.id !== event.pointerId) return;
        pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
        pan(event.clientX - previous.x, event.clientY - previous.y);
      }}
      onLostPointerCapture={() => { pointer.current = undefined; setDragging(false); }}
      onKeyDown={(event) => {
        if (!src || event.metaKey || event.ctrlKey || event.altKey) return;
        switch (event.key) {
          case '+': case '=': zoomBy(zoomStep); break;
          case '-': zoomBy(1 / zoomStep); break;
          case '0': setView(fitView); break;
          case 'ArrowLeft': pan(40, 0); break;
          case 'ArrowRight': pan(-40, 0); break;
          case 'ArrowUp': pan(0, 40); break;
          case 'ArrowDown': pan(0, -40); break;
          default: return;
        }
        event.preventDefault();
      }}>
      {src ? <img src={src} alt={alt} draggable={false}
        className="pointer-events-none absolute top-1/2 left-1/2 max-w-none"
        style={{ width: image.width, height: image.height, transform: `translate(-50%, -50%) translate(${x}px, ${y}px) scale(${scale})` }} />
        : <p role="status" className="p-2 text-sm text-muted-foreground">Loading image…</p>}
    </div>
  </section>;
}
