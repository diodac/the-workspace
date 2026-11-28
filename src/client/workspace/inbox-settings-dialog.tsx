import { useEffect, useId, useRef, useState } from 'react';
import { maxInboxNowLimit } from '../../shared/inbox';
import { Button } from '../ui/shadcn/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, useDialogReturnFocus } from '../ui/shadcn/dialog';
import { Input } from '../ui/shadcn/input';
import { Label } from '../ui/shadcn/label';
import { displayError } from './display-error';

export function InboxSettingsDialog({ root, onClose, onJira }: { root: string; onClose(): void; onJira(): void }) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const { rememberFocus, onCloseAutoFocus } = useDialogReturnFocus();
  const [value, setValue] = useState('');
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let current = true;
    void window.workspace.getInbox(root).then(snapshot => {
      if (!current) return;
      setValue(String(snapshot.nowLimit));
      setReady(true);
    }, failure => { if (current) setError(displayError(failure)); });
    return () => { current = false; };
  }, [root]);

  async function save() {
    if (!ready || busy || !input.current) return;
    const limit = input.current.valueAsNumber;
    setBusy(true);
    setError(undefined);
    try { await window.workspace.setInboxNowLimit(root, limit); onClose(); }
    catch (failure) { setError(displayError(failure)); }
    finally { setBusy(false); }
  }

  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <DialogContent appearance="desktop" showCloseButton={false} className="max-h-[calc(100%-2rem)] w-[min(30rem,calc(100%-2rem))] overflow-y-auto p-5"
      onPointerDownOutside={event => event.preventDefault()}
      onEscapeKeyDown={event => { if (busy) event.preventDefault(); }}
      onOpenAutoFocus={rememberFocus} onCloseAutoFocus={onCloseAutoFocus}>
      <form className="grid gap-4" onSubmit={event => { event.preventDefault(); void save(); }}>
        <div>
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">Settings</p>
            <Button type="button" variant="link" size="xs" disabled={busy} onClick={onJira}>Jira Cloud</Button>
          </div>
          <DialogTitle className="text-base/6 font-semibold">Inbox settings</DialogTitle>
          <DialogDescription className="mt-1">Choose how many cases you can pin above the queue in this workspace.</DialogDescription>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={id}>Now limit</Label>
          <Input id={id} ref={input} className="w-24" type="number" min={0} max={maxInboxNowLimit} step={1} required
            disabled={!ready || busy} value={value} aria-describedby={`${id}-hint`} onChange={event => setValue(event.target.value)} />
          <p id={`${id}-hint`} className="text-xs text-muted-foreground">Use 0 to turn off Now. Lowering the limit returns extra cases to the queue.</p>
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex justify-end gap-2">
          <DialogClose asChild><Button type="button" variant="compact-outline" size="compact" disabled={busy}>Cancel</Button></DialogClose>
          <Button type="submit" variant="compact-outline" size="compact" disabled={!ready || busy}>Save Inbox settings</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}
