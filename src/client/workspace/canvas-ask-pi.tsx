import { useState } from 'react';
import { MessageSquare } from 'lucide-react';
import { usePiDraftRecipients } from '../ui/review';
import { Button } from '../ui/shadcn/button';
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '../ui/shadcn/popover';
import { displayError } from './display-error';

export function CanvasAskPi({ quote, disabled }: { quote(): string; disabled:boolean }) {
  const recipients = usePiDraftRecipients();
  const [open,setOpen] = useState(false), [busy,setBusy] = useState(false), [error,setError] = useState('');
  return <Popover open={open} onOpenChange={v=>{if(!busy){setOpen(v);setError('');}}}>
    <PopoverTrigger asChild><Button type="button" size="sm" variant="ghost" disabled={disabled || busy} title="Add selection to a Pi draft"><MessageSquare/>Ask Pi</Button></PopoverTrigger>
    <PopoverContent className="w-64 p-2" align="end"><PopoverTitle>Choose Pi chat</PopoverTitle>
      {!recipients.length && <p className="text-xs text-muted-foreground">Open a Pi terminal in this task first.</p>}
      {recipients.map(to=><Button key={to.moduleId} className="w-full justify-start" size="sm" variant="ghost" disabled={busy} onClick={async()=>{
        setBusy(true);setError('');try {await to.appendSelection(quote());setOpen(false);}catch(e){setError(displayError(e));}finally{setBusy(false);}
      }}>{to.label}</Button>)}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </PopoverContent>
  </Popover>;
}
