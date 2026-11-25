const minute = 60_000;
export const maxInboxSnooze = 30 * 24 * 60 * minute;
export const inboxSnoozeError = 'Choose a future time within the next 30 days.';

function localMorning(now: number, daysAhead: (day: number) => number) {
  const date = new Date(now);
  date.setDate(date.getDate() + daysAhead(date.getDay()));
  date.setHours(7, 0, 0, 0);
  return date.getTime();
}

export const inboxSnoozeOptions = [
  { label: 'In 30 mins', until: (now: number) => now + 30 * minute },
  { label: 'In 1 hour', until: (now: number) => now + 60 * minute },
  { label: 'In 3 hours', until: (now: number) => now + 180 * minute },
  { label: 'Tomorrow at 07:00', until: (now: number) => localMorning(now, () => 1) },
  { label: 'Monday at 07:00', until: (now: number) => localMorning(now, day => (8 - day) % 7 || 7) },
] as const;

export { localDateTimeFields as localSnoozeFields, parseLocalDateTime as parseLocalSnooze } from './local-date-time';

export function isInboxSnoozeTime(until: number, now: number) {
  return until > now && until <= now + maxInboxSnooze;
}
