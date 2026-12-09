import { useId } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { MarkdownPreview } from '../ui/markdown-preview';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/shadcn/tabs';
import { Textarea } from '../ui/shadcn/textarea';

export function CanvasDescriptionField({ value, onChange }: { value: string; onChange(value: string): void }) {
  const id = useId();
  return <Tabs defaultValue="write" className="min-w-0 gap-1">
    <div className="flex items-center justify-between gap-2 text-xs">
      <label htmlFor={id}>Description (optional)</label>
      <TabsList aria-label="Description mode" className="group-data-[orientation=horizontal]/tabs:h-7">
        <TabsTrigger value="write" className="text-xs">Write</TabsTrigger>
        <TabsTrigger value="preview" className="text-xs">Preview</TabsTrigger>
      </TabsList>
    </div>
    <TabsContent value="write" tabIndex={-1}>
      <Textarea id={id} rows={2} placeholder="Supports Markdown" value={value} onChange={event => onChange(event.target.value)} />
    </TabsContent>
    <TabsContent value="preview" className="min-h-16 max-h-48 overflow-auto rounded-lg border border-input px-2.5 py-2">
      {value.trim() ? <MarkdownPreview text={value} label="Description preview" compact />
        : <p className="text-xs text-muted-foreground">No description yet.</p>}
    </TabsContent>
  </Tabs>;
}

// A tooltip stays noninteractive and must not fetch resources on hover.
const tooltipComponents: Components = {
  a: ({ children }) => <span className="underline underline-offset-2">{children}</span>,
  img: ({ alt }) => alt ? <span>{alt}</span> : null,
};

export function CanvasDescriptionTooltipBody({ text }: { text: string }) {
  return <div className="canvas-description-markdown max-h-[min(14rem,calc(var(--radix-tooltip-content-available-height)_-_1rem))] overflow-auto [overflow-wrap:anywhere]">
    <Markdown skipHtml remarkPlugins={[remarkGfm]} components={tooltipComponents}>{text}</Markdown>
  </div>;
}
