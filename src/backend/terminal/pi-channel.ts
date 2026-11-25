import { lstat, mkdtemp, rmdir } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { dirname, join } from 'node:path';
import { isPiLinkId, type PiResponseRef } from '../../shared/workspace-links';
import { readMcpApps } from '../../shared/mcp-app';

// Keep the label and socket naming compatible with running sessions.
export const piChannelLabel = 'workspace-pi-preview';
const directoryPrefix = 'workspace-pi-';
const maxTextBytes = 48 * 1024;
type PiTextCommand = 'insert-draft' | 'append-draft';

export function piSocket(directory: unknown): string | undefined {
  return typeof directory === 'string' && /^workspace-pi-[a-zA-Z0-9]{6}$/.test(directory) ? join('/tmp', directory, 'pi.sock') : undefined;
}

export async function allocatePiChannel(): Promise<string | undefined> {
  if (process.platform === 'win32') return;
  return (await mkdtemp(join('/tmp', directoryPrefix))).slice('/tmp/'.length);
}

export async function discardPiChannel(directory: string): Promise<void> {
  await rmdir(join('/tmp', directory)).catch(() => {});
}

type PiRequest = PiResponseRef | { command: PiTextCommand; text: string }
  | { command: 'list-mcp-apps' } | { command: 'close-mcp-app'; id: string }
  | { command: 'snapshot-history'; sessionId: string; destination: string }
  | { command: 'append-history-draft'; sessionId: string; text: string };

type PiReply = { markdown?: unknown; inserted?: unknown; error?: unknown; apps?: unknown; closed?: unknown; historySessionId?: unknown; saved?: unknown };

async function request(path: string, input: PiRequest, maxReplyBytes: number, timeout = 2000) {
  const folder = await lstat(dirname(path)).catch(() => null);
  const endpoint = await lstat(path).catch(() => null);
  if (!folder?.isDirectory() || (folder.mode & 0o077) !== 0 || folder.uid !== process.getuid?.() || !endpoint?.isSocket()) {
    throw new Error('The Workspace extension is unavailable in this Pi session.');
  }
  return new Promise<PiReply | null>((resolve, reject) => {
    const socket = createConnection(path);
    const fail = (message: string) => { socket.destroy(); reject(new Error(message)); };
    socket.setTimeout(timeout, () => fail('Pi did not acknowledge the request. Check the session before retrying.'));
    socket.on('error', () => fail('Could not connect to the Workspace extension in Pi.'));
    socket.once('connect', () => { socket.write(`${JSON.stringify(input)}\n`); });
    const chunks: Buffer[] = [];
    let size = 0;
    socket.on('data', (chunk: Buffer) => {
      size += chunk.byteLength;
      if (size > maxReplyBytes) { fail('The reply from Pi is too large.'); return; }
      chunks.push(chunk);
    });
    socket.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { fail('Invalid response from the Workspace extension in Pi.'); }
    });
  });
}

export async function readPiViewState(path: string) {
  // Older extensions support the same request without the history field.
  const reply = await request(path, { command: 'list-mcp-apps' }, 32 * 1024);
  return { apps: readMcpApps(reply?.apps), historySessionId: isPiLinkId(reply?.historySessionId) ? reply.historySessionId : null };
}

export async function snapshotPiHistory(path: string, sessionId: string, destination: string): Promise<void> {
  const reply = await request(path, { command: 'snapshot-history', sessionId, destination }, 1024, 15_000);
  if (reply?.saved === true) return;
  if (reply?.error === 'history-unavailable') throw new Error('History is no longer available for this Pi conversation.');
  throw new Error('Pi could not save the conversation history.');
}

export async function closePiMcpApp(path: string, id: string): Promise<void> {
  const reply = await request(path, { command: 'close-mcp-app', id }, 1024);
  if (reply?.closed !== true) throw new Error('Pi could not close this MCP App.');
}

export async function readPiResponse(path: string, ref: PiResponseRef): Promise<string> {
  const reply = await request(path, ref, 3 * 1024 * 1024);
  if (typeof reply?.markdown === 'string') return reply.markdown;
  if (reply?.error === 'too-large') throw new Error('The Pi response is too large to preview.');
  throw new Error('This response is not available in the current Pi conversation.');
}

async function deliverPiText(path: string, text: string, command: PiTextCommand | 'append-history-draft', sessionId?: string): Promise<void> {
  const normalized = text.replace(/\r\n?/g, '\n');
  if (!normalized.trim() || Buffer.byteLength(normalized) > maxTextBytes || /[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(normalized)) {
    throw new Error('Text is empty, contains control characters, or exceeds 48 KiB.');
  }
  const reply = await request(path, command === 'append-history-draft' ? { command, text: normalized, sessionId: sessionId! } : { command, text: normalized }, 1024);
  if (reply?.inserted === true) return;
  if (reply?.error === 'history-unavailable') throw new Error('This Pi conversation is no longer open in the source terminal.');
  if (reply?.error === 'draft-unavailable') throw new Error('Pi could not insert the text in its current editor.');
  throw new Error('This Pi session does not support that action. Reload its Workspace extension or start a new Pi session.');
}

export const insertPiDraft = (path: string, text: string) => deliverPiText(path, text, 'insert-draft');
export const appendPiDraft = (path: string, text: string) => deliverPiText(path, text, 'append-draft');
export const appendPiHistoryDraft = (path: string, sessionId: string, text: string) => deliverPiText(path, text, 'append-history-draft', sessionId);
