import { Columns2, FileText, GitBranch, ListTree, RefreshCw, Rows2 } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { ToggleGroup, ToggleGroupItem } from '@/ui/shadcn/toggle-group';
import { ReviewSurface, type OnReviewSurfaceTarget } from '../ui/review';
import { Button } from '../ui/shadcn/button';
import { Label } from '../ui/shadcn/label';
import { NativeSelect, NativeSelectOption } from '../ui/shadcn/native-select';
import { patchReview } from '../../shared/git-review';
import { patchDomSelection } from '../../shared/patch-dom-selection';
import { GitReviewFrame } from './git-review-frame';
import type { ChangedRepo, GitDiffLayout, PatchRequest } from '../../shared/git-changes';

const toolbarIcon = 'w-9 rounded-md text-muted-foreground hover:text-accent-foreground';

function rawSelection(host: HTMLElement, patch: string, request: PatchRequest, onTarget?: OnReviewSurfaceTarget) {
  const selected = patchDomSelection(host, patch);
  const review = selected && patchReview(request, patch, selected.start, selected.end);
  if (review && selected) onTarget?.(review.target, () => selected.rect, review.source);
  else onTarget?.(undefined);
}

export function GitChanges({ root, task }: { root: string; task: string }) {
  const checkoutId = useId();
  const [layout, setLayout] = useState<GitDiffLayout>('unified');
  const [plain, setPlain] = useState(false);
  const [repoId, setRepoId] = useState('');
  const [revision, setRevision] = useState(0);
  const [repos, setRepos] = useState<ChangedRepo[]>();
  const [error, setError] = useState('');
  const [selection, select] = useState<PatchRequest>();
  const [preview, setPreview] = useState<{ request: PatchRequest; patch: string; valid: boolean }>();
  const ready = preview && preview.request === selection ? preview : undefined;
  const patch = ready?.patch || (ready ? 'No text changes.' : 'Loading patch…');
  useEffect(() => {
    let live = true;
    setError(''); setRepos(undefined); select(undefined);
    void window.workspace.gitChanges(root, task).then(value => { if (live) setRepos(value); }, e => { if (live) setError(String(e)); });
    return () => { live = false; };
  }, [root, task, revision]);
  useEffect(() => {
    let live = true;
    if (selection) void window.workspace.gitPatch(root, task, selection).then(value => { if (live) setPreview({ request: selection, patch: value, valid: true }); }, e => { if (live) setPreview({ request: selection, patch: String(e), valid: false }); });
    return () => { live = false; };
  }, [root, task, selection]);
  const active = repos?.find(repo => repo.id === repoId) ?? repos?.find(repo => repo.files.length) ?? repos?.[0];
  const viewLabel = plain ? 'Tree view' : 'Text view';
  return <section className="flex h-full min-h-0 flex-col text-sm">
    <ReviewSurface key={JSON.stringify([active?.id, plain, revision])} toolbar={notes => <div role="toolbar" aria-label="Git changes" className="flex min-w-0 shrink-0 items-center gap-1 border-b border-border px-2 py-1">
      <div className="mr-auto flex min-w-0 items-center gap-1">
        <Label htmlFor={checkoutId} className="shrink-0 text-muted-foreground"><GitBranch aria-hidden="true" className="size-3.5" /><span className="sr-only">Checkout</span></Label>
        <NativeSelect id={checkoutId} title={active?.id ?? 'Checkout'} value={active?.id ?? ''} disabled={!active}
          className="min-w-0 [&>select]:block [&>select]:h-[26px] [&>select]:truncate [&>select]:rounded-md [&>select]:border-border [&>select]:py-0 [&>select]:pr-6 [&>select]:text-xs [&>select]:text-muted-foreground [&>select]:enabled:cursor-pointer [&>select]:enabled:hover:bg-accent dark:[&>select]:bg-transparent [&>svg]:right-1.5 [&>svg]:size-3.5"
          onChange={e => { setRepoId(e.target.value); select(undefined); }}>
          {!active && <NativeSelectOption value="">Checkout</NativeSelectOption>}
          {repos?.map(repo => <NativeSelectOption key={repo.id} value={repo.id}>{repo.id} ({repo.files.length})</NativeSelectOption>)}
        </NativeSelect>
      </div>
      {!plain && <ToggleGroup type="single" value={layout} onValueChange={value => { if (value === 'split' || value === 'unified') setLayout(value); }}
        aria-label="Diff layout" variant="outline" spacing={0} data-horizontal="" className="shrink-0">
        {([['split', 'Split', Columns2], ['unified', 'Stacked', Rows2]] as const).map(([value, label, Icon]) =>
          <ToggleGroupItem key={value} type="button" value={value} aria-label={label} title={value === 'split' ? 'Split: side by side' : 'Stacked: unified diff'}
            className="h-6 w-9 last:w-[35px] cursor-pointer select-none border-border text-muted-foreground hover:bg-accent hover:text-accent-foreground data-[state=on]:bg-accent data-[state=on]:text-accent-foreground group-data-horizontal/toggle-group:data-[spacing=0]:first:rounded-l-md group-data-horizontal/toggle-group:data-[spacing=0]:last:rounded-r-md"><Icon aria-hidden="true" className="size-3.5" /></ToggleGroupItem>)}
      </ToggleGroup>}
      <Button type="button" variant="compact-outline" size="icon-xs" className={toolbarIcon} aria-label={viewLabel} title={viewLabel} onClick={() => setPlain(value => !value)}>{plain ? <ListTree aria-hidden="true" className="size-3.5" /> : <FileText aria-hidden="true" className="size-3.5" />}</Button>
      <Button type="button" variant="compact-outline" size="icon-xs" className={`${toolbarIcon} disabled:pointer-events-auto`} aria-label="Refresh" title="Refresh Git changes" disabled={!repos && !error} onClick={() => setRevision(n => n + 1)}><RefreshCw aria-hidden="true" className="size-3.5" /></Button>
      {notes}
    </div>}>{onTarget => !plain && active ? active.error || (!active.files.length ? 'Working tree clean' : <GitReviewFrame layout={layout} repo={active} root={root} task={task} onTarget={onTarget} />) : <div className="flex min-h-0 flex-1"><nav aria-label="Changed files by checkout" className="max-w-[55%] min-w-36 overflow-auto border-r p-2">
      {error || (!repos ? 'Reading checkouts…' : repos.length === 0 ? 'No checkouts in this task.' : '')}
      {(active ? [active] : []).map(repo => <details key={repo.id} open><summary>{repo.id} ({repo.files.length})</summary>
        {repo.error || (!repo.files.length && <small>Working tree clean</small>)}
        {repo.files.flatMap(file => (['index', 'working'] as const).filter(side => file[side] !== ' ' && !(side === 'index' && file.index === '?')).map(side =>
          <button className="block whitespace-pre text-left hover:underline" key={`${side}:${file.path}`} onClick={() => select({ repo: repo.id, path: file.path, side })}>
            {side === 'index' ? 'Staged' : file.working === '?' ? 'New' : 'Unstaged'} {file[side]} · {file.path}
          </button>))}</details>)}
    </nav><article className="min-w-0 flex-1 overflow-auto p-2" onScroll={() => onTarget?.(undefined)}>{selection ? <><strong>{selection.repo} / {selection.path}</strong><pre className="mt-2 text-xs" onPointerUp={e => ready?.valid && rawSelection(e.currentTarget, ready.patch, selection, onTarget)} onKeyUp={e => ready?.valid && rawSelection(e.currentTarget, ready.patch, selection, onTarget)}>{patch}</pre></> : 'Select a changed file.'}</article></div>}</ReviewSurface>
  </section>;
}
