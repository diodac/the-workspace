import { useEffect, useState } from 'react';
import { useNativeSurface } from '../ui/use-native-surface';
import { displayError } from './display-error';

export type CanvasArtifact = { href: string; name: string };

export function useCanvasPreview(showPreview: (source: string, value: 'canvas-preview', options: { beside: true }) => void) {
  const [canvas, setCanvas] = useState<CanvasArtifact & { key: string }>();
  function openCanvas(source: string, artifact: CanvasArtifact) {
    setCanvas({ ...artifact, key: crypto.randomUUID() });
    showPreview(source, 'canvas-preview', { beside: true });
  }
  return { canvas, openCanvas };
}

export function CanvasPreview({ root, artifact, visible }: { root: string; artifact: CanvasArtifact; visible: boolean }) {
  const [id] = useState(() => crypto.randomUUID());
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    // StrictMode's rehearsal must not create a native view.
    queueMicrotask(() => {
      if (!active) return;
      void window.workspace.canvasCommand(root, id, { action: 'mount', href: artifact.href }).then(() => {
        if (active) setReady(true);
      }, (reason: unknown) => { if (active) setError(displayError(reason)); });
    });
    return () => {
      active = false;
      void window.workspace.canvasCommand(root, id, { action: 'unmount' }).catch(() => {});
    };
  }, [root, id, artifact.href]);
  const surface = useNativeSurface(visible && ready, bounds => window.workspace.canvasCommand(root, id, { action: 'place', bounds }));
  return <section aria-label="Canvas preview" className="flex min-h-0 min-w-0 flex-1 flex-col">
    <div title={artifact.name} className="truncate border-b border-border px-3 py-1 text-xs text-muted-foreground">{artifact.name}</div>
    {!ready && <p role={error ? 'alert' : 'status'} className="p-3 text-sm">{error || 'Loading Canvas…'}</p>}
    <div ref={surface} className="min-h-0 min-w-0 flex-1" />
  </section>;
}
