import { memo, useEffect, useMemo, useRef, type ComponentType, type ReactNode } from 'react';
import Markdown, { type Components, type ExtraProps } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { MermaidDiagram } from './mermaid-diagram';
import { SortableMarkdownTable } from './sortable-markdown-table';
import type { OnReviewTarget, ReviewTarget } from './review';

type BlockRenderer = ComponentType<{ source: string }>;
const builtInBlocks = new Map<string, BlockRenderer>([['mermaid', MermaidDiagram]]);

function WideBlock({ children }: { children: ReactNode }) {
  return <div className="markdown-wide">{children}</div>;
}

function anchor(node: ExtraProps['node']) {
  return { 'data-review-start': node?.position?.start.offset, 'data-review-end': node?.position?.end.offset };
}

const block = (node: Node | null) => (node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>('[data-review-start]');

function reviewSelection(host: HTMLElement, onTarget: OnReviewTarget, clicked?: EventTarget) {
  const selection = window.getSelection();
  const range = selection && !selection.isCollapsed && selection.rangeCount ? selection.getRangeAt(0) : null;
  const start = block(range?.startContainer ?? (clicked instanceof Node ? clicked : null));
  const end = range ? block(range.endContainer) : start;
  if (!start || !end || !host.contains(start) || !host.contains(end)) { onTarget(undefined); return; }
  const first = Number(start.dataset.reviewStart);
  const last = Number(end.dataset.reviewEnd);
  const quote = (range?.toString() ?? start.innerText).trim();
  const captured = range?.cloneRange();
  const anchor = () => start.isConnected ? captured?.getClientRects()[0] ?? start.getBoundingClientRect() : undefined;
  onTarget(quote && last > first ? { start: first, end: last, quote } : undefined, anchor);
}

function previewComponents(codeBlockRenderers?: ReadonlyMap<string, BlockRenderer>): Components {
  return {
    a: ({ children }) => <span>{children}</span>,
    img: ({ alt }) => alt ? <span>{alt}</span> : null,
    h1: ({ node, ...props }) => <h1 {...props} {...anchor(node)} />,
    h2: ({ node, ...props }) => <h2 {...props} {...anchor(node)} />,
    h3: ({ node, ...props }) => <h3 {...props} {...anchor(node)} />,
    h4: ({ node, ...props }) => <h4 {...props} {...anchor(node)} />,
    h5: ({ node, ...props }) => <h5 {...props} {...anchor(node)} />,
    h6: ({ node, ...props }) => <h6 {...props} {...anchor(node)} />,
    p: ({ node, ...props }) => <p {...props} {...anchor(node)} />,
    li: ({ node, ...props }) => <li {...props} {...anchor(node)} />,
    tr: ({ node, ...props }) => <tr {...props} {...anchor(node)} />,
    table: ({ node: _node, ...props }) => <WideBlock><SortableMarkdownTable {...props} /></WideBlock>,
    pre: ({ node, children }) => {
      const code = node?.children[0];
      if (code?.type === 'element' && code.tagName === 'code') {
        const classes = code.properties.className;
        const language = Array.isArray(classes) ? classes.find((name): name is string => typeof name === 'string' && name.startsWith('language-'))?.slice(9) : undefined;
        const Renderer = language && (codeBlockRenderers?.get(language) ?? builtInBlocks.get(language));
        if (Renderer) {
          const source = code.children.map((child) => child.type === 'text' ? child.value : '').join('');
          return <WideBlock><Renderer source={source} /></WideBlock>;
        }
      }
      return <pre {...anchor(node)}>{children}</pre>;
    },
  };
}

export const MarkdownPreview = memo(function MarkdownPreview({ text, label, codeBlockRenderers, onReviewTarget, markedTargets }: {
  text: string;
  label: string;
  codeBlockRenderers?: ReadonlyMap<string, BlockRenderer>;
  onReviewTarget?: OnReviewTarget;
  markedTargets?: readonly ReviewTarget[];
}) {
  const host = useRef<HTMLElement>(null);
  const components = useMemo(() => previewComponents(codeBlockRenderers), [codeBlockRenderers]);
  useEffect(() => {
    for (const node of host.current?.querySelectorAll<HTMLElement>('[data-review-start]') ?? []) {
      const start = Number(node.dataset.reviewStart);
      const end = Number(node.dataset.reviewEnd);
      node.classList.toggle('review-mark', markedTargets?.some((target) => start >= target.start && end <= target.end) ?? false);
    }
  }, [markedTargets, components, text]);
  return <article ref={host} aria-label={label} className="markdown-preview p-5" tabIndex={onReviewTarget ? 0 : undefined}
    onMouseUp={onReviewTarget && ((event) => { if (event.button === 0 && !(event.target instanceof Element && event.target.closest('button'))) reviewSelection(event.currentTarget, onReviewTarget, event.target); })}
    onKeyUp={onReviewTarget && ((event) => { if (event.shiftKey && /^(Arrow|Home|End)/.test(event.key)) reviewSelection(event.currentTarget, onReviewTarget); })}>
    <Markdown skipHtml remarkPlugins={[remarkGfm]} components={components}>{text}</Markdown>
  </article>;
});
