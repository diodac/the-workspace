import { ChevronUp, File, Folder, PanelLeftClose, PanelLeftOpen, RefreshCw } from 'lucide-react';
import { lazy, Suspense, useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import type { FileDirectory, TextFile } from '../../shared/desktop-api';
import { displayError } from './display-error';
import { MarkdownPreview } from '../ui/markdown-preview';
import { ReviewSurface } from '../ui/review';
import { Button } from '../ui/shadcn/button';
import { useFileFind, type FileFindRequest } from './file-find';
import { useMarkdownFileFind } from './markdown-file-find';

function MarkdownFilePreview({ find, ...props }: ComponentProps<typeof MarkdownPreview> & { find?: FileFindRequest }) {
  const viewport = useRef<HTMLDivElement>(null);
  useMarkdownFileFind(viewport, find);
  return <div ref={viewport} className="min-h-0 flex-1 overflow-auto"><MarkdownPreview {...props} focusable /></div>;
}

const CodePreview = lazy(() => import('./code-preview'));
type Load<T> = { value: T } | { error: string };
const toolbarButton = 'h-[26px] rounded-md px-2.5 text-muted-foreground hover:text-accent-foreground';
const toolbarIcon = 'h-[22px] w-[34px] rounded-md text-muted-foreground hover:text-accent-foreground';

export function FileBrowser({ root, taskId, selected, onSelect, toolbarEnd }: {
  root: string; taskId: string | null; selected?: string; onSelect(path?: string): void; toolbarEnd: ReactNode;
}) {
  const [folder, setFolder] = useState<string | null>(null);
  const path = selected ? selected.split('/').slice(0, -1).join('/') : folder;
  const [directory, setDirectory] = useState<{ path: string | null; load: Load<FileDirectory> }>();
  const [file, setFile] = useState<{ path: string; load: Load<TextFile> }>();
  const [sourcePath, setSourcePath] = useState<string>();
  const source = selected !== undefined && selected === sourcePath;
  const [revision, setRevision] = useState(0);
  const [showFileList, setShowFileList] = useState(true);
  const fileListId = useId();

  useEffect(() => {
    let current = true;
    void window.workspace.listFiles(root, taskId, path).then(
      (value) => { if (current) setDirectory({ path, load: { value } }); },
      (error: unknown) => { if (current) setDirectory({ path, load: { error: displayError(error) } }); },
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
        if (current) setFile({ path, load: { value } });
      } catch (error) {
        const message = displayError(error);
        if (current) setFile((last) => last?.path === path && 'error' in last.load && last.load.error === message ? last : { path, load: { error: message } });
      } finally {
        if (current && previous !== null) timer = setTimeout(() => void refresh(), 1000);
      }
    }
    void refresh();
    return () => { current = false; clearTimeout(timer); };
  }, [root, selected, revision]);

  function navigate(next: string | null) {
    if (next === path) { setRevision((value) => value + 1); return; }
    setFolder(next);
    setSourcePath(undefined);
    onSelect(undefined);
  }

  const directoryLoad = directory?.path === path ? directory.load : undefined;
  const listing = directoryLoad && 'value' in directoryLoad ? directoryLoad.value : undefined;
  const breadcrumb = listing?.path ?? path;
  const fileLoad = file && file.path === selected ? file.load : undefined;
  const opened = fileLoad && 'value' in fileLoad ? fileLoad.value : undefined;
  const markdown = opened && /\.(md|markdown|mdown)$/i.test(opened.path);
  const find = useFileFind(opened ? JSON.stringify([root, opened.path, source]) : undefined);
  const FileListIcon = showFileList ? PanelLeftClose : PanelLeftOpen;
  const fileListAction = showFileList ? 'Hide file list' : 'Show file list';

  return <div className="flex h-full min-h-0 flex-col" aria-label={taskId === null ? 'Workspace files' : 'Task files'} onKeyDownCapture={find.onKeyDown}>
    <div className="flex min-w-0 items-center gap-1 border-b border-border p-1.5">
      <Button type="button" variant="compact-outline" size="icon-xs" className="w-9 rounded-md text-muted-foreground aria-expanded:bg-transparent hover:text-accent-foreground hover:aria-expanded:bg-accent" aria-label={fileListAction} title={fileListAction}
        aria-controls={fileListId} aria-expanded={showFileList} onClick={() => setShowFileList((visible) => !visible)}>
        <FileListIcon aria-hidden="true" className="size-3.5" />
      </Button>
      {taskId !== null && <Button type="button" variant="compact-outline" size="status" className={toolbarButton} onClick={() => navigate(null)}>Task</Button>}
      <Button type="button" variant="compact-outline" size="status" className={toolbarButton} onClick={() => navigate('')}>Workspace</Button>
      <Button type="button" variant="compact-outline" size="icon-xs" className={toolbarIcon} aria-label="Parent folder" disabled={!breadcrumb} onClick={() => navigate(breadcrumb!.split('/').slice(0, -1).join('/'))}><ChevronUp aria-hidden="true" className="size-3" /></Button>
      <span className="min-w-0 flex-1 truncate px-1 font-mono text-xs" title={breadcrumb ?? undefined}>{breadcrumb || '/'}</span>
      <Button type="button" variant="compact-outline" size="icon-xs" className={toolbarIcon} aria-label="Refresh files" onClick={() => setRevision((value) => value + 1)}><RefreshCw aria-hidden="true" className="size-3" /></Button>
    </div>
    <div className="flex min-h-0 flex-1">
      <div id={fileListId} hidden={!showFileList} role="group" aria-label="Directory entries"
        className="w-[34%] min-w-16 max-w-64 overflow-auto border-r border-border p-1">
        {!directoryLoad && <p className="p-2 text-xs">Loading files…</p>}
        {directoryLoad && 'error' in directoryLoad && <p role="alert" className="p-2 text-xs">{directoryLoad.error}</p>}
        {listing?.entries.length === 0 && <p className="p-2 text-xs text-muted-foreground">Empty folder</p>}
        {listing?.entries.map((entry) => {
          const Icon = entry.kind === 'directory' ? Folder : File;
          return <button key={entry.path} type="button" title={entry.name} aria-current={entry.path === selected || undefined}
            className="flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-xs hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 aria-[current=true]:bg-muted"
            onClick={() => {
              if (entry.kind === 'directory') navigate(entry.path);
              else { if (entry.path !== selected) setSourcePath(undefined); onSelect(entry.path); }
            }}><Icon aria-hidden="true" className="size-3 shrink-0" /><span className="truncate">{entry.name}</span></button>;
        })}
        {listing?.truncated && <p className="p-2 text-xs text-muted-foreground">Showing the first 3,000 entries.</p>}
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex min-w-0 items-center gap-2 border-b border-border p-1.5 text-xs">
          {selected && <span className="min-w-0 flex-1 truncate px-1" title={selected}>{selected.split('/').at(-1)}</span>}
          {markdown && <Button type="button" variant="compact-outline" size="status" className={toolbarButton} onClick={() => setSourcePath(source ? undefined : selected)}>{source ? 'Preview' : 'Source'}</Button>}
          {find.trigger}
          {toolbarEnd}
        </div>
        {find.bar}
        {!opened ? <p role={fileLoad && 'error' in fileLoad ? 'alert' : undefined} className="p-4 text-sm text-muted-foreground">{fileLoad && 'error' in fileLoad ? fileLoad.error : selected ? 'Loading preview…' : 'Select a file to preview.'}</p>
          : <ReviewSurface key={opened.path} source={{ label: opened.path, text: opened.text }}>
            {(onReviewTarget, markedTargets, activeBlock) => markdown && !source
              ? <MarkdownFilePreview text={opened.text} label="Markdown preview" find={find.request} onReviewTarget={onReviewTarget} markedTargets={markedTargets} activeBlock={activeBlock?.target} />
              : <Suspense fallback={<p className="p-4 text-sm">Loading code preview…</p>}><CodePreview {...opened} find={find.request} onReviewTarget={onReviewTarget} markedTargets={markedTargets} /></Suspense>}
          </ReviewSurface>}
      </div>
    </div>
  </div>;
}
