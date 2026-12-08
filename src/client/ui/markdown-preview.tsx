import { memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type ComponentType, type ReactNode } from 'react';
import { ClipboardList, ClipboardType } from 'lucide-react';
import Markdown, { defaultUrlTransform, type Components, type ExtraProps } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { webUrl } from '../../shared/web-url';
import { parseWorkspaceNavigationLink } from '../../shared/workspace-links';
import { WorkspaceLinkNavigation } from '../workspace-link-navigation';
import { BrowserLinkNavigation, type FollowBrowserLink } from '../browser-link-navigation';
import { markdownClipboardHtml } from './markdown-clipboard';
import { MermaidDiagram } from './mermaid-diagram';
import { Button } from './shadcn/button';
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
  if (!range && clicked instanceof Element && clicked.closest('a[href]')) { onTarget(undefined); return; }
  const start = block(range?.startContainer ?? (clicked instanceof Node ? clicked : null));
  const end = range ? block(range.endContainer) : start;
  if (!start || !end || !host.contains(start) || !host.contains(end)) { onTarget(undefined); return; }
  const first = Number(start.dataset.reviewStart);
  const last = Number(end.dataset.reviewEnd);
  const quote = (range?.toString() ?? start.innerText).trim();
  const captured = range?.cloneRange();
  const anchor = () => start.isConnected ? captured?.getClientRects()[0] ?? start.getBoundingClientRect() : undefined;
  onTarget(quote && last > first ? { start: first, end: last, quote, kind: range ? undefined : 'block' } : undefined, anchor);
}

function previewComponents(openLink: (href: string) => void, followBrowserLink: FollowBrowserLink | undefined,
  codeBlockRenderers?: ReadonlyMap<string, BlockRenderer>): Components {
  return {
    a: ({ href, title, children }) => {
      const internal = parseWorkspaceNavigationLink(href);
      const destination = internal ? href : webUrl(href)?.href;
      if (!destination) return <span>{children}</span>;
      return <a href={destination} title={title} draggable={false} className="underline underline-offset-2 hover:text-muted-foreground"
        onAuxClick={(event) => event.preventDefault()} onClick={(event) => {
          event.preventDefault();
          if (internal && !event.isTrusted) return;
          const selection = window.getSelection();
          if (event.detail && selection && !selection.isCollapsed && selection.containsNode(event.currentTarget, true)) return;
          if (!internal && followBrowserLink?.(event.nativeEvent, event.currentTarget, destination)) return;
          openLink(destination);
        }}>{children}</a>;
    },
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

export const MarkdownPreview = memo(function MarkdownPreview({ text, label, copyMarkdown, codeBlockRenderers, onReviewTarget, markedTargets, activeBlock, compact, toolbarEnd, focusable }: {
  text: string;
  label: string;
  copyMarkdown?: boolean;
  compact?: boolean;
  focusable?: boolean;
  toolbarEnd?: ReactNode;
  codeBlockRenderers?: ReadonlyMap<string, BlockRenderer>;
  onReviewTarget?: OnReviewTarget;
  markedTargets?: readonly ReviewTarget[];
  activeBlock?: ReviewTarget;
}) {
  const host = useRef<HTMLElement>(null);
  const [copyStatus, setCopyStatus] = useState('');
  const [linkError, setLinkError] = useState('');
  const openWorkspaceLink = useContext(WorkspaceLinkNavigation);
  const followBrowserLink = useContext(BrowserLinkNavigation);
  const components = useMemo(() => previewComponents((href) => {
    setLinkError('');
    if (parseWorkspaceNavigationLink(href)) {
      void openWorkspaceLink?.(href).catch((error: unknown) => setLinkError(error instanceof Error ? error.message : 'Could not open Workspace link.'));
    } else {
      void window.workspace.openWebLink(href).catch(() => setLinkError('Could not open link in the browser.'));
    }
  }, followBrowserLink, codeBlockRenderers), [codeBlockRenderers, openWorkspaceLink, followBrowserLink]);

  function copySelection(event: ClipboardEvent<HTMLElement>) {
    const article = event.currentTarget;
    const selection = article.ownerDocument.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount || event.defaultPrevented) return;
    const range = selection.getRangeAt(0);
    if (!article.contains(range.commonAncestorContainer)) return;
    event.clipboardData.setData('text/html', markdownClipboardHtml(article, range));
    event.clipboardData.setData('text/plain', selection.toString());
    event.preventDefault();
  }

  async function copyFormatted() {
    const article = host.current;
    if (!article) return;
    try {
      const range = article.ownerDocument.createRange();
      range.selectNodeContents(article);
      await navigator.clipboard.write([new ClipboardItem({
        'text/html': new Blob([markdownClipboardHtml(article, range)], { type: 'text/html' }),
        'text/plain': new Blob([article.innerText], { type: 'text/plain' }),
      })]);
      setCopyStatus('Formatted response copied.');
    } catch { setCopyStatus('Could not copy formatted response.'); }
  }

  async function copySource() {
    try {
      await navigator.clipboard.writeText(text);
      setCopyStatus('Markdown copied.');
    } catch { setCopyStatus('Could not copy Markdown.'); }
  }
  useEffect(() => {
    for (const node of host.current?.querySelectorAll<HTMLElement>('[data-review-start]') ?? []) {
      const start = Number(node.dataset.reviewStart);
      const end = Number(node.dataset.reviewEnd);
      node.classList.toggle('review-mark', markedTargets?.some((target) => start >= target.start && end <= target.end) ?? false);
    }
  }, [markedTargets, components, text]);
  useLayoutEffect(() => {
    if (!activeBlock) return;
    const node = host.current?.querySelector(`[data-review-start="${activeBlock.start}"][data-review-end="${activeBlock.end}"]`);
    node?.setAttribute('data-review-active', '');
    return () => node?.removeAttribute('data-review-active');
  }, [activeBlock, components, text]);
  return <>
    {copyMarkdown && <div className={toolbarEnd
      ? 'sticky top-0 z-10 flex flex-wrap items-center gap-2 border-b border-border bg-background px-2 py-1'
      : 'flex flex-wrap items-center gap-2 px-5 pt-3'}>
      <Button type="button" variant="compact-outline" size="status" title="Copy the full response with formatting and links" className="h-[26px] rounded-md px-2.5 text-muted-foreground hover:text-accent-foreground" onClick={() => void copyFormatted()}><ClipboardType aria-hidden="true" className="size-3.5" />Copy formatted</Button>
      <Button type="button" variant="compact-outline" size="status" className="h-[26px] rounded-md px-2.5 text-muted-foreground hover:text-accent-foreground" onClick={() => void copySource()}><ClipboardList aria-hidden="true" className="size-3.5" />Copy Markdown</Button>
      <span role="status" className="text-xs text-muted-foreground">{copyStatus}</span>
      {toolbarEnd}
    </div>}
    {linkError && <p role="alert" className="px-5 pt-3 text-sm">{linkError}</p>}
    <article ref={host} aria-label={label} className={compact ? 'markdown-preview history-markdown' : 'markdown-preview p-5'}
      data-review-enabled={onReviewTarget ? '' : undefined} tabIndex={onReviewTarget || focusable ? 0 : undefined}
      onCopy={copyMarkdown ? copySelection : undefined}
      onMouseUp={onReviewTarget && ((event) => { if (event.button === 0 && !(event.target instanceof Element && event.target.closest('button'))) reviewSelection(event.currentTarget, onReviewTarget, event.target); })}
      onKeyUp={onReviewTarget && ((event) => { if (event.shiftKey && /^(Arrow|Home|End)/.test(event.key)) reviewSelection(event.currentTarget, onReviewTarget); })}>
      <Markdown skipHtml remarkPlugins={[remarkGfm]} components={components}
        urlTransform={(href, key) => openWorkspaceLink && key === 'href' && parseWorkspaceNavigationLink(href) ? href : defaultUrlTransform(href)}>{text}</Markdown>
    </article>
  </>;
});
