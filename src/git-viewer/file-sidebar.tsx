import React, { useEffect, useRef, useState, type ReactNode } from 'react';

const key = 'git-review.file-sidebar-width';
function savedWidth() {
  try {
    const value = Number(localStorage.getItem(key));
    return Number.isSafeInteger(value) && value > 0 ? value : undefined;
  } catch { return undefined; }
}

export function FileSidebar({ children }: { children: ReactNode }) {
  const [preferred, setPreferred] = useState(savedWidth);
  const [viewport, setViewport] = useState(window.innerWidth);
  const drag = useRef<{ pointer: number; x: number; width: number } | null>(null);
  useEffect(() => {
    const resize = () => setViewport(window.innerWidth);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  const max = Math.floor(viewport * 0.6), min = Math.min(96, max);
  const clamp = (n: number) => Math.max(min, Math.min(max, Math.round(n)));
  const width = clamp(preferred ?? Math.min(280, viewport * 0.32));
  function remember(value?: number) {
    setPreferred(value);
    try { if (value === undefined) localStorage.removeItem(key); else localStorage.setItem(key, String(value)); } catch { /* Resizing still works without storage. */ }
  }
  return <><nav id="changed-files" aria-label="Changed files" style={{ width }}>{children}</nav>
    <div className="file-divider" role="separator" tabIndex={0} aria-label="File sidebar width" aria-controls="changed-files" aria-orientation="vertical"
      aria-valuemin={min} aria-valuemax={max} aria-valuenow={width} aria-valuetext={`${width} pixels`} title="Drag to resize files · Double-click to reset"
      onPointerDown={e => {
        if (e.button !== 0 || drag.current) return;
        drag.current = { pointer: e.pointerId, x: e.clientX, width };
        e.currentTarget.setPointerCapture(e.pointerId); e.preventDefault();
      }} onPointerMove={e => {
        const d = drag.current;
        if (d?.pointer === e.pointerId) setPreferred(clamp(d.width + e.clientX - d.x));
      }} onPointerUp={e => {
        const d = drag.current;
        if (d?.pointer !== e.pointerId) return;
        if (e.clientX !== d.x) remember(clamp(d.width + e.clientX - d.x));
        drag.current = null;
      }} onLostPointerCapture={() => { drag.current = null; }} onDoubleClick={() => remember(undefined)}
      onKeyDown={e => {
        const delta = e.key === 'ArrowLeft' ? -16 : e.key === 'ArrowRight' ? 16 : 0;
        if (delta) { e.preventDefault(); remember(clamp(width + delta)); }
      }} /></>;
}
