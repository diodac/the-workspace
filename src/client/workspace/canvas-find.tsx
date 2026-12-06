import { useState } from 'react';
import type { CanvasDiagram } from '../../shared/canvas.mts';
import { defaultCanvasNodeLabel } from '../../shared/canvas.mts';
import { Button } from '../ui/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/shadcn/dialog';
import { Input } from '../ui/shadcn/input';

export function CanvasFind({ nodes, close, choose }: { nodes: CanvasDiagram['nodes']; close(): void; choose(id: string): void }) {
  const [query, setQuery] = useState('');
  const terms = query.toLowerCase().trim().split(/\s+/);
  const matches = nodes.filter(n => {
    const text = [n.props.name, ...n.labels].join(' ').toLowerCase();
    return terms.every(t => text.includes(t));
  });
  return <Dialog open onOpenChange={open => { if (!open) close(); }}><DialogContent>
    <DialogTitle>Find card</DialogTitle><DialogDescription>Search by name or label. Enter opens the first result.</DialogDescription>
    <Input autoFocus aria-label="Search cards" placeholder="Name or label" value={query} onChange={e => setQuery(e.target.value)} onKeyDown={e => {
      if (e.key === 'Enter' && matches.length && !e.nativeEvent.isComposing) { e.preventDefault(); choose(matches[0].id); }
    }} />
    <div className="grid max-h-[45vh] gap-1 overflow-y-auto">
      {matches.map(n => <Button key={n.id} type="button" variant="ghost" className="justify-start" onClick={() => choose(n.id)}>
        <span className="min-w-0 truncate">{n.props.name}</span><span className="ml-auto truncate text-xs text-muted-foreground">{n.labels.filter(l => l !== defaultCanvasNodeLabel).join(' · ')}</span>
      </Button>)}
      {!matches.length && <p role="status" className="text-sm text-muted-foreground">No matching cards.</p>}
    </div>
  </DialogContent></Dialog>;
}
