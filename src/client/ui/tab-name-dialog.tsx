import { useId, useRef, useState } from 'react';
import { isScreenTitle, maxScreenTitle } from '../../shared/screen-tabs';
import { Button } from './shadcn/button';
import { Dialog, DialogClose, DialogContent, DialogTitle, useDialogReturnFocus } from './shadcn/dialog';
import { Input } from './shadcn/input';
import { Label } from './shadcn/label';

export function TabNameDialog({ title, onSave, onCancel, onReset }: {
  title?: string; onSave(name: string): void; onCancel(): void; onReset?(): void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const nameId = useId();
  const [value, setValue] = useState(title ?? '');
  const { rememberFocus, onCloseAutoFocus } = useDialogReturnFocus();

  const valid = isScreenTitle(value.trim());
  return <Dialog open onOpenChange={(open) => { if (!open) onCancel(); }}>
    <DialogContent appearance="desktop" showCloseButton={false} aria-modal="true" aria-describedby={undefined}
      className="w-[min(24rem,calc(100%-2rem))] p-4"
      onPointerDownOutside={(event) => event.preventDefault()}
      onOpenAutoFocus={(event) => {
        rememberFocus();
        event.preventDefault();
        input.current?.focus();
        input.current?.select();
      }} onCloseAutoFocus={onCloseAutoFocus}>
      <form className="grid gap-3" onSubmit={(event) => {
        event.preventDefault();
        if (valid) onSave(value.trim());
      }}>
        <DialogTitle className="text-base/6 font-semibold">{title === undefined ? 'New general tab' : 'Rename tab'}</DialogTitle>
        <div className="grid gap-1">
          <Label htmlFor={nameId} className="leading-5 font-normal">Tab name</Label>
          <Input id={nameId} ref={input} maxLength={maxScreenTitle} required value={value} placeholder="e.g. Research"
            className="h-[34px] rounded-md border-border bg-background px-2 text-sm dark:bg-background"
            onChange={(event) => setValue(event.target.value)} />
        </div>
        <div className="flex flex-wrap justify-end gap-2 *:h-[26px]">
          {onReset && <Button type="button" variant="compact-outline" size="compact" className="mr-auto" onClick={onReset}>Use default name</Button>}
          <DialogClose asChild><Button type="button" variant="compact-outline" size="compact">Cancel</Button></DialogClose>
          <Button type="submit" variant="compact-outline" size="compact" disabled={!valid}>{title === undefined ? 'Create tab' : 'Save name'}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}
