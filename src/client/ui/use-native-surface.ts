import { useEffectEvent, useLayoutEffect, useRef } from 'react';

type Bounds = Pick<DOMRectReadOnly, 'x' | 'y' | 'width' | 'height'>;
type Place = (bounds: Bounds | null, coveringPopover?: Element) => Promise<boolean | void> | void;
export const nativeSurfaceRetryMs = [150, 300, 600] as const;

function isCovered(document: Document, rect: DOMRect) {
  return Array.from(document.querySelectorAll('[data-native-surface-overlay]')).some(overlay => {
    const bounds = overlay.getBoundingClientRect();
    return bounds.width > 0 && bounds.height > 0 && bounds.left < rect.right && bounds.right > rect.left
      && bounds.top < rect.bottom && bounds.bottom > rect.top;
  });
}

// Track the accepted HTML drag independently of placement revisions and tab visibility.
export function trackNativeSurfaceDrag(document: Document, changed: () => void) {
  let drag: Event | undefined;
  const end = () => {
    drag?.target?.removeEventListener('dragend', end);
    drag = undefined;
  };
  const start = (event: Event) => {
    end();
    drag = event;
    // The source may have been detached by the time Chromium emits dragend
    // (also emitted on cancellation), so listen on the source as well.
    event.target?.addEventListener('dragend', end, { once: true });
    changed();
    queueMicrotask(() => { if (drag === event && event.defaultPrevented) end(); });
  };
  document.addEventListener('dragstart', start, true);
  document.addEventListener('dragend', end, true);
  document.addEventListener('drop', end, true);
  return {
    active: () => Boolean(drag),
    dispose() {
      end();
      document.removeEventListener('dragstart', start, true);
      document.removeEventListener('dragend', end, true);
      document.removeEventListener('drop', end, true);
    },
  };
}

type PlacementOptions = { retryKey(): number; failed(failed: boolean): void };

export function watchNativeSurface(element: HTMLElement, dragging: () => boolean, place: Place, confirmed?: PlacementOptions) {
  const { ownerDocument: document } = element;
  const window = document.defaultView!;
  let pending: number;
  let active = true;
  type Sample = { bounds: Bounds | null; coveringPopover?: Element; viewport: string; retryKey: number; count: number; nextAt: number; done: boolean };
  let last: Sample | undefined;

  function deliver(bounds: Bounds | null, coveringPopover?: Element): Promise<boolean | void> {
    try { return Promise.resolve(place(bounds, coveringPopover)).catch(() => undefined); }
    catch { return Promise.resolve(); }
  }
  function update() {
    if (!active) return;
    let next: Bounds | null = null;
    let coveringPopover: Element | undefined;
    // Overlay/position checks are renderer samples, not synchronous native
    // ordering guarantees. The host separately fences every Browser revision.
    if (!document.hidden && !dragging()) {
      const overlays = document.querySelectorAll('dialog[open], [data-slot="dialog-overlay"], [data-radix-popper-content-wrapper]');
      const popover = overlays.length === 1 && overlays[0].hasAttribute('data-radix-popper-content-wrapper') ? overlays[0] : undefined;
      if (!overlays.length || popover) {
        const rect = element.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0 && rect.x >= 0 && rect.y >= 0 && !isCovered(document, rect)) {
          if (popover) coveringPopover = popover;
          else next = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
        }
      }
    }
    const previous = last?.bounds;
    const viewport = confirmed ? `${window.innerWidth}:${window.innerHeight}:${window.devicePixelRatio}` : '';
    const retryKey = confirmed?.retryKey() ?? 0;
    if ((!last && confirmed) || (last?.viewport ?? '') !== viewport || (last?.retryKey ?? 0) !== retryKey
      || previous?.x !== next?.x || previous?.y !== next?.y || previous?.width !== next?.width || previous?.height !== next?.height
      || last?.coveringPopover !== coveringPopover) {
      last = { bounds: next, coveringPopover, viewport, retryKey, count: 0, nextAt: 0, done: false };
    }
    const sample = last;
    if (!sample || sample.done) return;
    if (!confirmed || !next) {
      sample.done = true;
      void deliver(next, coveringPopover);
      return;
    }
    const now = window.performance.now();
    if (now < sample.nextAt) return;
    const wait = nativeSurfaceRetryMs[sample.count++];
    if (wait === undefined) {
      sample.done = true;
      confirmed.failed(true);
      return;
    }
    sample.nextAt = now + wait;
    // This attempt uses today's measurement, never a saved rect. A response
    // from another sample or a stopped watcher cannot settle this one.
    void deliver(next).then(applied => {
      if (applied !== true || !active || last !== sample) return;
      sample.done = true;
      confirmed.failed(false);
    });
  }
  // A zone can move within the window without resizing this element.
  function frame() { update(); pending = window.requestAnimationFrame(frame); }
  document.addEventListener('visibilitychange', update);
  const observer = confirmed ? new window.ResizeObserver(update) : undefined;
  observer?.observe(element);
  if (confirmed) pending = window.requestAnimationFrame(frame);
  else frame();
  return {
    update,
    dispose() {
      active = false;
      window.cancelAnimationFrame(pending);
      document.removeEventListener('visibilitychange', update);
      observer?.disconnect();
      void deliver(null);
    },
  };
}

// Native child views sit above the DOM. Hide them while a DOM overlay or drag needs that space.
export function useNativeSurface(visible: boolean, onBounds: Place, revision?: string,
  retryKey?: () => number, onFailed?: (failed: boolean) => void) {
  const host = useRef<HTMLDivElement>(null);
  const place = useEffectEvent(onBounds);
  const readRetryKey = useEffectEvent(() => retryKey?.() ?? 0);
  const failed = useEffectEvent((value: boolean) => onFailed?.(value));
  const drag = useRef<ReturnType<typeof trackNativeSurfaceDrag>>(undefined);
  const watcher = useRef<ReturnType<typeof watchNativeSurface>>(undefined);
  useLayoutEffect(() => {
    const tracker = trackNativeSurfaceDrag(host.current!.ownerDocument, () => watcher.current?.update());
    drag.current = tracker;
    return tracker.dispose;
  }, []);
  useLayoutEffect(() => {
    if (!visible) return;
    const surface = watchNativeSurface(host.current!, () => drag.current?.active() ?? false, place,
      revision ? { retryKey: readRetryKey, failed } : undefined);
    watcher.current = surface;
    return () => { watcher.current = undefined; surface.dispose(); };
  }, [visible, revision]);
  return host;
}
