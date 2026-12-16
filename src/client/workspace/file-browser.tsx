import { ChevronRight, ChevronUp, ExternalLink, File, Folder, Paperclip, PanelLeftClose, PanelLeftOpen, RefreshCw } from 'lucide-react';
import { ContextMenu } from 'radix-ui';
import { lazy, Suspense, useContext, useEffect, useId, useRef, useState, type ComponentProps, type DragEvent, type ReactElement, type ReactNode } from 'react';
import type { FileDirectory, TextFile } from '../../shared/desktop-api';
import { isHtmlPreviewPath } from '../../shared/html-preview';
import type { FileDropResult } from '../../shared/workspace-file-drop';
import { displayError } from './display-error';
import { MarkdownPreview } from '../ui/markdown-preview';
import { ReviewSurface } from '../ui/review';
import { Button } from '../ui/shadcn/button';
import { useFileFind, type FileFindRequest } from './file-find';
import { useMarkdownFileFind } from './markdown-file-find';
import { ModuleReference } from '../layout/module-reference';
import type { FileDraftRecipient } from './file-draft-recipients';
import { CanvasFileNavigation } from './canvas-file-navigation';

function MarkdownFilePreview({ find, ...props }: ComponentProps<typeof MarkdownPreview> & { find?: FileFindRequest }) {
  const viewport = useRef<HTMLDivElement>(null);
  useMarkdownFileFind(viewport, find);
  return <div ref={viewport} className="min-h-0 flex-1 overflow-auto"><MarkdownPreview {...props} focusable /></div>;
}

const CodePreview = lazy(() => import('./code-preview'));
type Load<T> = { value: T } | { error: string };
const toolbarButton = 'h-[26px] rounded-md px-2.5 text-muted-foreground hover:text-accent-foreground';
const toolbarIcon = 'h-[22px] w-[34px] rounded-md text-muted-foreground hover:text-accent-foreground';
const skipReason = { exists: 'already exists', 'not-file': 'not a regular file', reserved: 'reserved name', failed: 'could not copy' };
const fileAction = 'zone-module-option flex items-center gap-2 outline-none data-highlighted:bg-accent data-[state=open]:bg-accent data-disabled:pointer-events-none data-disabled:opacity-50';
const fileMenu = 'zone-module-picker max-w-72';

function FileEntryMenu({ children, name, recipients, busy, onAttach, onOpen }: {
  children: ReactElement; name: string; recipients: readonly FileDraftRecipient[]; busy: boolean;
  onAttach(to: FileDraftRecipient): void;
  onOpen(): void;
}) {
  const label = <><Paperclip aria-hidden="true" className="size-3" />Attach to Pi draft</>;
  return <ContextMenu.Root modal={false}>
    <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
    <ContextMenu.Portal><ContextMenu.Content aria-label={`Actions for ${name}`} className={fileMenu} collisionPadding={8}>
      {recipients.length > 1 ? <ContextMenu.Sub>
        <ContextMenu.SubTrigger disabled={busy} className={fileAction}>{label}<ChevronRight aria-hidden="true" className="ml-auto size-3" /></ContextMenu.SubTrigger>
        <ContextMenu.Portal><ContextMenu.SubContent aria-label="Choose Pi conversation" className={fileMenu} sideOffset={4} collisionPadding={8}>
          {recipients.map(to => <ModuleReference key={to.moduleId} moduleId={to.moduleId}>{events => <ContextMenu.Item {...events}
            className={fileAction} onSelect={() => onAttach(to)}>{to.label}</ContextMenu.Item>}</ModuleReference>)}
        </ContextMenu.SubContent></ContextMenu.Portal>
      </ContextMenu.Sub> : <ContextMenu.Item className={fileAction} disabled={busy || !recipients.length}
        onSelect={() => { if (recipients[0]) onAttach(recipients[0]); }}>{label}</ContextMenu.Item>}
      {!recipients.length && <ContextMenu.Label className="max-w-56 px-2 py-1 text-muted-foreground">Open a Pi conversation in this tab first.</ContextMenu.Label>}
      <ContextMenu.Item className={fileAction} disabled={busy} onSelect={onOpen}>
        <ExternalLink aria-hidden="true" className="size-3" />Open in Default App
      </ContextMenu.Item>
    </ContextMenu.Content></ContextMenu.Portal>
  </ContextMenu.Root>;
}

function FileCopyStatus({ copy }: { copy: { directory: string; result?: FileDropResult; error?: string } }) {
  const { directory, result, error } = copy;
  if (error) return <p role="alert" className="break-words px-2 py-1 text-xs text-destructive">{error}</p>;
  return <div role="status" className="break-words border-b border-border px-2 py-1 text-xs" title={directory || '/'}>
    {!result ? 'Copying files…' : `${result.copied.length ? `Copied ${result.copied.length} ${result.copied.length === 1 ? 'file' : 'files'}.` : 'No files copied.'}${result.skipped.length ? ` Skipped ${result.skipped.length}.` : ''}`}
    {!!result?.skipped.length && <ul className="pt-1 text-muted-foreground">
      {result.skipped.slice(0, 5).map(({ name, reason }, index) => <li key={index}>{name || 'Item'} — {skipReason[reason]}</li>)}
      {result.skipped.length > 5 && <li>And {result.skipped.length - 5} more.</li>}
    </ul>}
  </div>;
}

export function FileBrowser({ root, taskId, selected, onSelect, onOpenHtml, toolbarEnd, fileRecipients = [] }: {
  root: string; taskId: string | null; selected?: string; onSelect(path?: string): void; toolbarEnd: ReactNode;
  onOpenHtml?(path: string): void; fileRecipients?: readonly FileDraftRecipient[];
}) {
  const [folder, setFolder] = useState<string | null>(null);
  const path = selected ? selected.split('/').slice(0, -1).join('/') : folder;
  const [directory, setDirectory] = useState<{ path: string | null; load: Load<FileDirectory> }>();
  const [file, setFile] = useState<{ path: string; load: Load<TextFile> }>();
  const [sourcePath, setSourcePath] = useState<string>();
  const source = selected !== undefined && selected === sourcePath;
  const [revision, setRevision] = useState(0);
  const [showFileList, setShowFileList] = useState(true);
  const [dropHighlighted, setDropHighlighted] = useState(false);
  const [copy, setCopy] = useState<{ directory: string; result?: FileDropResult; error?: string }>();
  const [status, setStatus] = useState<{ text: string; pending?: boolean; error?: boolean }>();
  const busy = useRef(false);
  async function runAction(message: string, action: () => Promise<string | void>) {
    if (busy.current) return;
    busy.current = true;
    setStatus({ text: message, pending: true });
    try {
      const text = await action();
      setStatus(text ? { text } : undefined);
    } catch (error) {
      setStatus({ text: displayError(error), error: true });
    } finally { busy.current = false; }
  }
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
    setDropHighlighted(false);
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
  const canvasFileAction = useContext(CanvasFileNavigation);
  const openCanvas = opened && canvasFileAction?.(opened.path);
  const find = useFileFind(opened ? JSON.stringify([root, opened.path, source]) : undefined);
  const copying = !!copy && !copy.result && !copy.error;
  const dropPath = listing && showFileList && !copying && typeof window.workspace.copyDroppedFiles === 'function'
    && !listing.path.split('/').some(part => part.toLowerCase() === '.the-workspace') ? listing.path : undefined;
  function overFileList(event: DragEvent<HTMLDivElement>) {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = dropPath === undefined ? 'none' : 'copy';
    if (dropPath !== undefined) setDropHighlighted(true);
  }
  function copyFileDrop(event: DragEvent<HTMLDivElement>) {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    setDropHighlighted(false);
    if (!event.isTrusted || dropPath === undefined) return;
    setCopy({ directory: dropPath });
    void window.workspace.copyDroppedFiles(root, dropPath).then(
      result => setCopy({ directory: dropPath, result }),
      error => setCopy({ directory: dropPath, error: displayError(error) }),
    ).finally(() => setRevision(value => value + 1));
  }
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
        data-file-drop-root={dropPath === undefined ? undefined : root} data-file-drop-directory={dropPath}
        data-drop-highlighted={dropHighlighted && dropPath !== undefined || undefined}
        onDragEnter={overFileList} onDragOver={overFileList} onDrop={copyFileDrop}
        onDragLeave={event => {
          if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDropHighlighted(false);
        }}
        className="w-[34%] min-w-16 max-w-64 overflow-auto border-r border-border p-1 data-[drop-highlighted=true]:bg-accent data-[drop-highlighted=true]:ring-2 data-[drop-highlighted=true]:ring-inset data-[drop-highlighted=true]:ring-primary-action">
        {copy && (copying || copy.directory === listing?.path) && <FileCopyStatus copy={copy} />}
        {status && <p role={status.error ? 'alert' : 'status'} className={`break-words px-2 py-1 text-xs ${status.error ? 'text-destructive' : 'text-muted-foreground'}`}>{status.text}</p>}
        {!directoryLoad && <p className="p-2 text-xs">Loading files…</p>}
        {directoryLoad && 'error' in directoryLoad && <p role="alert" className="p-2 text-xs">{directoryLoad.error}</p>}
        {listing?.entries.length === 0 && <p className="p-2 text-xs text-muted-foreground">Empty folder</p>}
        {listing?.entries.map((entry) => {
          const Icon = entry.kind === 'directory' ? Folder : File;
          const row = <button key={entry.path} type="button" title={entry.name} aria-current={entry.path === selected || undefined}
            aria-haspopup={entry.kind === 'file' ? 'menu' : undefined}
            className="flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-xs hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 aria-[current=true]:bg-muted"
            onClick={() => {
              if (entry.kind === 'directory') navigate(entry.path);
              else { if (entry.path !== selected) setSourcePath(undefined); onSelect(entry.path); }
            }}><Icon aria-hidden="true" className="size-3 shrink-0" /><span className="truncate">{entry.name}</span></button>;
          return entry.kind === 'directory' ? row : <FileEntryMenu key={entry.path} name={entry.name} busy={!!status?.pending}
            recipients={fileRecipients} onOpen={() => runAction('Opening file…', () => window.workspace.openWorkspaceFile(root, entry.path))}
            onAttach={recipient => runAction('Adding file to Pi draft…', async () => {
              const kind = await recipient.attach(entry.path);
              return kind === 'image' ? 'Image attached to the Pi draft.' : 'File reference added to the Pi draft.';
            })}>{row}</FileEntryMenu>;
        })}
        {listing?.truncated && <p className="p-2 text-xs text-muted-foreground">Showing the first 3,000 entries.</p>}
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex min-w-0 items-center gap-2 border-b border-border p-1.5 text-xs">
          {selected && <span className="min-w-0 flex-1 truncate px-1" title={selected}>{selected.split('/').at(-1)}</span>}
          {markdown && <Button type="button" variant="compact-outline" size="status" className={toolbarButton} onClick={() => setSourcePath(source ? undefined : selected)}>{source ? 'Preview' : 'Source'}</Button>}
          {openCanvas && <Button type="button" variant="compact-outline" size="status" className={`${toolbarButton} shrink-0`} onClick={openCanvas}>Open in Canvas</Button>}
          {onOpenHtml && isHtmlPreviewPath(selected) && <Button type="button" variant="compact-outline" size="status"
            className={`${toolbarButton} shrink-0`} onClick={() => onOpenHtml(selected)}>Open in Browser</Button>}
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
