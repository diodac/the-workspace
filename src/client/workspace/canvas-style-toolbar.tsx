import { Pencil, Trash2 } from 'lucide-react';
import colors from 'tailwindcss/colors';
import { useState } from 'react';
import { canvasColors, type CanvasColor, type CanvasStyle } from '../../shared/canvas.mts';
import { Button } from '../ui/shadcn/button';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '../ui/shadcn/select';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/shadcn/popover';

export function paint(color: CanvasColor | undefined, fill = false) {
  return color && `light-dark(${colors[color][fill ? 100 : 600]}, ${colors[color][fill ? 950 : 400]})`;
}

export function CanvasStyleToolbar({ edge, style = {}, disabled, apply, remove, details }: {
  edge: boolean; style?: CanvasStyle; disabled: boolean; details?(): void; remove(): void; apply(style: CanvasStyle): void;
}) {
  const [open, setOpen] = useState<string>();
  function update(key: keyof CanvasStyle, value?: CanvasColor | number) {
    const next = { ...style, [key]: value };
    if (value === undefined) delete next[key];
    setOpen(undefined); apply(next);
  }
  return <div role="toolbar" aria-label="Canvas item style" className="nodrag nopan flex items-center gap-1 rounded-md border bg-background p-1 text-xs text-foreground shadow-md" onDoubleClick={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
    {(['stroke', 'fill'] as const).map(key => {
      const fill = key === 'fill';
      const label = fill ? (edge ? 'Label background' : 'Background') : (edge ? 'Line color' : 'Border color');
      return <Popover key={key} open={open === key} onOpenChange={v => setOpen(v ? key : undefined)}><PopoverTrigger asChild>
        <Button type="button" size="icon-sm" variant="ghost" disabled={disabled} aria-label={label} title={label}><span className="size-4 rounded-sm border-2" style={{ borderColor: fill ? 'var(--muted-foreground)' : paint(style.stroke) ?? 'var(--foreground)', background: fill ? paint(style.fill, true) ?? 'var(--card)' : undefined }} /></Button>
      </PopoverTrigger><PopoverContent className="w-auto p-2" onClick={e => e.stopPropagation()}>
        <p className="mb-1 text-xs">{label}</p><div className="grid grid-cols-5 gap-1">
          {[undefined, ...canvasColors].map(color => <Button type="button" size="icon-xs" variant="ghost" key={color ?? 'default'} disabled={disabled} aria-label={`${label}: ${color ?? 'Default'}`} title={color ?? 'Default'} aria-pressed={style[key] === color} className="aria-pressed:ring-2" onClick={() => update(key, color)}>{color ? <span className="size-4 rounded-sm border" style={{ background: paint(color, fill) }} /> : '∅'}</Button>)}
        </div></PopoverContent></Popover>;
    })}
    <Select disabled={disabled} value={String(style.width ?? 'auto')} onValueChange={value => update('width', value === 'auto' ? undefined : Number(value))}>
      <SelectTrigger size="sm" aria-label={edge ? 'Line width' : 'Border width'} title={edge ? 'Line width' : 'Border width'}><SelectValue /></SelectTrigger>
      <SelectContent position="popper"><SelectItem value="auto">Auto</SelectItem>{[1, 2, 4].map(n => <SelectItem key={n} value={String(n)}>{n} px</SelectItem>)}</SelectContent>
    </Select>
    {details && <Button type="button" size="icon-sm" variant="ghost" aria-label="Edit details" title="Edit details" disabled={disabled} onClick={details}><Pencil aria-hidden="true" /></Button>}
    <Button type="button" size="icon-sm" variant="ghost" aria-label={edge ? 'Delete edge' : 'Delete node'} title="Delete" disabled={disabled} onClick={remove}><Trash2 /></Button>
  </div>;
}
