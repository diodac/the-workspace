const pad = (value: number) => String(value).padStart(2, '0');

export function localDateTimeFields(timestamp: number) {
  const date = new Date(timestamp);
  const day = `${String(date.getFullYear()).padStart(4, '0')}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return { date: day, time: `${pad(date.getHours())}:${pad(date.getMinutes())}` };
}

export function parseLocalDateTime(date: string, time: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return;
  const timestamp = new Date(`${date}T${time}`).getTime();
  if (!Number.isFinite(timestamp)) return;
  const local = localDateTimeFields(timestamp);
  // Reject nonexistent calendar dates and wall-clock times skipped by DST.
  if (local.date === date && local.time === time) return timestamp;
}

export function formatLocalDateTime(timestamp: number | null): string {
  if (timestamp === null) return '—';
  const date = new Date(timestamp);
  const { date: day, time } = localDateTimeFields(timestamp);
  return `${day} ${time}:${pad(date.getSeconds())}`;
}
