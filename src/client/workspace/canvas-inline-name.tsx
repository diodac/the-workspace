import { useLayoutEffect, useRef, useState } from 'react';
import { ViewportPortal } from '@xyflow/react';
import { card, type CanvasPosition } from '../../shared/canvas.mts';
import { Textarea } from '../ui/shadcn/textarea';
import { displayError } from './display-error';

// A draft is a viewport overlay, not a document node: cancel, blur on an empty
// name, and intermediate keystrokes must not enter autosave or undo history.
export function CanvasInlineName({ initial, position, size = card, source, save, close }: {
  initial: string; position: CanvasPosition; size?: typeof card; source?: CanvasPosition;
  save(name: string): Promise<void>; close(): void;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const finished = useRef(false);
  const [name, setName] = useState(initial);
  const [error, setError] = useState('');
  useLayoutEffect(() => { input.current?.focus({ preventScroll: true }); input.current?.select(); }, []);
  async function finish(cancel = false) {
    if (finished.current) return;
    finished.current = true;
    if (cancel || !name.trim() || name.trim() === initial) { close(); return; }
    try { await save(name.trim()); close(); }
    catch (failure) { finished.current = false; setError(displayError(failure)); input.current?.focus({ preventScroll: true }); }
  }
  return <ViewportPortal>
    {source && <svg className="pointer-events-none absolute overflow-visible" width="1" height="1" aria-hidden="true"><line x1={source.x} y1={source.y} x2={position.x + size.width / 2} y2={position.y + size.height / 2} stroke="var(--muted-foreground)" strokeDasharray="4 3" /></svg>}
    <div className="nodrag nopan nowheel pointer-events-auto absolute flex items-center rounded-md border border-primary bg-card px-2" style={{ left: position.x, top: position.y, ...size }}>
      <Textarea ref={input} rows={2} className="min-h-0 max-h-full resize-none" aria-label="Card name" aria-description="Shift+Enter for a new line. Enter to save." title="Shift+Enter: new line · Enter: save" placeholder="Card name" value={name} onChange={e => setName(e.target.value)} onBlur={() => void finish()} onKeyDown={e => {
        e.stopPropagation();
        if (e.nativeEvent.isComposing || (e.key === 'Enter' && e.shiftKey) || (e.key !== 'Enter' && e.key !== 'Escape')) return;
        e.preventDefault(); void finish(e.key === 'Escape');
      }} />
      {error && <p role="alert" className="absolute top-full left-0 z-10 rounded bg-background p-1 text-xs text-destructive">{error}</p>}
    </div>
  </ViewportPortal>;
}
