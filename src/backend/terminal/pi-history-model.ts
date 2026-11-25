import { isPiLinkId } from '../../shared/workspace-links';
import type { HistoryImage, HistoryItem, HistoryTool, PiHistory } from '../../shared/pi-history';

type ObjectValue = Record<string, unknown>;
const record = (value: unknown): ObjectValue => value && typeof value === 'object' && !Array.isArray(value) ? value as ObjectValue : {};
const string = (value: unknown): string => typeof value === 'string' ? value : '';
const blocks = (value: unknown) => Array.isArray(value) ? value.map(record) : [];
const text = (value: unknown) => typeof value === 'string' ? value
  : blocks(value).filter(({ type }) => type === 'text').map((block) => string(block.text)).filter(Boolean).join('\n\n');

function images(value: unknown): HistoryImage[] {
  return blocks(value).flatMap(({ type, mimeType, data }) => type === 'image' &&
    (mimeType === 'image/png' || mimeType === 'image/jpeg' || mimeType === 'image/webp' || mimeType === 'image/gif') &&
    typeof data === 'string' && data.length > 0 && !/[^a-zA-Z0-9+/=]/.test(data) ? [{ mimeType, data }] : []);
}

export async function parsePiHistory(lines: AsyncIterable<string>, sessionId: string): Promise<PiHistory> {
  const items: HistoryItem[] = [];
  const calls = new Map<string, HistoryTool>();
  function addTool(tool: HistoryTool) {
    const last = items.at(-1);
    if (last?.kind === 'activity') last.tools.push(tool);
    else items.push({ kind: 'activity', id: tool.id, tools: [tool] });
  }
  function addMessage(id: string, role: 'user' | 'assistant' | 'custom', timestamp: string, content: unknown) {
    const body = text(content);
    const attachments = images(content);
    if (body.trim() || attachments.length) items.push({ kind: 'message', id, role, timestamp, text: body, images: attachments });
  }

  let hasHeader = false;
  for await (const line of lines) {
    if (!line.trim()) continue;
    const entry = record(JSON.parse(line));
    if (!hasHeader) {
      if (entry.type !== 'session' || entry.id !== sessionId) throw new Error('Pi returned a different conversation.');
      hasHeader = true;
      continue;
    }
    if (!isPiLinkId(entry.id)) continue;
    const { id } = entry;
    const timestamp = string(entry.timestamp);
    if (entry.type === 'compaction') {
      items.push({ kind: 'compaction', id, timestamp, summary: string(entry.summary) });
    } else if (entry.type === 'custom_message' && entry.display === true) {
      addMessage(id, 'custom', timestamp, entry.content);
    } else if (entry.type === 'message') {
      const msg = record(entry.message);
      if (msg.role === 'user' || msg.role === 'assistant' || (msg.role === 'custom' && msg.display === true)) {
        addMessage(id, msg.role as 'user' | 'assistant' | 'custom', timestamp, msg.content);
        if (msg.role !== 'assistant') continue;
        for (const [index, block] of blocks(msg.content).entries()) {
          if (block.type !== 'toolCall') continue;
          const tool = { id: `${id}:${index}`, name: string(block.name) || 'Tool', input: JSON.stringify(block.arguments, null, 2) };
          if (typeof block.id === 'string') calls.set(block.id, tool);
          addTool(tool);
        }
      } else if (msg.role === 'toolResult') {
        const callId = string(msg.toolCallId);
        const tool = calls.get(callId);
        const result = { output: text(msg.content), images: images(msg.content), failed: msg.isError === true };
        if (tool) { Object.assign(tool, result); calls.delete(callId); }
        else addTool({ id, name: string(msg.toolName) || 'Tool result', ...result });
      } else if (msg.role === 'bashExecution') {
        addTool({ id, name: 'Shell command', input: string(msg.command), output: string(msg.output), failed: typeof msg.exitCode === 'number' && msg.exitCode !== 0 });
      }
    }
  }
  if (!hasHeader || !items.some(({ kind }) => kind === 'compaction')) throw new Error('No compacted conversation is available.');
  return { sessionId, items };
}
