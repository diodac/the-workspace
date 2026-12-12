import { lstat } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { dirname, join } from 'node:path';
import { isPiLinkId, type PiResponseRef } from '../../shared/workspace-links';
import { readMcpApps } from '../../shared/mcp-app';
import { readPiSleepPoint, type PiSleepPoint } from './pi-sleep-store';

const maxTextBytes = 48 * 1024;
type PiTextCommand = 'insert-draft' | 'append-draft';

type PiRequest = PiResponseRef | { command: PiTextCommand; text: string }
  | { command: 'list-mcp-apps' } | { command: 'close-mcp-app'; id: string }
  | { command: 'snapshot-history'; sessionId: string; destination: string }
  | { command: 'append-history-draft'; sessionId: string; text: string }
  | { command: 'manual-forwarding'; enabled?: boolean } | { command: 'current-conversation' }
  | { command: 'prepare-sleep' } | ({ command: 'sleep' } & PiSleepPoint);

type PiReply = { markdown?: unknown; inserted?: unknown; error?: unknown; apps?: unknown; closed?: unknown; historySessionId?: unknown; saved?: unknown; forwarding?: unknown; sessionId?: unknown; point?: unknown; sleeping?: unknown };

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

export async function hasPiPeerEndpoint(channel: string): Promise<boolean> {
  const directory = dirname(channel);
  const [folder, endpoint] = await Promise.all([lstat(directory), lstat(join(directory, 'peer.sock'))]).catch(() => []);
  return !!folder?.isDirectory() && folder.uid === process.getuid?.() && (folder.mode & 0o077) === 0
    && !!endpoint?.isSocket() && endpoint.uid === folder.uid;
}

export async function currentPiConversation(path: string) {
  const reply = await request(path, { command: 'current-conversation' }, 1024);
  return isPiLinkId(reply?.sessionId) ? reply.sessionId : undefined;
}

export async function preparePiSleep(path: string) {
  return readPiSleepPoint((await request(path, { command: 'prepare-sleep' }, 16 * 1024))?.point);
}

export async function requestPiSleep(path: string, point: PiSleepPoint): Promise<boolean | undefined> {
  const reply = await request(path, { ...point, command: 'sleep' }, 1024);
  return typeof reply?.sleeping === 'boolean' ? reply.sleeping : undefined;
}

export async function subagentForwarding(path: string, enabled?: boolean): Promise<boolean> {
  const reply = await request(path, { command: 'manual-forwarding', enabled }, 1024);
  if (typeof reply?.forwarding !== 'boolean') throw new Error('Forwarding controls are unavailable in this session. Start a new subagent to use them.');
  return reply.forwarding;
}

export async function readPiViewState(path: string) {
  const reply = await request(path, { command: 'list-mcp-apps' }, 32 * 1024);
  const historySessionId = isPiLinkId(reply?.historySessionId) ? reply.historySessionId : null;
  // Older extensions only report the ID after compaction.
  const sessionId = isPiLinkId(reply?.sessionId) ? reply.sessionId : historySessionId;
  return { apps: readMcpApps(reply?.apps), sessionId, historySessionId };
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
