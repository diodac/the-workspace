import { useState } from 'react';
import { MessageSquare } from 'lucide-react';
import { ModuleReference } from '../layout/module-reference';
import { usePiDraftRecipients } from '../ui/review';
import { Button } from '../ui/shadcn/button';
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '../ui/shadcn/popover';
import { displayError } from './display-error';

export function CanvasAskPi({ quote, disabled }: { quote(): string; disabled:boolean }) {
  const recipients = usePiDraftRecipients();
  const [open,setOpen] = useState(false), [busy,setBusy] = useState(false), [error,setError] = useState('');
  return <Popover open={open} onOpenChange={v=>{if(!busy){setOpen(v);setError('');}}}>
    <PopoverTrigger asChild><Button type="button" size="sm" variant="ghost" disabled={disabled || busy} title="Add selection to a Pi draft"><MessageSquare/>Ask Pi</Button></PopoverTrigger>
    <PopoverContent unstyled aria-label="Choose Pi chat" align="end" collisionPadding={8}
      className="zone-module-picker max-h-[var(--radix-popover-content-available-height)] w-max min-w-0 max-w-[var(--radix-popover-content-available-width)] overflow-auto">
      <PopoverTitle className="px-2 py-1">Choose Pi chat</PopoverTitle>
      {!recipients.length && <p className="px-2 py-1 text-muted-foreground">Open a Pi terminal in this task first.</p>}
      {recipients.map(to => <ModuleReference key={to.moduleId} moduleId={to.moduleId}>
        {events => <button {...events} type="button" className="zone-module-option min-w-0 wrap-anywhere disabled:opacity-50" disabled={busy} onClick={async () => {
          setBusy(true); setError('');
          try { await to.appendSelection(quote()); setOpen(false); }
          catch (e) { setError(displayError(e)); }
          finally { setBusy(false); }
        }}>{to.label}</button>}
      </ModuleReference>)}
      {error && <p role="alert" className="px-2 py-1 wrap-anywhere text-destructive">{error}</p>}
    </PopoverContent>
  </Popover>;
}
