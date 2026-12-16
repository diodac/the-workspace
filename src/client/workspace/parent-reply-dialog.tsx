import { Check, Send, TriangleAlert } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { SubagentReply } from '../../shared/desktop-api';
import { formatLocalDateTime } from '../../shared/local-date-time';
import { parsePiResponseLink, type PiResponseRef } from '../../shared/workspace-links';
import { MarkdownPreview } from '../ui/markdown-preview';
import { Button } from '../ui/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/shadcn/dialog';
import { Textarea } from '../ui/shadcn/textarea';
import { displayError } from './display-error';

type Source = { root: string; taskId: string; childId: string };

export function SendPreviewButton({ href, ...source }: Source & { href: string }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const initial = parsePiResponseLink(href);
  if (!initial) return null;
  return <>
    <Button ref={trigger} type="button" variant="compact-outline" size="status" className="h-[26px] rounded-md px-2.5 text-muted-foreground" onClick={() => setOpen(true)}>
      <Send aria-hidden className="size-3.5" />Send to parent…
    </Button>
    {open && <ParentReplyDialog {...source} initial={initial} opener={trigger.current} onClose={() => setOpen(false)} />}
  </>;
}

export function ParentReplyDialog({ root, taskId, childId, initial, opener, onClose }: Source & {
  initial?: PiResponseRef; opener: HTMLElement | null; onClose(): void;
}) {
  const [choices, setChoices] = useState<SubagentReply[]>();
  const [choice, setChoice] = useState<SubagentReply>();
  const [markdown, setMarkdown] = useState<string>();
  const [comment, setComment] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const sessionId = initial?.sessionId, entryId = initial?.entryId;
  useEffect(() => {
    let live = true;
    void window.workspace.subagentReplies(root, taskId, childId).then(items => {
      if (!live) return;
      setChoices(items);
      const selected = entryId ? items.find(item => item.sessionId === sessionId && item.entryId === entryId) : items[0];
      if (entryId && !selected) setError('This reply is no longer among the last 50 completed replies on this branch.');
      setChoice(selected);
    }, reason => { if (live) setError(displayError(reason)); });
    return () => { live = false; };
  }, [root, taskId, childId, sessionId, entryId]);
  useEffect(() => {
    if (!choice) return;
    let live = true;
    const { sessionId, entryId } = choice;
    void window.workspace.subagentReplyPreview(root, taskId, childId, { sessionId, entryId }).then(
      text => { if (live) setMarkdown(text); }, reason => { if (live) setError(displayError(reason)); });
    return () => { live = false; };
  }, [root, taskId, childId, choice]);
  const dismiss = useEffectEvent(onClose);
  useEffect(() => {
    if (!sent) return;
    const timer = setTimeout(() => dismiss(), 1000);
    return () => clearTimeout(timer);
  }, [sent]);
  async function send() {
    if (!choice || !markdown || sending || sent) return;
    setSending(true);
    setError('');
    try {
      await window.workspace.subagentReplies(root, taskId, childId, { sessionId: choice.sessionId, entryId: choice.entryId,
        ...(comment.trim() && { comment: comment.trim() }) });
      setSent(true);
    } catch (reason) { setError(displayError(reason)); }
    finally { setSending(false); }
  }
  return <Dialog open onOpenChange={open => { if (!open && !sending) onClose(); }}>
    <DialogContent appearance="desktop" showCloseButton={false} className="flex h-[min(680px,92vh)] w-[min(920px,94vw)] flex-col overflow-hidden shadow-2xl"
      onCloseAutoFocus={event => { if (opener?.isConnected) { event.preventDefault(); opener.focus({ preventScroll: true }); } }}>
      <header className="flex items-center gap-3 border-b border-border px-5 py-4">
        <Send className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <div className="space-y-1.5"><DialogTitle>Send to parent</DialogTitle>
          <DialogDescription className="text-xs">Share one reply and your comment. Forwarding stays unchanged.</DialogDescription>
        </div>
      </header>
      <div className="grid min-h-0 flex-1 grid-cols-[38%_1fr] grid-rows-1 sm:grid-cols-[30%_1fr]">
        <div role="group" aria-label="Recent replies" className="min-h-0 overflow-y-auto border-r border-border bg-muted/30 p-1 sm:p-2">
          {choices?.map((item, index) => <button key={item.entryId} type="button" disabled={sending || sent} aria-pressed={item === choice}
            ref={button => { if (button && item === choice && !markdown) button.scrollIntoView({ block: 'nearest' }); }}
            className="mb-1 block w-full rounded-md border border-transparent p-2.5 text-left text-xs hover:bg-accent focus-visible:outline-ring aria-pressed:border-primary/35 aria-pressed:bg-primary/10"
            onClick={() => { if (choice !== item) { setMarkdown(undefined); setError(''); setChoice(item); } }}>
            <span className="mb-1 flex flex-wrap items-center justify-between gap-1 text-[11px] text-muted-foreground">
              {item.timestamp ? formatLocalDateTime(Date.parse(item.timestamp)) : `Reply ${choices.length - index}`}
              {index === 0 && <span className="font-medium text-foreground">Latest</span>}
            </span>
            <span className="line-clamp-3 leading-relaxed [overflow-wrap:anywhere]">{item.label.replace(/^#+\s+/, '')}</span>
          </button>)}
        </div>
        <div key={choice?.entryId} className="min-h-0 min-w-0 overflow-auto p-3 sm:p-5" tabIndex={0}>
          {markdown ? <MarkdownPreview text={markdown} label="Reply preview" compact /> : !error && <p role="status" className="text-sm text-muted-foreground">{choices?.length === 0 ? 'No completed replies yet.' : 'Loading reply…'}</p>}
        </div>
      </div>
      <div className="space-y-3 border-t border-border px-5 py-4">
        {choice?.truncated && <p role="status" className="text-xs text-muted-foreground">This reply exceeds the 24k character limit. Only the beginning will be sent.</p>}
        {error && <div role="alert" className="flex items-start gap-2.5 rounded-md border border-[var(--warning-indicator)] bg-[color-mix(in_srgb,var(--warning-indicator)_12%,transparent)] px-3 py-2.5 text-sm text-foreground">
          <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-[var(--warning-indicator)]" />
          <div className="max-h-24 min-w-0 overflow-auto wrap-anywhere">
            {markdown && <p className="font-semibold">Delivery not confirmed</p>}
            <p>{error.replace(/^Delivery not confirmed\.\s+/, '')}</p>
          </div>
        </div>}
        <label className="block text-xs font-medium">Comment for parent <span className="font-normal text-muted-foreground">(optional)</span>
          <Textarea rows={2} maxLength={2000} disabled={sending || sent} className="mt-2 h-16 min-h-0 resize-none" placeholder="What should the parent know about this reply?" value={comment} onChange={event => setComment(event.target.value)} />
        </label>
        <div className="flex items-center justify-end gap-2">
          {sent && <span role="status" className="mr-auto flex items-center gap-1.5 text-xs"><Check className="size-4" aria-hidden />Sent to parent.</span>}
          <Button type="button" size="sm" variant="outline" disabled={sending} onClick={onClose}>{sent ? 'Close' : 'Cancel'}</Button>
          <Button type="button" size="sm" disabled={!markdown || sending || sent} onClick={() => void send()}><Send aria-hidden />{sending ? 'Sending…' : 'Send'}</Button>
        </div>
      </div>
    </DialogContent>
  </Dialog>;
}
