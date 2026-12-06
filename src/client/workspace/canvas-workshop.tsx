import { useMemo, useRef, useState } from 'react';
import { ArrowUpRight, Lightbulb, Pin, Shuffle } from 'lucide-react';
import type { CanvasSnapshot } from '../../shared/canvas.mts';
import { isNote, lanes, laneNames, workshopMarkdown, workshopNotes, type Lane, type WorkshopChange, type WorkshopNote } from '../../shared/canvas-workshop.mts';
import { Button } from '../ui/shadcn/button';
import { Card } from '../ui/shadcn/card';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '../ui/shadcn/dialog';
import { Input } from '../ui/shadcn/input';
import { NativeSelect, NativeSelectOption } from '../ui/shadcn/native-select';
import { Textarea } from '../ui/shadcn/textarea';
import { SketchPad, SketchThumbnail } from './canvas-sketch';
import { displayError } from './display-error';

const prompts = ['What would this look like for someone trying it for the first time?', 'If we removed the most expensive step, what could replace it?', 'Which assumption would change our design if it turned out to be wrong?', 'What could we test with paper and five minutes?', 'What would the opposite solution look like?', 'What should someone remember about this experience tomorrow?'];
const lenses = [
  (a:string,b:string)=>`Borrow one quality from “${a}” and give it to “${b}”. What becomes possible?`,
  (a:string,b:string)=>`Imagine “${a}” and “${b}” must share one object, one screen or one minute. Design the encounter.`,
  (a:string,b:string)=>`What if “${a}” were the problem and “${b}” were the only material you could use to solve it?`,
  (a:string,b:string)=>`Sketch a before-and-after: someone starts with “${a}” and ends with “${b}”. What happens between them?`,
];
const colors: Record<Lane,string> = { ideas:'border-amber-400', questions:'border-violet-400', experiments:'border-sky-400', decisions:'border-emerald-400' };
const emptyNote = (lane: Lane): WorkshopNote => ({ lane, body: '', pinned: false });
export function CanvasWorkshop({ snapshot, save, close, reveal }: {
  snapshot: CanvasSnapshot; save(revision: string, change: WorkshopChange): Promise<void>; close(): void; reveal(id: string): void;
}) {
  const [title, setTitle] = useState(''), [lane, setLane] = useState<Lane>('ideas');
  const [prompt, setPrompt] = useState(0), [message, setMessage] = useState(''), [error, setError] = useState('');
  const [draft,setDraft] = useState<{ revision: string; change: WorkshopChange }>();
  const [busy,setBusy] = useState(false), lock = useRef(false), input = useRef<HTMLInputElement>(null);
  const notes = useMemo(() => workshopNotes(snapshot.diagram), [snapshot.diagram]);
  const others = snapshot.diagram.nodes.filter(n => !('workshop' in n.props));
  function edit(id: string) {
    const n = snapshot.diagram.nodes.find(n => n.id === id);
    if (!n) return;
    setError(''); setDraft({ revision: snapshot.revision, change: { kind: 'workshop', id, name:n.props.name, note:isNote(n.props.workshop) ? n.props.workshop : emptyNote(lane) } });
  }
  async function commit(change: WorkshopChange, revision: string, done: () => void) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError(''); setMessage('');
    try { await save(revision,change); done(); }
    catch (e) { setError(displayError(e)); }
    finally { lock.current = false; setBusy(false); }
  }
  function collide() {
    const pool = snapshot.diagram.nodes;
    if (pool.length < 2) return;
    const i=Math.floor(Math.random()*pool.length), j=(i+1+Math.floor(Math.random()*(pool.length-1)))%pool.length;
    const a=pool[i], b=pool[j], lens=lenses[Math.floor(Math.random()*lenses.length)];
    setError(''); setMessage(''); setDraft({revision:snapshot.revision,change:{kind:'workshop',id:null,sources:[a.id,b.id],name:'',note:{...emptyNote('ideas'),body:lens(a.props.name,b.props.name)}}});
  }
  async function copy() {
    try { await navigator.clipboard.writeText(workshopMarkdown(snapshot.diagram)); setMessage('Workshop notes copied as Markdown.'); }
    catch(e) { setError(displayError(e)); }
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy && !draft) close(); }}><DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-5xl" showCloseButton={!draft && !busy} onInteractOutside={e => { if (draft || title) e.preventDefault(); }} onEscapeKeyDown={e => { if (draft) { e.preventDefault(); if (!busy) {setDraft(undefined); setError('');} } }}>
    <DialogTitle>Idea workshop</DialogTitle><DialogDescription>Capture thoughts first. Turn promising ones into questions, experiments and decisions.</DialogDescription>
    {draft ? <form className="grid gap-3" onSubmit={e=>{ e.preventDefault(); void commit(draft.change,draft.revision,()=>setDraft(undefined)); }}>
      {draft.change.sources && <div className="rounded border border-dashed p-3"><strong>Idea collision</strong><p className="text-sm">{draft.change.sources.map(id=>snapshot.diagram.nodes.find(n=>n.id===id)?.props.name ?? '(removed)').join(' × ')}</p><p className="text-xs text-muted-foreground">Give the combination a title. Saving connects the two source cards to your new idea.</p></div>}
      <label className="grid gap-1 text-xs">Title<Textarea required rows={2} autoFocus disabled={busy} value={draft.change.name} onChange={e=>setDraft({...draft,change:{...draft.change,name:e.target.value}})}/></label>
      <label className="grid gap-1 text-xs">Notes<Textarea rows={6} disabled={busy} placeholder="Context, rough sketches in words, observations, or why you chose this direction…" value={draft.change.note.body} onChange={e=>setDraft({...draft,change:{...draft.change,note:{...draft.change.note,body:e.target.value}}})}/></label>
      <SketchPad disabled={busy} ink={draft.change.note.ink??[]} change={ink=>setDraft({...draft,change:{...draft.change,note:{...draft.change.note,ink}}})}/>
      <label className="text-xs">Column<NativeSelect aria-label="Column" disabled={busy} value={draft.change.note.lane} onChange={e=>setDraft({...draft,change:{...draft.change,note:{...draft.change.note,lane:e.target.value as Lane}}})}>{lanes.map(l=><NativeSelectOption key={l} value={l}>{laneNames[l]}</NativeSelectOption>)}</NativeSelect></label>
      <div className="flex justify-end gap-2"><Button type="button" variant="outline" disabled={busy} onClick={()=>{setDraft(undefined);setError('');}}>Cancel</Button><Button disabled={busy || !draft.change.name.trim()} type="submit">Save note</Button></div>
    </form> : <>
      <form className="flex flex-wrap gap-2" onSubmit={e=>{e.preventDefault();if(title.trim()) void commit({kind:'workshop',id:null,name:title,note:emptyNote(lane)},snapshot.revision,()=>{setTitle(''); requestAnimationFrame(()=>input.current?.focus());});}}>
        <Input autoFocus ref={input} className="min-w-40 flex-1" aria-label="Quick idea" placeholder="One thought at a time. Enter adds it." readOnly={busy} value={title} onChange={e=>setTitle(e.target.value)}/>
        <NativeSelect aria-label="Capture column" value={lane} onChange={e=>setLane(e.target.value as Lane)}>{lanes.map(l=><NativeSelectOption key={l} value={l}>{laneNames[l]}</NativeSelectOption>)}</NativeSelect><Button disabled={busy || !title.trim()} type="submit">Add thought</Button>
      </form>
      <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground"><Lightbulb size={16}/><span>{prompts[prompt]}</span><Button type="button" variant="ghost" size="icon-sm" aria-label="Next brainstorm prompt" title="Next prompt" onClick={()=>setPrompt((prompt+1)%prompts.length)}><Shuffle/></Button><Button type="button" size="sm" variant="outline" disabled={busy || snapshot.diagram.nodes.length<2} title="Cross two canvas cards to invent a third" onClick={collide}>Collide two ideas</Button></div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{lanes.map(l=>{const group=notes.filter(n=>n.lane===l);return <section key={l} aria-label={laneNames[l]} className={`min-w-0 rounded border-t-4 bg-muted/40 p-2 ${colors[l]}`}><h3 className="mb-2 text-sm font-semibold">{laneNames[l]} · {group.length}</h3><div className="grid gap-2">{group.map(n=><Card size="sm" className="gap-1 px-2" key={n.id}>
        <Button type="button" variant="ghost" className="h-auto justify-start whitespace-pre-wrap break-words text-left" disabled={busy} onClick={()=>edit(n.id)}>{n.name}</Button>{n.body && <p className="line-clamp-4 whitespace-pre-wrap break-words text-xs">{n.body}</p>}
        {!!n.ink?.length && <SketchThumbnail ink={n.ink}/>}
        <div className="flex gap-1"><Button type="button" size="icon-xs" variant="ghost" aria-label={`Pin ${n.name}`} aria-pressed={n.pinned} title="Pin to top of column" disabled={busy} onClick={()=>void commit({kind:'workshop',id:n.id,name:n.name,note:{lane:n.lane,body:n.body,pinned:!n.pinned,ink:n.ink}},snapshot.revision,()=>{})}><Pin fill={n.pinned?'currentColor':'none'}/></Button><Button type="button" size="icon-xs" variant="ghost" aria-label={`Show ${n.name} on canvas`} title="Show on canvas" disabled={busy} onClick={()=>reveal(n.id)}><ArrowUpRight/></Button></div>
      </Card>)}</div></section>;})}</div>
      <div className="flex flex-wrap items-center justify-between gap-2"><NativeSelect aria-label="Use existing card" value="" disabled={busy || !others.length} className="max-w-72" onChange={e=>edit(e.target.value)}><NativeSelectOption value="">Use existing canvas card…</NativeSelectOption>{others.map(n=><NativeSelectOption key={n.id} value={n.id}>{n.props.name}</NativeSelectOption>)}</NativeSelect><Button type="button" size="sm" variant="outline" disabled={!notes.length} onClick={()=>void copy()}>Copy workshop as Markdown</Button></div>
    </>}
    {message && <p role="status" className="text-xs">{message}</p>}{error && <p role="alert" className="text-xs text-destructive">{error}</p>}
  </DialogContent></Dialog>;
}
