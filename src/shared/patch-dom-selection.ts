import { patchRows } from './git-review';

// Only used in browser contexts. Resolve the exact DOM endpoints, not a text search (quotes may repeat).
export function patchDomSelection(host: HTMLElement, patch: string) {
  const selection = host.ownerDocument.getSelection();
  if (!selection?.rangeCount) return;
  const shadow = host.querySelector('diffs-container')?.shadowRoot;
  const bounds = shadow ? selection.getComposedRanges({ shadowRoots: [shadow] })[0] : selection.getRangeAt(0);
  // Chromium can report a collapsed document selection when both endpoints are retargeted to the shadow host.
  if (!bounds || bounds.collapsed) return;
  const range = document.createRange();
  range.setStart(bounds.startContainer, bounds.startOffset); range.setEnd(bounds.endContainer, bounds.endOffset);
  const rows = shadow ? patchRows(patch) : [];
  function point(node: Node, offset: number) {
    const element = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement;
    const row = element?.closest(shadow ? '[data-line][data-line-type]' : 'pre');
    if (!row || (shadow ? row.getRootNode() !== shadow : !(row === host || host.contains(row)))) return;
    const prefix = document.createRange(); prefix.selectNodeContents(row); prefix.setEnd(node, offset);
    const column = prefix.toString().length;
    if (!shadow) return row.textContent === patch ? column : undefined;
    const line = Number(row.getAttribute('data-line')), alt = Number(row.getAttribute('data-alt-line'));
    const type = row.getAttribute('data-line-type');
    const match = rows.find(r => type === 'change-deletion' ? r.before === line && !r.after : type === 'change-addition' ? r.after === line && !r.before :
      (r.after === line && r.before === alt || r.before === line && r.after === alt));
    if (match && column <= match.text.length - 1) return match.start + 1 + column;
  }
  const start = point(range.startContainer, range.startOffset), end = point(range.endContainer, range.endOffset);
  if (start === undefined || end === undefined || start >= end) return;
  const pane = (node: Node) => (node instanceof Element ? node : node.parentElement)?.closest('[data-code]');
  const first = pane(range.startContainer);
  if (first !== pane(range.endContainer)) return;
  const side = first?.hasAttribute('data-deletions') ? 'before' : first?.hasAttribute('data-additions') ? 'after' : undefined;
  return { start, end, side, rect: range.getBoundingClientRect() };
}
