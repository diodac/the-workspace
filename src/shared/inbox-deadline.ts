const hour = 60 * 60_000;
const fiveMinutes = 5 * 60_000;

export function lastInboxDeadlineThreshold(deadlineAt: number, now: number): number {
  if (now >= deadlineAt) return deadlineAt;
  if (now >= deadlineAt - fiveMinutes) return deadlineAt - fiveMinutes;
  if (now >= deadlineAt - hour) return deadlineAt - hour;
  return -Infinity;
}

export function inboxDeadlinePhase(deadlineAt: number, now: number): {
  tone: 'info' | 'warning' | 'danger'; overdue: boolean; next?: number;
} {
  const remaining = deadlineAt - now;
  if (remaining > hour) return { tone: 'info', overdue: false, next: deadlineAt - hour };
  if (remaining > fiveMinutes) return { tone: 'warning', overdue: false, next: deadlineAt - fiveMinutes };
  if (remaining > 0) return { tone: 'danger', overdue: false, next: deadlineAt };
  return { tone: 'danger', overdue: true };
}
