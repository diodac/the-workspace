import { useEffect, useState } from 'react';
import type { AgentActivity, SessionActivity } from '../../shared/desktop-api';
import { screenTabKey } from '../../shared/screen-tabs';
import type { ViewSignal } from '../ui/signal-indicators';

type ActivityByScreen = ReadonlyMap<string, readonly SessionActivity[]>;
const noActivities: ActivityByScreen = new Map();

export function useAgentActivity(root: string | undefined): ActivityByScreen {
  const [snapshot, setSnapshot] = useState<{ root: string; activities: ActivityByScreen }>();
  useEffect(() => {
    if (!root) return;
    let generation = 0;
    const refresh = () => {
      const current = ++generation;
      void window.workspace.getAgentActivity(root).then((items) => {
        if (current !== generation) return;
        const activities = new Map<string, SessionActivity[]>();
        for (const item of items) {
          const key = screenTabKey({ kind: item.context.kind === 'task' ? 'task' : 'general', id: item.context.id });
          const agents = activities.get(key);
          if (agents) agents.push(item);
          else activities.set(key, [item]);
        }
        setSnapshot({ root, activities });
      }).catch(() => {
        if (current === generation) setSnapshot({ root, activities: noActivities });
      });
    };
    const unsubscribe = window.workspace.onAgentActivityChanged(refresh);
    refresh();
    return () => { generation++; unsubscribe(); };
  }, [root]);
  return snapshot && snapshot.root === root ? snapshot.activities : noActivities;
}

export function agentSignals(activity: AgentActivity | undefined): readonly ViewSignal[] {
  if (!activity) return [];
  const { state, question } = activity;
  if (!question) return [`agent-${state}`];
  return state === 'blocked' ? ['agent-question'] : [`agent-${state}`, 'agent-question'];
}

export function screenAgentSignals(agents?: readonly SessionActivity[]): readonly ViewSignal[] {
  if (!agents?.length) return [];
  const running = agents.filter(({ activity }) => activity.state !== 'exited' && activity.state !== 'sleeping');
  const sleeping = agents.filter(({ activity }) => activity.state === 'sleeping');
  const signals = new Set((running.length ? running : sleeping.length ? sleeping : agents).flatMap(({ activity }) => agentSignals(activity)));
  if (signals.has('agent-question')) signals.delete('agent-blocked');
  if (signals.size > 1) signals.delete('agent-idle');
  return [...signals];
}
