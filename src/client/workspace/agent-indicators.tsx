import { Circle, CircleAlert, CircleCheck, CircleDashed, CircleQuestionMark, CircleX, LoaderCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { AgentActivity, AgentState, SessionActivity } from '../../shared/desktop-api';
import { screenTabKey } from '../../shared/screen-tabs';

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

const markers = {
  working: [LoaderCircle, 'Agent working'],
  done: [CircleCheck, 'Turn complete'],
  question: [CircleQuestionMark, 'Question awaiting an answer'],
  blocked: [CircleQuestionMark, 'Agent needs input'],
  error: [CircleAlert, 'Agent error'],
  idle: [Circle, 'Agent idle'],
  unknown: [CircleDashed, 'Agent status unknown'],
  exited: [CircleX, 'Agent exited'],
} satisfies Record<AgentState | 'question', [typeof Circle, string]>;
type Marker = keyof typeof markers;
const markerOrder = Object.keys(markers) as Marker[];

export function AgentIndicators({ activities, hideRedundantIdle = false }: { activities: readonly AgentActivity[]; hideRedundantIdle?: boolean }) {
  const markersPresent = new Set<Marker>(activities.map(({ state }) => state));
  if (activities.some(({ question }) => question)) {
    markersPresent.delete('blocked');
    markersPresent.add('question');
  }
  if (hideRedundantIdle && markersPresent.size > 1) markersPresent.delete('idle');
  return <span className="inline-flex shrink-0 items-center gap-1.5">
    {markerOrder.filter((marker) => markersPresent.has(marker)).map((marker) => {
      const [Icon, label] = markers[marker];
      return <span key={marker} className={marker === 'question' ? 'agent-question-icon inline-flex items-center' : 'inline-flex items-center'} title={label}>
        <Icon aria-hidden="true" className={`agent-marker size-3 shrink-0 ${marker === 'working' ? 'motion-safe:animate-spin' : ''}`} data-state={marker === 'question' ? 'blocked' : marker} />
        <span className="sr-only">{label}</span>
      </span>;
    })}
  </span>;
}
