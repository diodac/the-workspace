import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

export function MarkdownPreview({ text, label }: { text: string; label: string }) {
  return <article aria-label={label} className="briefing p-5">
    <Markdown skipHtml remarkPlugins={[remarkGfm]} components={{
      a: ({ children }) => <span>{children}</span>,
      img: ({ alt }) => alt ? <span>{alt}</span> : null,
    }}>{text}</Markdown>
  </article>;
}
