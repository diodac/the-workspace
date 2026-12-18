import { ChevronRight, Clock3, ExternalLink, Pin } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type ComponentProps } from 'react';
import type { JiraLink } from '../../shared/jira-links';
import { formatLocalDateTime } from '../../shared/local-date-time';
import { Badge } from '../ui/shadcn/badge';
import { Button } from '../ui/shadcn/button';
import { Card } from '../ui/shadcn/card';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/shadcn/popover';
import { SignalIndicators } from '../ui/signal-indicators';
import { screenAgentSignals } from './agent-activity';
import { displayError } from './display-error';
import { TaskTags } from './task-tags';
import { childTitle, type TaskNode } from './task-tree';

type Props = {
  node: TaskNode; rules: ComponentProps<typeof TaskTags>['rules']; now: number;
  revealed: ReadonlySet<string>; togglePreview(id: string): void;
  collapsed: ReadonlySet<string>; toggleBranch(id: string): void;
  searching: boolean; togglePin(id: string): void; open(id: string): void;
};

function JiraTitle({ label, link, index, others }: { label: string; link: JiraLink; index: number; others: JiraLink[] }) {
  const [error, setError] = useState('');
  return <>{label.slice(0, index)}<span className="whitespace-nowrap"><a className="relative z-10 underline decoration-current/40 underline-offset-2 hover:decoration-current"
    href={link.href} title={`${link.kind}: ${link.href}`} onClick={event => {
      event.preventDefault(); setError(''); void window.workspace.openWebLink(link.href).catch(reason => setError(displayError(reason)));
    }}>{label.slice(index, index + link.label.length)}</a>
      {!!others.length && <JiraBadges links={others} secondary />}
    </span>{label.slice(index + link.label.length)}
    {error && <span role="alert" className="block text-xs">{error}</span>}</>;
}

function JiraBadges({ links, secondary = false }: { links: JiraLink[]; secondary?: boolean }) {
  const [error, setError] = useState('');
  const primary = secondary ? undefined : links[0];
  const others = secondary ? links : links.slice(1);
  const badge = (link: JiraLink) => <Badge asChild key={link.kind} variant="outline" className="text-[11px] font-normal text-muted-foreground hover:text-foreground">
    <a href={link.href} aria-label={`${link.kind}: ${link.label}`} title={`${link.kind}: ${link.href}`} onClick={event => {
      event.preventDefault(); setError(''); void window.workspace.openWebLink(link.href).catch(reason => setError(displayError(reason)));
    }}>{link.kind !== 'Task' && `${link.kind}: `}{link.label}<ExternalLink className="size-3" /></a>
  </Badge>;
  return <span className={secondary ? 'relative z-10 ml-1 inline-flex align-middle' : 'flex flex-wrap items-center gap-1 px-4 pb-2'}>
    {primary && badge(primary)}
    {!!others.length && <Popover>
      <PopoverTrigger asChild><Button variant="compact-ghost" size="xs" className="h-4 rounded bg-muted px-1 text-[11px] font-medium text-muted-foreground" aria-label="More Jira links">+{others.length}</Button></PopoverTrigger>
      <PopoverContent className="flex w-auto flex-col items-start gap-2 p-2">{others.map(badge)}</PopoverContent>
    </Popover>}
    {error && <span className="text-xs" role="alert">{error}</span>}
  </span>;
}

function elapsed(now: number, time: number) {
  const minutes = Math.floor((now - time) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h ago`;
  return `${Math.floor(minutes / 1440)} d ago`;
}

function OpenTask({ inline, className, children, ...props }: ComponentProps<typeof Button> & { inline: boolean }) {
  // Keep the Jira anchor outside the button while preserving the full hit area.
  if (inline) return <div className={`relative flex flex-col gap-1 ${className}`}>
    <Button {...props} className="task-card-open absolute inset-0 h-full w-full rounded-none hover:bg-transparent focus-visible:ring-0 dark:hover:bg-transparent" />
    {children}
  </div>;
  return <Button {...props} className={`task-card-open h-auto w-full min-w-0 flex-col items-stretch gap-1 rounded-none border-0 text-left font-normal whitespace-normal hover:bg-transparent focus-visible:ring-0 dark:hover:bg-transparent ${className}`}>
    {children}
  </Button>;
}

function TaskRow(props: Props & { nested?: boolean; parentTitle?: string }) {
  const { node, rules, searching, togglePin, open, nested, now } = props;
  const { collapsed, toggleBranch } = props;
  const showAll = props.revealed.has(node.task.id);
  const { task, agents, pinned, children, color, latest } = node;
  const title = task.title || task.id;
  const label = props.parentTitle ? childTitle(props.parentTitle, title) : title;
  const links = task.jiraLinks ?? [];
  const issue = label.match(/\b[A-Z][A-Z0-9]*-\d+\b/i);
  const inline = links.find(link => link.label.toUpperCase() === issue?.[0].toUpperCase());
  const badges = links.filter(link => link !== inline);
  const tags = node.completed && children.length && !node.attention
    ? task.tags.filter(tag => !/^status:/i.test(tag)) : task.tags;
  const expanded = searching || !collapsed.has(task.id);
  const preview = children.filter((child, index) => index < 4 || child.attention || child.branchPinned);
  const remaining = children.length - preview.length;
  const visible = searching || showAll ? children : preview;
  const working = nested && expanded ? Number(!!agents?.some(agent => agent.activity.state === 'working')) : node.working;
  const waiting = nested && expanded ? agents?.some(({ activity }) => activity.question || activity.state === 'blocked') : node.waiting;
  const tooltip = agents?.map(({ session, address, activity }) =>
    `${session.kind === 'subagent' ? 'Subagent' : 'Pi'} ${address} · ${activity.question ? 'question' : activity.state}`).join('\n');
  return <>
    <div data-tab-color={color} className="task-card-slot relative flex min-w-0 flex-col">
      <OpenTask inline={!!inline} type="button" variant="ghost" aria-label={inline ? label : undefined}
        title={label === title ? task.id : `${title} · ${task.id}`} onClick={() => open(task.id)} className={`pr-10 pl-4 ${nested ? 'py-2' : 'py-3'}`}>
        <span className={`flex items-start gap-2 ${node.completed && !node.attention ? 'text-muted-foreground' : ''}`}>
          <span className={`min-w-0 [overflow-wrap:anywhere] ${nested ? 'text-[0.8125rem] font-medium' : 'text-[0.9375rem] font-semibold leading-5'}`}>{inline ? <JiraTitle label={label} link={inline} index={issue?.index ?? 0} others={badges} /> : label}</span>
          {(!!agents?.length || !!working || waiting) && <span title={tooltip} className="ml-auto flex shrink-0 items-center gap-1 text-xs">
            <SignalIndicators signals={screenAgentSignals(agents ?? []).filter(signal => signal !== 'agent-working' && signal !== 'agent-blocked' && signal !== 'agent-question')} />
            {waiting && <span className="font-semibold text-amber-700 dark:text-amber-300">Waiting</span>}
            {!!working && <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-300">
              <span aria-hidden data-signal="agent-working" className="size-2 rounded-full bg-emerald-500 motion-safe:animate-pulse" />{working > 1 ? `${working} working` : 'Working'}
            </span>}
          </span>}
        </span>
        {!!tags.length && <span className="flex min-w-0 flex-wrap gap-1"><TaskTags compact tags={tags} rules={rules} /></span>}
        {!nested && latest > 0 && <time className="relative inline-flex w-fit items-center gap-1 text-xs text-muted-foreground" dateTime={new Date(latest).toISOString()}
          onClick={inline ? () => open(task.id) : undefined} title={`Latest prompt in group: ${formatLocalDateTime(latest)}`}>
          <Clock3 aria-hidden className="size-3" /><span className="sr-only">Last prompt </span>{elapsed(now, latest)}
        </time>}
      </OpenTask>
      <Button type="button" variant="compact-ghost" size="icon-xs" className="pin-task rounded hover:bg-muted data-[pinned=true]:bg-foreground/10 data-[pinned=true]:text-foreground"
        data-pinned={pinned} aria-label={`${pinned ? 'Unpin' : 'Pin'} task: ${title}`} onClick={() => togglePin(task.id)}>
        <Pin aria-hidden="true" className="size-3.5" fill={pinned ? 'currentColor' : 'none'} />
      </Button>
      {!inline && !!badges.length && <JiraBadges links={badges} />}
    </div>
    {!!children.length && <>
      <Button variant="compact-ghost" size="sm" aria-expanded={expanded} disabled={searching} onClick={() => toggleBranch(task.id)}
        className="w-full justify-start rounded-none border-0 border-t border-foreground/15 px-3 text-xs aria-expanded:bg-muted/60 disabled:opacity-100">
        <ChevronRight className={`size-3.5 ${expanded ? 'rotate-90' : ''}`} />
        {node.descendants} {node.descendants === 1 ? 'subtask' : 'subtasks'}
      </Button>
      {expanded && <>
        <ul className="ml-3 border-l border-border/80">
          {visible.map(child => <li className="border-t border-border/60" key={child.task.id}>
            <TaskRow {...props} nested parentTitle={title} node={child} />
          </li>)}
        </ul>
        {!searching && remaining > 0 && <Button variant="compact-ghost" size="sm" className="w-full rounded-none text-xs"
          aria-expanded={showAll} onClick={() => props.togglePreview(task.id)}>{showAll ? 'Show fewer' : `Show ${remaining} more`}</Button>}
      </>}
    </>}
  </>;
}

export function DashboardCard(props: Props) {
  const slot = useRef<HTMLLIElement>(null);
  useLayoutEffect(() => {
    const item = slot.current!;
    const card = item.firstElementChild!;
    // Span 4px grid tracks plus a 16px gutter. Measure the natural height, not the span.
    const measure = () => { item.style.gridRowEnd = `span ${Math.ceil(card.getBoundingClientRect().height / 4) + 4}`; };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(card);
    return () => observer.disconnect();
  }, []);
  return <li ref={slot} className="min-w-0 self-start">
    <Card data-working={props.node.working > 0} data-waiting={props.node.waiting} className="task-card data-[waiting=true]:border-amber-500/80 data-[waiting=true]:ring-2 data-[waiting=true]:ring-amber-500/20 min-w-0 gap-0 overflow-hidden border border-border py-0 shadow-sm ring-0 has-[.task-card-open:hover]:bg-accent data-[waiting=false]:data-[working=true]:border-emerald-500/70 data-[working=true]:ring-2 data-[waiting=false]:data-[working=true]:ring-emerald-500/15">
      <TaskRow {...props} />
    </Card>
  </li>;
}
