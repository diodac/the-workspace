import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';

export type SelectionAnchor = () => Pick<DOMRectReadOnly, 'left' | 'top' | 'bottom'> | undefined;

export function SelectionMenu({ anchor, viewport, onDismiss, children }: {
  anchor: SelectionAnchor;
  viewport: RefObject<HTMLDivElement | null>;
  onDismiss(): void;
  children: ReactNode;
}) {
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const overlay = menu.current;
    const area = viewport.current;
    if (!overlay || !area) return;
    function place() {
      if (!overlay || !area) return;
      const rect = area.getBoundingClientRect();
      const target = anchor();
      const visible = !!target && target.bottom > rect.top && target.top < rect.bottom;
      overlay.style.visibility = visible ? 'visible' : 'hidden';
      if (!target || !visible) return;
      const x = Math.max(4, Math.min(target.left - rect.left, rect.width - overlay.offsetWidth - 4));
      const above = target.top - rect.top - overlay.offsetHeight - 6;
      const y = above >= 4 ? above : Math.max(4, Math.min(target.bottom - rect.top + 6, rect.height - overlay.offsetHeight - 4));
      overlay.style.left = `${x}px`;
      overlay.style.top = `${y}px`;
    }
    place();
    const resize = new ResizeObserver(place);
    resize.observe(area);
    resize.observe(overlay);
    function openPopup() {
      const id = overlay?.querySelector('[aria-expanded="true"][aria-controls]')?.getAttribute('aria-controls');
      return id ? document.getElementById(id) : null;
    }
    function pointerDown(event: PointerEvent) {
      // A portalled recipient picker belongs to the selection even outside its DOM subtree.
      if (event.target instanceof Node && !overlay?.contains(event.target) && !openPopup()?.contains(event.target)) onDismiss();
    }
    function keyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.defaultPrevented && !openPopup()) onDismiss();
    }
    document.addEventListener('pointerdown', pointerDown);
    document.addEventListener('keydown', keyDown);
    area.addEventListener('scroll', place, true);
    return () => {
      resize.disconnect();
      document.removeEventListener('pointerdown', pointerDown);
      document.removeEventListener('keydown', keyDown);
      area.removeEventListener('scroll', place, true);
    };
  }, [anchor, viewport, onDismiss]);
  return <div role="group" aria-label="Selection actions" ref={menu}
    className="absolute z-20 flex max-w-[calc(100%-8px)] flex-wrap gap-1 rounded-md border border-border bg-card p-1 text-xs text-card-foreground shadow-lg"
    onMouseDown={(event) => event.preventDefault()}>{children}</div>;
}
