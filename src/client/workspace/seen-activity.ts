import { useLayoutEffect, useRef } from 'react';
import type { AgentActivity, AgentState } from '../../shared/desktop-api';

const attentionStates = new Set<AgentState>(['done', 'blocked', 'error', 'exited']);
type VisibleActivity = { state?: AgentState; question: boolean };

export function useSeenActivity(activities: ReadonlyMap<string, AgentActivity>, activeTask: string | undefined) {
  const seen = useRef(new Map<string, VisibleActivity>());
  const next = new Map<string, VisibleActivity>();
  const visible = new Map<string, VisibleActivity>();
  for (const [taskId, activity] of activities) {
    const previous = seen.current.get(taskId);
    const viewing = taskId === activeTask;
    const stateSeen = attentionStates.has(activity.state) && (viewing || previous?.state === activity.state);
    const questionSeen = activity.question && (viewing || previous?.question === true);
    if (stateSeen || questionSeen) next.set(taskId, { state: stateSeen ? activity.state : undefined, question: questionSeen });
    const state = stateSeen ? undefined : activity.state;
    const question = activity.question && !questionSeen;
    if (state || question) visible.set(taskId, { state, question });
  }
  useLayoutEffect(() => { seen.current = next; });
  return visible;
}
