import { useEffectEvent, useLayoutEffect, useRef } from 'react';

type Bounds = Pick<DOMRectReadOnly, 'x' | 'y' | 'width' | 'height'>;

// Native child views sit above the DOM. Hide them while a DOM overlay or drag needs that space.
export function useNativeSurface(visible: boolean, onBounds: (bounds: Bounds | null) => void) {
  const host = useRef<HTMLDivElement>(null);
  const place = useEffectEvent(onBounds);
  useLayoutEffect(() => {
    if (!visible) return;
    const element = host.current!;
    let pending: number;
    let last: Bounds | null = null;
    let dragging = false;
    function update() {
      let next: Bounds | null = null;
      if (!document.hidden && !dragging && !document.querySelector('dialog[open], [data-slot="dialog-overlay"], [data-radix-popper-content-wrapper]')) {
        const rect = element.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0 && rect.x >= 0 && rect.y >= 0) {
          next = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
        }
      }
      if (last?.x !== next?.x || last?.y !== next?.y || last?.width !== next?.width || last?.height !== next?.height) {
        last = next;
        place(next);
      }
    }
    // A zone can move within the window without resizing this element.
    function frame() { update(); pending = requestAnimationFrame(frame); }
    const startDrag = () => { dragging = true; update(); };
    const endDrag = () => { dragging = false; };
    document.addEventListener('dragstart', startDrag, true);
    document.addEventListener('dragend', endDrag, true);
    document.addEventListener('drop', endDrag, true);
    document.addEventListener('visibilitychange', update);
    frame();
    return () => {
      cancelAnimationFrame(pending);
      document.removeEventListener('dragstart', startDrag, true);
      document.removeEventListener('dragend', endDrag, true);
      document.removeEventListener('drop', endDrag, true);
      document.removeEventListener('visibilitychange', update);
      place(null);
    };
  }, [visible]);
  return host;
}
