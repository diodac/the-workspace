import { useEffect, useState } from 'react';
import type { AgentActivity, AgentState } from '../../shared/desktop-api';

const noActivities: ReadonlyMap<string, AgentActivity> = new Map();

export function useAgentActivity(root: string | undefined): ReadonlyMap<string, AgentActivity> {
  const [snapshot, setSnapshot] = useState<{ root: string; activities: ReadonlyMap<string, AgentActivity> }>();
  useEffect(() => {
    if (!root) return;
    let generation = 0;
    const refresh = () => {
      const current = ++generation;
      void window.workspace.getAgentActivity(root).then((items) => {
        if (current === generation) setSnapshot({ root, activities: new Map(items.map(({ taskId, activity }) => [taskId, activity])) });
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

const stateLabel: Record<AgentState, string> = {
  unknown: 'Agent status unknown',
  idle: 'Agent idle',
  working: 'Agent working',
  done: 'Turn complete',
  blocked: 'Agent needs input',
  error: 'Agent error',
  exited: 'Agent exited',
};

export function AgentIndicators({ activity, compact = false }: { activity: { state?: AgentState; question: boolean }; compact?: boolean }) {
  return (
    <span className={`inline-flex shrink-0 items-center ${compact ? 'gap-1.5' : 'gap-2'}`} aria-label="Agent activity">
      {activity.state && <span className={compact ? 'inline-flex items-center' : 'task-tag inline-flex items-center gap-1.5'} title={stateLabel[activity.state]}>
        <span aria-hidden="true" className="agent-state-dot" data-state={activity.state} />
        <span className={compact ? 'sr-only' : undefined}>{stateLabel[activity.state]}</span>
      </span>}
      {activity.question && <span className={compact ? 'agent-question-icon' : 'task-tag font-semibold'} title="Question awaiting an answer">
        {compact ? <><span aria-hidden="true">?</span><span className="sr-only">Question awaiting an answer</span></> : 'Question awaiting an answer'}
      </span>}
    </span>
  );
}
