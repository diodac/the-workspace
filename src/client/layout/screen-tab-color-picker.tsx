import { Check } from 'lucide-react';
import { useRef } from 'react';
import { screenTabPalette, type ScreenTabColor } from '../../shared/screen-tabs';
import { Button } from '../ui/shadcn/button';
import { PopoverContent, PopoverHeader, PopoverTitle } from '../ui/shadcn/popover';

export function ScreenTabColorPicker({ title, color, pick, focusTab }: {
  title: string;
  color?: ScreenTabColor;
  pick(color?: ScreenTabColor): void;
  focusTab(): void;
}) {
  const initial = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);

  function choose(value?: ScreenTabColor) {
    returnFocus.current = true;
    pick(value);
  }

  return <PopoverContent aria-label={`Set tab color: ${title}`} align="start" collisionPadding={8} hideWhenDetached className="w-auto"
    onOpenAutoFocus={event => {
      event.preventDefault();
      returnFocus.current = false;
      initial.current?.focus();
    }}
    onEscapeKeyDown={() => { returnFocus.current = true; }}
    onCloseAutoFocus={event => {
      event.preventDefault();
      if (returnFocus.current) focusTab();
    }}>
    <PopoverHeader><PopoverTitle>Set tab color</PopoverTitle></PopoverHeader>
    <div className="grid grid-cols-9 gap-1" role="group" aria-label="Tailwind colors">
      {screenTabPalette.map((value, index) => {
        const label = value[0].toUpperCase() + value.slice(1);
        return <button key={value} type="button" title={label} aria-label={label} aria-pressed={value === color}
          ref={value === color || (!color && index === 0) ? initial : undefined}
          data-tab-color={value} onClick={() => choose(value)}
          className="screen-tab-swatch grid size-6 cursor-pointer place-items-center rounded-sm border border-foreground/15 text-foreground hover:border-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring">
          {value === color && <Check aria-hidden="true" className="size-4" />}
        </button>;
      })}
    </div>
    <Button type="button" variant="compact-ghost" size="xs" className="self-start" onClick={() => choose()} aria-pressed={!color}>
      No color
    </Button>
  </PopoverContent>;
}
