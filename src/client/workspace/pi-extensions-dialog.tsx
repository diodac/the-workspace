import { useEffect, useState } from 'react';
import type { PiRecommendation } from '../../../tools/pi-recommendations.mjs';
import { Button } from '../ui/shadcn/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, useDialogReturnFocus } from '../ui/shadcn/dialog';

export function PiExtensionsDialog({ onClose }: { onClose(): void }) {
  const { rememberFocus, onCloseAutoFocus } = useDialogReturnFocus();
  const [items, setItems] = useState<PiRecommendation[]>();
  const [revision, setRevision] = useState(0);
  const [failed, setFailed] = useState(false);
  const [feedback, setFeedback] = useState('');
  useEffect(() => {
    let current = true;
    setItems(undefined);
    setFailed(false);
    setFeedback('');
    void window.workspace.getPiRecommendations().then(result => {
      if (current) setItems(result);
    }, () => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [revision]);

  async function copy(item: PiRecommendation) {
    try {
      await navigator.clipboard.writeText(`pi install ${item.source}`);
      setFeedback(`Copied install command for ${item.name}.`);
    } catch { setFeedback(`Copy manually: pi install ${item.source}`); }
  }

  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent appearance="desktop" showCloseButton={false} aria-modal="true"
      className="max-h-[calc(100%-2rem)] w-[min(38rem,calc(100%-2rem))] grid-rows-[auto_minmax(0,1fr)_auto] gap-3 p-5"
      onOpenAutoFocus={rememberFocus} onCloseAutoFocus={onCloseAutoFocus}>
      <div>
        <DialogTitle className="text-base font-semibold">Recommended Pi extensions</DialogTitle>
        <DialogDescription className="mt-1">Based on personal Pi settings, not loaded extensions. Review each source before running its command in a shell, then use /reload in Pi.</DialogDescription>
      </div>
      <div className="min-w-0 overflow-y-auto pr-2">
        {failed ? <p role="alert">Could not read personal Pi settings. Check settings.json and try again.</p> : !items ? <p role="status">Checking Pi settings…</p> : <>
          {items.some(item => item.status === 'alternative') && <p className="mb-3 text-xs text-muted-foreground">For other versions or sources, check pi list before switching. Avoid loading two copies.</p>}
          {[true, false].map(fork => <section key={String(fork)}>
            <h3 className="bg-muted px-2 py-1 text-xs font-semibold">{fork ? 'Workspace forks' : 'Third-party packages'}</h3>
            <ul className="divide-y divide-border">{items.filter(item => item.fork === fork).map(item => <li key={item.source} className="flex items-center justify-between gap-3 px-2 py-2">
              <div className="min-w-0 text-xs">
                <strong className="font-medium">{item.name}</strong>
                <p>{item.description}</p>
                <code className="select-text break-all text-muted-foreground">{item.source}</code>
              </div>
              {item.status === 'missing' ? <Button variant="compact-outline" size="compact" aria-label={`Copy install command for ${item.name}`} onClick={() => void copy(item)}>Copy install command</Button>
                : <span className="max-w-28 shrink-0 text-right text-xs text-muted-foreground">{item.status === 'configured' ? 'Configured' : 'Other version or source'}</span>}
            </li>)}</ul>
          </section>)}
        </>}
      </div>
      <div className="flex items-center justify-end gap-2">
        <span role="status" className="mr-auto min-w-0 select-text break-words text-xs">{feedback || (items && `${items.filter(item => item.status === 'missing').length} not configured`)}</span>
        <Button size="compact" variant="compact-outline" onClick={() => setRevision(value => value + 1)}>Refresh</Button>
        <DialogClose asChild><Button size="compact" variant="compact-outline">Done</Button></DialogClose>
      </div>
    </DialogContent>
  </Dialog>;
}
