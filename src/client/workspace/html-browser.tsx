import { RotateCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { isHtmlPreviewPath } from '../../shared/html-preview';
import type { ModuleState } from '../layout/zone-tree';
import { Button } from '../ui/shadcn/button';
import { useNativeSurface } from '../ui/use-native-surface';
import { displayError } from './display-error';

export const htmlBrowserModule = 'html-browser' as const;
export type HtmlBrowserModule = typeof htmlBrowserModule;

function previewFile(state?: ModuleState) {
  return isHtmlPreviewPath(state?.path) ? state.path : undefined;
}

export const htmlBrowserTitle = (state?: ModuleState) => previewFile(state)?.split('/').at(-1) ?? 'Local Browser';

export function openHtmlBrowser(showPreview: (source: string, value: HtmlBrowserModule, options: {
  state: ModuleState; matchState(state?: ModuleState): boolean;
}) => void, source: string, path: string) {
  if (isHtmlPreviewPath(path)) showPreview(source, htmlBrowserModule, { state: { path }, matchState: state => previewFile(state) === path });
}

function Surface({ root, path, visible }: { root: string; path: string; visible: boolean }) {
  const [id] = useState(() => crypto.randomUUID());
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let mounted = true;
    queueMicrotask(() => {
      if (!mounted) return;
      void window.workspace.htmlPreviewCommand(root, id, { action: 'mount', path }).then(() => {
        if (mounted) setReady(true);
      }, (reason: unknown) => { if (mounted) setError(displayError(reason)); });
    });
    return () => {
      mounted = false;
      void window.workspace.htmlPreviewCommand(root, id, { action: 'unmount' }).catch(() => {});
    };
  }, [root, id, path]);
  const host = useNativeSurface(visible && ready, bounds => window.workspace.htmlPreviewCommand(root, id, { action: 'place', bounds }));
  return <>
    {!ready && <p role={error ? 'alert' : 'status'} className="p-3 text-sm">{error || 'Loading local HTML…'}</p>}
    <div ref={host} className="min-h-0 min-w-0 flex-1" />
  </>;
}

export function HtmlBrowser({ root, state, visible }: { root: string; state?: ModuleState; visible: boolean }) {
  const [revision, setRevision] = useState(0);
  const path = previewFile(state);
  return <section aria-label="Local HTML in Browser" className="flex min-h-0 min-w-0 flex-1 flex-col">
    <div className="flex items-center gap-2 border-b border-border p-1.5 text-xs">
      <Button type="button" variant="compact-outline" size="icon-xs" aria-label="Reload local HTML" title="Reload local HTML"
        onClick={() => setRevision(value => value + 1)}><RotateCw aria-hidden className="size-3.5" /></Button>
      <span className="min-w-0 flex-1 truncate" title={path}>{path}</span>
      <span className="shrink-0 text-muted-foreground" title="Local HTML preview. Scripts and network access are disabled.">Offline</span>
    </div>
    {path && <Surface key={JSON.stringify([root, path, revision])} root={root} path={path} visible={visible} />}
  </section>;
}
