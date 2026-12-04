// Chips composition adapted from https://ui.shadcn.com/docs/components/base/combobox#multiple.
import { Combobox } from '@base-ui/react/combobox';
import { XIcon } from 'lucide-react';
import { useId, useMemo, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { CanvasDiagram } from '../../shared/canvas.mts';
import { canvasLabelCatalog, canvasLabelChoices } from './canvas-labels.mts';

export function CanvasLabelField({ nodes, labels, onChange, disabled, open, onOpenChange, popupContainer }: {
  nodes: CanvasDiagram['nodes']; labels: string[]; onChange(labels: string[]): void; disabled: boolean;
  open: boolean; onOpenChange(open: boolean): void; popupContainer: RefObject<HTMLDivElement | null>;
}) {
  const id = useId();
  const anchor = useRef<HTMLDivElement>(null);
  const actions = useRef<Combobox.Root.Actions>(null);
  const [query, setQuery] = useState('');
  const catalog = useMemo(() => canvasLabelCatalog(nodes), [nodes]);
  const { options, newLabel, alreadyAdded } = useMemo(() => canvasLabelChoices(catalog, labels, query), [catalog, labels, query]);
  return <div className="grid min-w-0 gap-1 text-xs">
    <label htmlFor={id}>Labels</label>
    <Combobox.Root multiple required disabled={disabled} autoHighlight items={options} filter={null} actionsRef={actions}
      value={labels} inputValue={query} onInputValueChange={setQuery} open={open && !disabled} onOpenChange={onOpenChange}
      onValueChange={(next, details) => {
        if (details.reason === 'escape-key') details.cancel();
        else onChange(next);
      }}>
      <Combobox.Chips ref={anchor} className="flex min-h-8 flex-wrap items-center gap-1 rounded-lg border border-input px-1.5 py-1 focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 dark:bg-input/30">
        {labels.map((label, index) => <Combobox.Chip key={`${index}:${label}`}
          className="flex min-h-5 max-w-full items-center gap-1 rounded-sm bg-muted px-1.5 font-medium text-foreground focus-visible:outline-2 focus-visible:outline-ring">
          <span className="min-w-0 wrap-anywhere">{label}</span>
          <Combobox.ChipRemove type="button" aria-label={`Remove ${label}`} className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-accent-foreground">
            <XIcon className="size-3" aria-hidden="true" />
          </Combobox.ChipRemove>
        </Combobox.Chip>)}
        <Combobox.Input id={id} placeholder="Add label…" aria-describedby={!labels.length ? `${id}-required` : undefined}
          className="min-w-20 flex-1 px-1 text-sm outline-none placeholder:text-muted-foreground"
          onKeyDown={event => {
            // Base UI handles the highlighted option; even an empty/unmatched input must not submit the editor.
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault();
            // Restore the dialog's normal tab order before the browser moves focus.
            if (event.key === 'Tab' && open) flushSync(() => actions.current?.close());
          }} />
      </Combobox.Chips>
      <Combobox.Portal container={popupContainer}>
        <Combobox.Positioner anchor={anchor} sideOffset={4} className="z-10 w-(--anchor-width) max-w-(--available-width)">
          <Combobox.Popup className="rounded-lg border border-border bg-popover text-sm text-popover-foreground shadow-md">
            <Combobox.Empty className="px-2 py-1.5 text-xs text-muted-foreground empty:hidden">
              {alreadyAdded ? 'Label already added.' : 'Type to add a label.'}
            </Combobox.Empty>
            <Combobox.List className="max-h-[min(12rem,var(--available-height))] overflow-y-auto overscroll-contain p-1 data-empty:p-0">
              {(label: string) => <Combobox.Item key={label} value={label}
                className="cursor-default rounded-md px-2 py-1 wrap-anywhere select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground">
                {label === newLabel ? <>Add “{label}”</> : label}
              </Combobox.Item>}
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
    {!labels.length && <span id={`${id}-required`} className="text-muted-foreground">Add at least one label.</span>}
  </div>;
}
