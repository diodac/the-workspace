import type { AgentActivity } from '../../shared/desktop-api';

export function trackCompletedTurn() {
  let working = false;
  return (activity: AgentActivity, live: boolean): boolean => {
    if (activity.state === 'working') working = true;
    else if (activity.state !== 'blocked') {
      const completed = working && live && activity.state === 'done';
      working = false;
      return completed;
    }
    return false;
  };
}
