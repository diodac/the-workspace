import { Button } from '@/ui/shadcn/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/shadcn/popover';
import { ArrowLeft, ChevronDown, Clock3 } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { inboxSnoozeError, inboxSnoozeOptions, isInboxSnoozeTime, localSnoozeFields, maxInboxSnooze, parseLocalSnooze } from '../../shared/inbox-snooze';

export function SnoozeButton({ title, disabled, snooze }: { title: string; disabled: boolean; snooze(until: number): void }) {
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState(false);
  const [error, setError] = useState<string>();
  const firstOption = useRef<HTMLButtonElement>(null);
  const dateInput = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (open) (custom ? dateInput.current : firstOption.current)?.focus();
  }, [custom, open]);

  function toggle(next: boolean) {
    setOpen(next);
    if (!next) { setCustom(false); setError(undefined); }
  }
  function choose(until: number) { toggle(false); snooze(until); }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const until = parseLocalSnooze(String(values.get('date')), String(values.get('time')));
    if (until === undefined || !isInboxSnoozeTime(until, Date.now())) { setError(inboxSnoozeError); return; }
    choose(until);
  }
  const now = Date.now();
  const defaults = localSnoozeFields(inboxSnoozeOptions[3].until(now));

  return <Popover open={open} onOpenChange={toggle}>
    <PopoverTrigger asChild>
      <Button type="button" variant="compact-outline" size="compact" disabled={disabled} aria-label={`Snooze: ${title}`} title="Snooze">
        <Clock3 aria-hidden="true" /><span>Snooze</span><ChevronDown className="size-3" aria-hidden="true" />
      </Button>
    </PopoverTrigger>
    <PopoverContent unstyled className={`inbox-popover${custom ? ' inbox-snooze-custom' : ''}`} align="end" sideOffset={6} aria-label="Snooze until"
      onOpenAutoFocus={event => { event.preventDefault(); firstOption.current?.focus(); }}>
      {custom ? <form className="inbox-form" onSubmit={submit} onChange={() => setError(undefined)}>
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold">Custom snooze</span>
          <Button type="button" variant="compact-outline" size="compact" onClick={() => { setCustom(false); setError(undefined); }}>
            <ArrowLeft aria-hidden="true" /> Back
          </Button>
        </div>
        <label className="inbox-field">Date<input ref={dateInput} type="date" name="date" required defaultValue={defaults.date}
          min={localSnoozeFields(now).date} max={localSnoozeFields(now + maxInboxSnooze).date} /></label>
        <label className="inbox-field">Time<input type="time" name="time" required defaultValue={defaults.time} /></label>
        {error && <p role="alert" className="inbox-form-error">{error}</p>}
        <div className="flex justify-end"><Button type="submit" size="compact">Snooze</Button></div>
      </form> : <>
        <p className="px-2 pt-1 pb-1.5 text-xs font-medium text-muted-foreground">Remind me</p>
        {inboxSnoozeOptions.map(({ label, until }, index) => <button key={label} ref={index === 0 ? firstOption : undefined} type="button" className="inbox-menu-choice" onClick={() => choose(until(Date.now()))}>{label}</button>)}
        <div className="mt-1 border-t border-border pt-1"><button type="button" className="inbox-menu-choice" onClick={() => setCustom(true)}>Custom…</button></div>
      </>}
    </PopoverContent>
  </Popover>;
}
