import type { PatchRequest } from './git-changes';

export function patchRows(patch: string) {
  let offset = 0, old = 0, next = 0, hunk = false;
  return patch.split('\n').map((text, index) => {
    const start = offset; offset += text.length + 1;
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    let before: number | undefined, after: number | undefined;
    if (header) { old = Number(header[1]); next = Number(header[2]); hunk = true; }
    else if (hunk) {
      if (text.startsWith(' ') || text.startsWith('-')) before = old++;
      if (text.startsWith(' ') || text.startsWith('+')) after = next++;
    }
    return { start, text, index, before, after };
  });
}
export function patchReview(request: PatchRequest, patch: string, start: number, end: number, rendered = false, side?: 'before' | 'after') {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end > patch.length || start >= end || end - start > 32_768) return;
  const rows = patchRows(patch).filter(r => r.start < end && r.start + r.text.length >= start);
  if (!rows.length || (rendered && rows.some(r => r.before === undefined && r.after === undefined))) return;
  const range = (numbers: number[]) => numbers.length && (numbers[0] === numbers.at(-1) ? `${numbers[0]}` : `${numbers[0]}–${numbers.at(-1)}`);
  const old = side !== 'after' && range(rows.flatMap(r => r.before ?? [])), next = side !== 'before' && range(rows.flatMap(r => r.after ?? []));
  const location = [old && `old ${old}`, next && `new ${next}`].filter(Boolean).join(', ') || `patch ${range(rows.map(r => r.index + 1))}`;
  const source = { label: `${request.repo}/${request.path} [${request.side === 'index' ? 'staged' : 'working tree'}]`, text: patch };
  const raw = patch.slice(start, end);
  const quote = rendered && side ? rows.filter(r => r[side] !== undefined).map(r =>
    patch.slice(Math.max(start, r.start + 1), Math.min(end, r.start + r.text.length))).join('\n') : rendered ? raw.replace(/\n[ +\-]/g, '\n') : raw;
  return { source, target: { start, end, quote, location } };
}
