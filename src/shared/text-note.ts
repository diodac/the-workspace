export function formatTextNote(source: string, quote: string, comment?: string): string {
  const note = `[Text note]\n${JSON.stringify({ source, quote }, null, 2)}`;
  return comment ? `${note}\n${comment}` : note;
}
