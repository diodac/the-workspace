import { Copy, GitFork, Pencil, Trash2 } from 'lucide-react';
import colors from 'tailwindcss/colors';
import { useState, type ReactNode } from 'react';
import { canvasColors, type CanvasColor, type CanvasStyle } from '../../shared/canvas.mts';
import { Button } from '../ui/shadcn/button';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '../ui/shadcn/select';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/shadcn/popover';

export function paint(color: CanvasColor | undefined, fill = false) {
  return color && `light-dark(${colors[color][fill ? 100 : 600]}, ${colors[color][fill ? 950 : 400]})`;
}

export function CanvasStyleToolbar({ edge, styles, disabled, apply, remove, details, duplicate, trace, children }: {
  edge: boolean; styles: (CanvasStyle | undefined)[]; children?: ReactNode; disabled: boolean; details?(): void; duplicate?(): void; trace?(): void; remove?(): void; apply(key: keyof CanvasStyle, value: CanvasStyle[keyof CanvasStyle] | null): void;
}) {
  const [open, setOpen] = useState<string>();
  const style = styles[0] ?? {};
  const mixed = (key: keyof CanvasStyle) => styles.some(s=>s?.[key] !== style[key]);
  function update(key: keyof CanvasStyle, value?: CanvasStyle[keyof CanvasStyle]) {
    setOpen(undefined); apply(key, value ?? null);
  }
  return <div role="toolbar" aria-label="Canvas item style" className="nodrag nopan flex items-center gap-1 rounded-md border bg-background p-1 text-xs text-foreground shadow-md" onDoubleClick={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
    {styles.length > 1 && <span className="px-1 text-muted-foreground">{styles.length} selected</span>}
    {(['stroke', 'fill'] as const).map(key => {
      const fill = key === 'fill';
      const label = fill ? (edge ? 'Label background' : 'Background') : (edge ? 'Line color' : 'Border color');
      return <Popover key={key} open={open === key} onOpenChange={v => setOpen(v ? key : undefined)}><PopoverTrigger asChild>
        <Button type="button" size="icon-sm" variant="ghost" disabled={disabled} aria-label={mixed(key) ? `${label}: Mixed` : label} title={mixed(key) ? `${label}: Mixed` : label}>{mixed(key) ? <span aria-hidden="true">—</span> : <span className="size-4 rounded-sm border-2" style={{ borderColor: fill ? 'var(--muted-foreground)' : paint(style.stroke) ?? 'var(--foreground)', background: fill ? paint(style.fill, true) ?? 'var(--card)' : undefined }} />}</Button>
      </PopoverTrigger><PopoverContent className="w-auto p-2" onClick={e => e.stopPropagation()}>
        <p className="mb-1 text-xs">{label}</p><div className="grid grid-cols-5 gap-1">
          {[undefined, ...canvasColors].map(color => <Button type="button" size="icon-xs" variant="ghost" key={color ?? 'default'} disabled={disabled} aria-label={`${label}: ${color ?? 'Default'}`} title={color ?? 'Default'} aria-pressed={!mixed(key) && style[key] === color} className="aria-pressed:ring-2" onClick={() => update(key, color)}>{color ? <span className="size-4 rounded-sm border" style={{ background: paint(color, fill) }} /> : '∅'}</Button>)}
        </div></PopoverContent></Popover>;
    })}
    <Select disabled={disabled} value={mixed('width') ? 'mixed' : String(style.width ?? 'auto')} onValueChange={value => update('width', value === 'auto' ? undefined : Number(value) as CanvasStyle['width'])}>
      <SelectTrigger size="sm" aria-label={edge ? 'Line width' : 'Border width'} title={edge ? 'Line width' : 'Border width'}><SelectValue /></SelectTrigger>
      <SelectContent position="popper">{mixed('width') && <SelectItem value="mixed" disabled>Mixed</SelectItem>}<SelectItem value="auto">Auto</SelectItem>{[1, 2, 4].map(n => <SelectItem key={n} value={String(n)}>{n} px</SelectItem>)}</SelectContent>
    </Select>
    {trace && <Button type="button" size="icon-sm" variant="ghost" title="Trace connections" aria-label="Trace connections" disabled={disabled} onClick={trace}><GitFork /></Button>}
    {duplicate && <Button type="button" size="icon-sm" variant="ghost" aria-label="Duplicate card" title="Duplicate card (⌘D / Ctrl+D)" disabled={disabled} onClick={duplicate}><Copy aria-hidden="true" /></Button>}
    {details && <Button type="button" size="icon-sm" variant="ghost" aria-label="Edit details" title="Edit details" disabled={disabled} onClick={details}><Pencil aria-hidden="true" /></Button>}
    {children}
    {remove && <Button type="button" size="icon-sm" variant="ghost" aria-label={edge ? 'Delete edge' : 'Delete node'} title="Delete" disabled={disabled} onClick={remove}><Trash2 /></Button>}
  </div>;
}
