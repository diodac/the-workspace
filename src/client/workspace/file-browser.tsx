import { ChevronUp, File, Folder, RefreshCw } from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import type { FileDirectory, TextFile } from '../../shared/desktop-api';
import { displayError } from './display-error';
import { MarkdownPreview } from '../ui/markdown-preview';
import { ReviewSurface } from '../ui/review';

const CodePreview = lazy(() => import('./code-preview'));
type Load<T> = { value: T } | { error: string };

export function FileBrowser({ root, taskId }: { root: string; taskId: string | null }) {
  const [path, setPath] = useState<string | null>(null);
  const [directory, setDirectory] = useState<Load<FileDirectory>>();
  const [selected, setSelected] = useState<string>();
  const [file, setFile] = useState<Load<TextFile>>();
  const [source, setSource] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let current = true;
    void window.workspace.listFiles(root, taskId, path).then(
      (value) => { if (current) setDirectory({ value }); },
      (error: unknown) => { if (current) setDirectory({ error: displayError(error) }); },
    );
    return () => { current = false; };
  }, [root, taskId, path, revision]);

  useEffect(() => {
    if (selected === undefined) return;
    const path = selected;
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let previous: string | null | undefined;
    async function refresh() {
      try {
        const version = await window.workspace.getFileVersion(root, path).catch((error: unknown) => {
          // A removed file can be recreated without closing its preview.
          previous = undefined;
          throw error;
        });
        if (!current || previous === version) return;
        previous = version;
        const value = await window.workspace.readFile(root, path);
        if (current) setFile({ value });
      } catch (error) {
        const message = displayError(error);
        if (current) setFile((last) => last && 'error' in last && last.error === message ? last : { error: message });
      } finally {
        if (current && previous !== null) timer = setTimeout(() => void refresh(), 1000);
      }
    }
    void refresh();
    return () => { current = false; clearTimeout(timer); };
  }, [root, selected, revision]);

  function navigate(next: string | null) {
    if (next === path) { setRevision((value) => value + 1); return; }
    setDirectory(undefined);
    setSelected(undefined);
    setFile(undefined);
    setPath(next);
  }

  const listing = directory && 'value' in directory ? directory.value : undefined;
  const breadcrumb = listing?.path ?? path;
  const opened = file && 'value' in file ? file.value : undefined;
  const markdown = opened && /\.(md|markdown|mdown)$/i.test(opened.path);

  return <div className="flex h-full min-h-0 flex-col" aria-label={taskId === null ? 'Workspace files' : 'Task files'}>
    <div className="flex min-w-0 items-center gap-1 border-b border-border p-1.5">
      {taskId !== null && <button type="button" className="action" onClick={() => navigate(null)}>Task</button>}
      <button type="button" className="action" onClick={() => navigate('')}>Workspace</button>
      <button type="button" className="action" aria-label="Parent folder" disabled={!breadcrumb} onClick={() => navigate(breadcrumb!.split('/').slice(0, -1).join('/'))}><ChevronUp className="size-3" /></button>
      <span className="min-w-0 flex-1 truncate px-1 font-mono text-xs" title={breadcrumb ?? undefined}>{breadcrumb || '/'}</span>
      <button type="button" className="action" aria-label="Refresh files" onClick={() => setRevision((value) => value + 1)}><RefreshCw className="size-3" /></button>
    </div>
    <div className="flex min-h-0 flex-1">
      <div aria-label="Directory entries" className="w-[34%] min-w-16 max-w-64 overflow-auto border-r border-border p-1">
        {!directory && <p className="p-2 text-xs">Loading files…</p>}
        {directory && 'error' in directory && <p role="alert" className="p-2 text-xs">{directory.error}</p>}
        {listing?.entries.length === 0 && <p className="p-2 text-xs text-muted-foreground">Empty folder</p>}
        {listing?.entries.map((entry) => {
          const Icon = entry.kind === 'directory' ? Folder : File;
          return <button key={entry.path} type="button" title={entry.name} aria-current={entry.path === selected || undefined}
            className="flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-xs hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 aria-[current=true]:bg-muted"
            onClick={() => {
              if (entry.kind === 'directory') navigate(entry.path);
              else if (entry.path !== selected) { setFile(undefined); setSource(false); setSelected(entry.path); }
            }}><Icon aria-hidden="true" className="size-3 shrink-0" /><span className="truncate">{entry.name}</span></button>;
        })}
        {listing?.truncated && <p className="p-2 text-xs text-muted-foreground">Showing the first 3,000 entries.</p>}
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        {selected && <div className="flex min-w-0 items-center gap-2 border-b border-border p-1.5 text-xs">
          <span className="min-w-0 flex-1 truncate px-1" title={selected}>{selected.split('/').at(-1)}</span>
          {markdown && <button type="button" className="action" onClick={() => setSource(!source)}>{source ? 'Preview' : 'Source'}</button>}
        </div>}
        {!opened ? <p role={file && 'error' in file ? 'alert' : undefined} className="p-4 text-sm text-muted-foreground">{file && 'error' in file ? file.error : selected ? 'Loading preview…' : 'Select a file to preview.'}</p>
          : <ReviewSurface key={opened.path} source={{ label: opened.path, text: opened.text }}>
            {(onReviewTarget, markedTargets) => markdown && !source
              ? <div className="min-h-0 flex-1 overflow-auto"><MarkdownPreview text={opened.text} label="Markdown preview" onReviewTarget={onReviewTarget} markedTargets={markedTargets} /></div>
              : <Suspense fallback={<p className="p-4 text-sm">Loading code preview…</p>}><CodePreview {...opened} onReviewTarget={onReviewTarget} markedTargets={markedTargets} /></Suspense>}
          </ReviewSurface>}
      </div>
    </div>
  </div>;
}
