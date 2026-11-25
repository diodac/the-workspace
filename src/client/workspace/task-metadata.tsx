import { Button } from '@/ui/shadcn/button';
import { Input } from '@/ui/shadcn/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/shadcn/popover';
import { ChevronDown, ExternalLink, Link2, Plus, Tags, X } from 'lucide-react';
import { useState, type ComponentProps, type ReactNode } from 'react';
import type { TaskSummary } from '../../shared/desktop-api';
import type { JiraLink } from '../../shared/jira-links';
import { displayError } from './display-error';
import { TaskTags } from './task-tags';

function ToolPopover({ label, title, trigger, children, iconOnly = false, align = 'start' }: {
  iconOnly?: boolean; label: string; title: string; trigger: ReactNode; children: ReactNode; align?: 'start' | 'end';
}) {
  return <Popover>
    <PopoverTrigger aria-label={label} title={label} className={`${iconOnly ? 'size-7 justify-center' : 'h-7 gap-1 px-2.5'} inline-flex shrink-0 items-center rounded-md text-[0.8rem] font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-ring aria-expanded:bg-muted aria-expanded:text-foreground [&_svg]:size-3.5`}>
      {trigger}{!iconOnly && <ChevronDown aria-hidden className="size-4 text-muted-foreground" />}
    </PopoverTrigger>
    <PopoverContent unstyled align={align} sideOffset={6} collisionPadding={12} aria-label={title}
      className="z-50 max-h-[var(--radix-popover-content-available-height)] w-80 max-w-[calc(100vw-24px)] space-y-3 overflow-auto rounded-xl border border-border bg-card p-4 text-sm text-card-foreground shadow-lg">
      <h2 className="text-base font-semibold">{title}</h2>{children}
    </PopoverContent>
  </Popover>;
}

export function JiraToolbar({ links }: { links: JiraLink[] }) {
  const [error, setError] = useState('');
  if (!links.length) return null;
  return <ToolPopover align="end" label="Jira links" title="Jira links" trigger={<><Link2 className="size-4" />Jira</>}>
    <nav aria-label="Jira links">{links.map(link => <a key={link.kind} href={link.href}
      className="flex min-h-8 items-center justify-between gap-2 rounded-md px-2 hover:bg-accent" onClick={event => {
        event.preventDefault(); setError(''); void window.workspace.openWebLink(link.href).catch(reason => setError(displayError(reason)));
      }}><span>{link.kind}: <strong>{link.label}</strong></span><ExternalLink className="size-4 text-muted-foreground" /></a>)}</nav>
    {error && <span role="alert">{error}</span>}
  </ToolPopover>;
}

export function TagEditor({ task, rules, update }: { task: TaskSummary; rules: ComponentProps<typeof TaskTags>['rules']; update(action: 'add' | 'remove', tag: string): Promise<void> }) {
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const editable = !task.archived && !task.error;
  async function save(action: 'add' | 'remove', tag: string) {
    setBusy(true); setError('');
    try { await update(action, tag); if (action === 'add') setDraft(''); }
    catch (reason) { setError(displayError(reason)); }
    finally { setBusy(false); }
  }
  return <div role="group" aria-label="Task tags" className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
    {editable && <ToolPopover iconOnly label="Edit tags" title="Task tags" trigger={<Tags aria-hidden />}>
    <div className="flex flex-wrap items-center gap-2">
      {!task.tags.length && <span className="text-muted-foreground">No tags yet.</span>}
      {task.tags.map(tag => <span key={tag} className="inline-flex min-h-6 max-w-full items-center gap-1 rounded-full bg-muted pl-1 pr-1">
        <TaskTags tags={[tag]} rules={rules} /><Button type="button" variant="ghost" size="icon-xs" className="size-5 rounded-full hover:bg-background dark:hover:bg-background" disabled={busy} aria-label={`Remove tag ${tag}`} onClick={() => void save('remove', tag)}><X aria-hidden="true" className="size-4" /></Button>
      </span>)}
    </div>
    <form className="flex gap-2 border-t border-border pt-3" onSubmit={event => { event.preventDefault(); if (draft.trim() && !busy) void save('add', draft.trim()); }}>
      <Input aria-label="New tag" placeholder="New tag or type:value" className="flex-1 rounded-md border-border px-3 text-sm dark:bg-transparent" value={draft} disabled={busy} onChange={event => setDraft(event.target.value)} />
      <Button type="submit" className="rounded-md font-normal" disabled={!draft.trim() || busy}><Plus aria-hidden="true" className="size-4" />Add</Button>
    </form>
    {error && <span role="alert">{error}</span>}
    </ToolPopover>}
    <TaskTags tags={task.tags} rules={rules} />
  </div>;
}
