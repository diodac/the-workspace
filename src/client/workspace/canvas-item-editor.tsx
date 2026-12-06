import { useRef, useState, type FormEvent } from 'react';
import type { CanvasItemEdit, CanvasSnapshot } from '../../shared/canvas.mts';
import { Button } from '../ui/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/shadcn/dialog';
import { Input } from '../ui/shadcn/input';
import { NativeSelect, NativeSelectOption } from '../ui/shadcn/native-select';
import { Textarea } from '../ui/shadcn/textarea';
import { CanvasLabelField } from './canvas-label-field';
import { displayError } from './display-error';

export type CanvasEditTarget = { snapshot: CanvasSnapshot; item: CanvasItemEdit };

export function CanvasItemEditor({ target, apply, close }: {
  target: CanvasEditTarget; apply(change: CanvasItemEdit): Promise<void>; close(): void;
}) {
  const [item, setItem] = useState(target.item);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [labelsOpen, setLabelsOpen] = useState(false);
  const dialogContent = useRef<HTMLDivElement>(null);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    try { await apply(item); close(); }
    catch (failure) { setError(displayError(failure)); setBusy(false); }
  }
  const field = 'grid gap-1 text-xs';
  return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}>
    <DialogContent ref={dialogContent} showCloseButton={false} className="block p-0"
      onOpenAutoFocus={event => {
        const name = dialogContent.current?.querySelector<HTMLTextAreaElement>('textarea[name="card-name"]');
        if (name) { event.preventDefault(); name.focus(); name.select(); }
      }}
      onEscapeKeyDown={event => {
        // Radix listens in capture; allow Base UI to dismiss its list before the dialog.
        if (labelsOpen) event.preventDefault();
      }}>
      {/* Keep the popup within the modal focus trap, but outside its scrollable content. */}
      <div className="grid max-h-[90vh] gap-4 overflow-y-auto p-4">
        <DialogTitle>{item.kind === 'create-edge' ? 'New connection' : `Edit ${item.kind}`}</DialogTitle>
        <DialogDescription className="sr-only">{item.kind === 'node' ? 'Edit the card name, labels and properties.' : 'Edit the connection type, endpoints and properties.'}</DialogDescription>
        {item.kind === 'node' && <Button type="button" size="xs" variant="compact-outline" className="justify-self-start" onClick={async () => {
          try { await navigator.clipboard.writeText(item.id); } catch (failure) { setError(displayError(failure)); }
        }}>Copy ID</Button>}
        <form className="grid gap-3" onSubmit={submit}>
          <fieldset disabled={busy} className="grid gap-3">
            {item.kind === 'node' ? <>
              <label className={field}>Name<Textarea name="card-name" rows={2} required value={item.name} onChange={e => setItem({ ...item, name: e.target.value })} /></label>
              <CanvasLabelField nodes={target.snapshot.diagram.nodes} labels={item.labels} onChange={labels => setItem({ ...item, labels })}
                disabled={busy} open={labelsOpen} onOpenChange={setLabelsOpen} popupContainer={dialogContent} />
            </> : <>
              <label className={field}>Relation type<Input required value={item.label} onChange={e => setItem({ ...item, label: e.target.value })} /></label>
              <label className={field}>Description (optional)<textarea className="rounded border p-2" value={item.description}
                onChange={e => setItem({ ...item, description: e.target.value })} /></label>
              {(['from', 'to'] as const).map(key => <label key={key} className={field}>{key === 'from' ? 'From' : 'To'}
                <NativeSelect className="w-full min-w-0" value={item[key]} onChange={e => setItem({ ...item, [key]: e.target.value })}>
                  {target.snapshot.diagram.nodes.map(node => <NativeSelectOption key={node.id} value={node.id}>{node.props.name}</NativeSelectOption>)}
                </NativeSelect></label>)}
            </>}
            <label className={field}>Additional properties (JSON)
              <textarea className="rounded border p-2 font-mono" rows={4} spellCheck={false} value={item.extraPropsJson}
                onChange={e => setItem({ ...item, extraPropsJson: e.target.value })} />
            </label>
          </fieldset>
          {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
          <div className="flex justify-end gap-2"><Button size="sm" variant="outline" type="button" disabled={busy} onClick={close}>Cancel</Button>
            <Button size="sm" disabled={busy || (item.kind !== 'node' && item.from === item.to)} type="submit">{item.kind === 'create-edge' ? 'Create connection' : 'Apply'}</Button></div>
        </form>
      </div>
    </DialogContent>
  </Dialog>;
}
