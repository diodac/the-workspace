import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from '@/ui/shadcn/popover';
import { History } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { formatLocalDateTime } from '../../shared/local-date-time';
import type { ImageSource } from '../image-source';
import { activateModule, addModule, findZone } from '../layout/zone-tree';
import { requestPiResponse } from './pi-response-preview';
import { loadPreviewHistory, previewKey, rememberPreview, savePreview, type FilePreviews, type PreviewEntry, type PreviewHistory, type PreviewLayout } from './preview-history';

function usePreviewHistory<Layout extends { filePreviews: FilePreviews }>(key: string, setLayout: (update: (current: Layout) => Layout) => void) {
  const [history, setHistory] = useState<PreviewHistory>({ recent: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const generation = useRef(0);
  const lifetime = useRef<AbortSignal | undefined>(undefined);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    lifetime.current = signal;
    const pending = generation.current;
    void loadPreviewHistory(key).then((saved) => {
      if (!signal.aborted && generation.current === pending) setHistory(saved);
    }, () => { if (!signal.aborted) setError('Could not load recent previews.'); }).finally(() => { if (!signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [key]);

  function remember(entry: PreviewEntry) {
    const pending = ++generation.current;
    const signal = lifetime.current;
    setHistory((current) => rememberPreview(current, entry));
    void savePreview(key, entry).then((saved) => {
      if (signal?.aborted || generation.current !== pending) return;
      setHistory((current) => ({ ...saved, image: current.image?.id === saved.image?.id ? current.image : saved.image }));
      setError('');
    }, () => { if (!signal?.aborted) setError('Could not save recent previews.'); });
  }

  function selectFile(moduleId: string, path?: string) {
    setLayout((current) => {
      if (current.filePreviews[moduleId] === path) return current;
      const filePreviews = { ...current.filePreviews };
      if (path) filePreviews[moduleId] = path;
      else delete filePreviews[moduleId];
      return { ...current, filePreviews };
    });
    if (path) remember({ kind: 'files', path });
  }

  return { history, loading, error, setError, remember, selectFile, lifetime };
}

export function useFilePreviews<Layout extends { filePreviews: FilePreviews }>(key: string, setLayout: (update: (current: Layout) => Layout) => void) {
  const { history, loading, error, selectFile } = usePreviewHistory(key, setLayout);
  const files = history.recent.filter((entry) => entry.kind === 'files');
  return { error, selectFile, menu: (moduleId: string) => <RecentPreviews entries={files} loading={loading} kind="files"
    onOpen={(entry) => { if (entry.kind === 'files') selectFile(moduleId, entry.path); }} /> };
}

export function useWorkspacePreviews<Module extends string, Layout extends PreviewLayout<Module>>(
  key: string, setLayout: (update: (current: Layout) => Layout) => void, showPreview: (sourceId: string, value: 'pi-response' | 'image-preview') => void,
) {
  const { history, loading, error, setError, remember, selectFile, lifetime } = usePreviewHistory(key, setLayout);
  const imageRequest = useRef(0);

  function openResponse(sourceId: string, { href, markdown }: { href: string; markdown: string }, subagentId?: string) {
    remember({ kind: 'pi-response', href, markdown, subagentId });
    showPreview(sourceId, 'pi-response');
  }

  function openImage(sourceId: string, source: ImageSource) {
    const request = ++imageRequest.current;
    const signal = lifetime.current;
    const id = crypto.randomUUID();
    const openedAt = Date.now();
    void source.blob.then((blob) => {
      if (signal?.aborted || request !== imageRequest.current) return;
      if (!blob) throw new Error('Image unavailable');
      remember({ kind: 'image-preview', id, openedAt, blob, width: source.width, height: source.height });
      showPreview(sourceId, 'image-preview');
    }).catch(() => { if (!signal?.aborted && request === imageRequest.current) setError('Could not open this image.'); });
  }

  function reopen(sourceId: string, entry: PreviewEntry) {
    if (entry.kind === 'image-preview') imageRequest.current++;
    const id = crypto.randomUUID();
    setLayout((current) => {
      const source = findZone(current.tree, ({ modules }) => modules.some((module) => module.id === sourceId));
      if (!source) return current;
      const matches = ({ value }: { value: string }) => value === entry.kind;
      const zone = (source.modules.some(matches) ? source : findZone(current.tree, ({ modules }) => modules.some(matches))) ?? source;
      const target = zone.modules.find((module) => module.id === sourceId && matches(module)) ?? zone.modules.find(matches);
      const tree = target ? activateModule(current.tree, zone.id, target.id) : addModule(current.tree, zone.id, { id, value: entry.kind });
      return { ...current, tree, maximizedZone: current.maximizedZone === zone.id ? zone.id : undefined,
        filePreviews: entry.kind === 'files' ? { ...current.filePreviews, [target?.id ?? id]: entry.path } : current.filePreviews };
    });
    remember(entry);
  }

  async function followPiLink(sourceId: string, { attachment, href, signal }: { attachment: string; href: string; signal: AbortSignal }, subagentId?: string) {
    const response = await requestPiResponse(window.workspace, attachment, href);
    if (signal.aborted) return;
    if (response) return openResponse(sourceId, response, subagentId);
    const path = await window.workspace.resolvePiFileLink(attachment, href);
    if (path && !signal.aborted) reopen(sourceId, { kind: 'files', path });
  }

  return { ...history, loading, error, openImage, selectFile, followPiLink,
    menu: (moduleId: string, kind: PreviewEntry['kind']) => <RecentPreviews entries={history.recent} loading={loading} kind={kind} onOpen={(entry) => reopen(moduleId, entry)} /> };
}

export function UnavailablePreview({ loading, toolbarEnd }: { loading: boolean; toolbarEnd: ReactNode }) {
  return <div className="flex min-h-0 flex-1 flex-col">
    <div className="flex items-center border-b border-border px-2 py-1">{toolbarEnd}</div>
    <p role="status" className="p-4 text-sm text-muted-foreground">{loading ? 'Loading preview…' : 'This preview is no longer available.'}</p>
  </div>;
}

function entryLabel(entry: PreviewEntry) {
  if (entry.kind === 'files') return entry.path;
  if (entry.kind === 'pi-response') {
    return entry.markdown.trim().split('\n', 1)[0].replace(/^#+\s+/, '').slice(0, 160) || 'Pi response';
  }
  return `${entry.width} × ${entry.height} · ${formatLocalDateTime(entry.openedAt)}`;
}

function RecentPreviews({ entries, loading, kind, onOpen }: { entries: PreviewEntry[]; loading: boolean; kind: PreviewEntry['kind']; onOpen(entry: PreviewEntry): void }) {
  const switched = useRef(false);
  return <Popover onOpenChange={(open) => { if (open) switched.current = false; }}>
    <PopoverTrigger type="button" className="action ml-auto shrink-0" aria-label="Recent previews" title="Recent previews">
      <History aria-hidden className="size-3.5" />
    </PopoverTrigger>
    <PopoverContent unstyled aria-label="Recent previews" align="end" sideOffset={4} collisionPadding={8}
      className="zone-module-picker max-h-[var(--radix-popover-content-available-height)] w-[min(22rem,calc(100vw-1rem))] overflow-y-auto"
      onCloseAutoFocus={(event) => { if (switched.current) event.preventDefault(); }}>
      <p className="px-2 py-1 font-medium">Recent previews</p>
      {!entries.length && <p className="px-2 py-1 text-muted-foreground">{loading ? 'Loading…' : 'No recent previews.'}</p>}
      {entries.map((entry) => <PopoverClose key={previewKey(entry)} type="button" className="zone-module-option min-w-0" title={entryLabel(entry)} onClick={() => {
        switched.current = entry.kind !== kind;
        onOpen(entry);
      }}>
        <span className="block text-muted-foreground">{entry.kind === 'files' ? 'File' : entry.kind === 'pi-response' ? 'Pi response' : 'Image'}</span>
        <span className="block truncate">{entryLabel(entry)}</span>
      </PopoverClose>)}
    </PopoverContent>
  </Popover>;
}
