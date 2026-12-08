import { useLayoutEffect, type RefObject } from 'react';
import { fileFindLimit, type FileFindRequest } from './file-find';

const inline = new Set(['A', 'BUTTON', 'CODE', 'DEL', 'EM', 'IMG', 'INPUT', 'SPAN', 'STRONG', 'SUB', 'SUP']);
const allName = 'workspace-file-find';
const activeName = 'workspace-file-find-active';

function findRanges(article: HTMLElement, query: string) {
  const pattern = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/gu, '\\s+');
  const expression = new RegExp(pattern, 'giu');
  const ranges: Range[] = [];
  let parts: { node: Text; start: number; end: number }[] = [];
  let length = 0;

  function flush() {
    let first = 0;
    let last = 0;
    for (const match of parts.map(({ node }) => node.data).join('').matchAll(expression)) {
      const start = match.index;
      const end = start + match[0].length;
      while (parts[first].end <= start) first++;
      while (parts[last].end < end) last++;
      const range = article.ownerDocument.createRange();
      range.setStart(parts[first].node, start - parts[first].start);
      range.setEnd(parts[last].node, end - parts[last].start);
      ranges.push(range);
      if (ranges.length > fileFindLimit) break;
    }
    parts = [];
    length = 0;
  }

  function visit(node: Node) {
    if (ranges.length > fileFindLimit) return;
    if (node instanceof Text && node.length) {
      parts.push({ node, start: length, end: length + node.length });
      length += node.length;
    } else if (node instanceof HTMLElement && !node.matches('[hidden], [aria-hidden="true"], [role="status"]')) {
      // Match across inline formatting, but not between blocks, cells, or hard line breaks.
      const boundary = !inline.has(node.tagName);
      if (boundary) flush();
      for (let child = node.firstChild; child; child = child.nextSibling) visit(child);
      if (boundary && ranges.length <= fileFindLimit) flush();
    }
  }

  visit(article);
  return ranges;
}

function addHighlight(name: string, ranges: Range[], priority: number) {
  const registry = CSS.highlights;
  const group = registry.get(name) ?? new Highlight();
  group.priority = priority;
  for (const range of ranges) group.add(range);
  if (!registry.has(name)) registry.set(name, group);
  return () => {
    for (const range of ranges) group.delete(range);
    if (!group.size) registry.delete(name);
  };
}

function reveal(viewport: HTMLElement, article: HTMLElement, range: Range) {
  const rect = range.getBoundingClientRect();
  const pane = viewport.getBoundingClientRect();
  if (pane.height && (rect.top < pane.top || rect.bottom > pane.bottom)) {
    viewport.scrollTop += (rect.top + rect.bottom - pane.top - pane.bottom) / 2;
  }
  const wide = range.startContainer.parentElement?.closest<HTMLElement>('.markdown-wide, pre');
  if (wide && article.contains(wide) && wide.scrollWidth > wide.clientWidth) {
    const area = wide.getBoundingClientRect();
    if (rect.left < area.left || rect.right > area.left + wide.clientWidth) {
      wide.scrollLeft += (rect.left + rect.right) / 2 - area.left - wide.clientWidth / 2;
    }
  }
}

export function useMarkdownFileFind(viewport: RefObject<HTMLDivElement | null>, request?: FileFindRequest) {
  const { query, report } = request ?? {};
  useLayoutEffect(() => {
    const host = viewport.current;
    const article = host?.querySelector<HTMLElement>('article.markdown-preview');
    if (!host || !article || !query || !report) return;
    let clear: (() => void) | undefined;
    const refresh = () => {
      clear?.();
      const ranges = findRanges(article, query);
      const clearAll = ranges.length ? addHighlight(allName, ranges.slice(0, fileFindLimit), 0) : undefined;
      let clearActive: (() => void) | undefined;
      let live = true;
      clear = () => { live = false; clearActive?.(); clearAll?.(); };
      report({ total: ranges.length, select(index) {
        const range = ranges[index];
        if (!live || !range || !article.contains(range.startContainer)) return;
        clearActive?.();
        clearActive = addHighlight(activeName, [range], 1);
        reveal(host, article, range);
      } });
    };
    refresh();
    // Disk edits, asynchronous diagram fallbacks, and sorted tables can change the rendered text.
    const observer = new MutationObserver(refresh);
    observer.observe(article, { childList: true, characterData: true, subtree: true });
    return () => { observer.disconnect(); clear?.(); report(undefined); };
  }, [viewport, query, report]);
}
