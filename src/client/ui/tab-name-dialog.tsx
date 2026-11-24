import { useId, useLayoutEffect, useRef, useState } from 'react';
import { isScreenTitle, maxScreenTitle } from '../../shared/screen-tabs';

export function TabNameDialog({ title, onSave, onCancel, onReset }: {
  title?: string; onSave(name: string): void; onCancel(): void; onReset?(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const label = useId();
  const [value, setValue] = useState(title ?? '');

  useLayoutEffect(() => {
    dialog.current?.showModal();
    input.current?.select();
  }, []);

  function finish(action: () => void) {
    dialog.current?.close();
    action();
  }

  const valid = isScreenTitle(value.trim());
  return <dialog ref={dialog} aria-labelledby={label}
    className="m-auto w-[min(24rem,calc(100%-2rem))] rounded-lg border border-border bg-card p-4 text-card-foreground backdrop:bg-black/35"
    onCancel={(event) => { event.preventDefault(); finish(onCancel); }}>
    <form className="grid gap-3" onSubmit={(event) => {
      event.preventDefault();
      if (valid) finish(() => onSave(value.trim()));
    }}>
      <h2 id={label} className="text-base font-semibold">{title === undefined ? 'New general tab' : 'Rename tab'}</h2>
      <label className="grid gap-1 text-sm">Tab name
        <input ref={input} autoFocus maxLength={maxScreenTitle} required value={value} placeholder="e.g. Research"
          className="rounded-md border border-border bg-background px-2 py-1.5 text-foreground focus-visible:outline-ring"
          onChange={(event) => setValue(event.target.value)} />
      </label>
      <div className="flex flex-wrap justify-end gap-2">
        {onReset && <button type="button" className="action mr-auto" onClick={() => finish(onReset)}>Use default name</button>}
        <button type="button" className="action" onClick={() => finish(onCancel)}>Cancel</button>
        <button type="submit" className="action" disabled={!valid}>{title === undefined ? 'Create tab' : 'Save name'}</button>
      </div>
    </form>
  </dialog>;
}
