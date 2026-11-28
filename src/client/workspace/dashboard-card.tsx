import { Pin } from 'lucide-react';
import type { ComponentProps } from 'react';
import type { SessionActivity, TaskSummary } from '../../shared/desktop-api';
import { Button } from '../ui/shadcn/button';
import { Card } from '../ui/shadcn/card';
import { SignalIndicators } from '../ui/signal-indicators';
import { agentSignals } from './agent-activity';
import { TaskTags } from './task-tags';

type Props = {
  task: TaskSummary; rules: ComponentProps<typeof TaskTags>['rules'];
  agents?: readonly SessionActivity[];
  pinned: boolean; togglePin(): void; open(): void;
};

function priority({ question, state }: SessionActivity['activity']) {
  if (question) return 4;
  if (state === 'working' || state === 'blocked' || state === 'error') return 3;
  if (state === 'done') return 2;
  return state === 'exited' ? -1 : state === 'sleeping' ? 0 : 1;
}

export function DashboardCard({task, rules, agents, pinned, togglePin, open}: Props) {
  const reported = agents?.reduce<SessionActivity | undefined>((best, agent) => agent.session.kind === 'pi-session'
    && (!best || priority(agent.activity) >= priority(best.activity)) ? agent : best, undefined);
  return <li className="task-card-slot relative min-w-0">
    <Card className="task-card h-full min-h-32 min-w-0 gap-0 overflow-visible border border-border py-0 shadow-sm ring-0 has-[.task-card-open:hover]:bg-accent">
      {/* Keep the full card content in one native button, with Pin as its sibling. */}
      <Button type="button" variant="ghost" title={task.id} onClick={open}
        className="task-card-open h-auto w-full min-w-0 flex-1 flex-col items-stretch justify-start gap-0 rounded-[inherit] border-0 p-0 text-left font-normal whitespace-normal hover:bg-transparent focus-visible:ring-0 active:not-aria-[haspopup]:translate-y-0 dark:hover:bg-transparent">
        <span className="block px-4 pt-4 pb-2 pr-12 text-sm font-semibold [overflow-wrap:anywhere]">{task.title || task.id}</span>
        {!!task.tags.length && <span className="flex w-full min-w-0 flex-wrap gap-2 px-4 pt-1 pb-3"><TaskTags tags={task.tags} rules={rules} /></span>}
        {reported && <span className="mt-auto flex w-full min-w-0 items-center gap-2 rounded-b-xl border-t border-border bg-muted/30 px-4 py-3">
          <SignalIndicators signals={agentSignals(reported.activity)} />
          <span className="text-xs font-medium">Pi {reported.activity.state !== 'sleeping' && <code className="rounded bg-muted px-1.5 py-0.5" title="Herdr terminal ID">{reported.address}</code>} <span className="font-normal text-muted-foreground">· {reported.activity.state === 'sleeping' ? 'Sleeping session' : reported.activity.state === 'exited' ? 'Session ended' : reported.activity.state === 'unknown' ? 'Session unconfirmed' : 'Live session'}</span></span>
        </span>}
      </Button>
      <Button type="button" variant="compact-ghost" size="icon-sm"
        className="pin-task rounded hover:bg-muted" data-pinned={pinned} aria-label={`${pinned ? 'Unpin' : 'Pin'} task: ${task.title || task.id}`} onClick={togglePin}>
        <Pin aria-hidden="true" className="size-3.5" fill={pinned ? 'currentColor' : 'none'} />
      </Button>
    </Card>
  </li>;
}
