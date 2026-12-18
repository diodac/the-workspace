// A task named journal uses journal.md for its briefing.
export function journalFileName(taskId: string) {
  return taskId.toLowerCase() === 'journal' ? 'task-journal.md' : 'journal.md';
}
