import { Pin } from 'lucide-react';
import type { ComponentProps } from 'react';
import type { SessionActivity, TaskSummary } from '../../shared/desktop-api';
import { AgentIndicators } from './agent-indicators';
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
  return state === 'exited' ? 0 : 1;
}

export function DashboardCard({task, rules, agents, pinned, togglePin, open}: Props) {
  const reported = agents?.reduce<SessionActivity | undefined>((best, agent) => agent.session.kind === 'pi-session'
    && (!best || priority(agent.activity) >= priority(best.activity)) ? agent : best, undefined);
  return <li className="task-card-slot relative min-w-0">
    <button title={task.id} className="task-card h-full" onClick={open}>
      <span className="block px-4 pt-4 pb-2 pr-12 text-sm font-semibold [overflow-wrap:anywhere]">{task.title || task.id}</span>
      {!!task.tags.length && <span className="task-card-tags"><TaskTags tags={task.tags} rules={rules} /></span>}
      {reported && <span className="mt-auto flex w-full min-w-0 items-center gap-2 rounded-b-xl border-t border-border bg-muted/30 px-4 py-3">
        <AgentIndicators activities={[reported.activity]} />
        <span className="text-xs font-medium">Pi <code className="rounded bg-muted px-1.5 py-0.5" title="Herdr terminal ID">{reported.address}</code> <span className="font-normal text-muted-foreground">· {reported.activity.state === 'exited' ? 'Session ended' : reported.activity.state === 'unknown' ? 'Session unconfirmed' : 'Live session'}</span></span>
      </span>}
    </button>
    <button className="pin-task" data-pinned={pinned} aria-label={`${pinned ? 'Unpin' : 'Pin'} task: ${task.title || task.id}`} onClick={togglePin}>
      <Pin aria-hidden="true" className="size-3.5" fill={pinned ? 'currentColor' : 'none'} />
    </button>
  </li>;
}
