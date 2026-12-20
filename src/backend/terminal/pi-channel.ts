import { lstat } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { dirname, join } from 'node:path';
import { isTerminalKey, type SavedSubagent, type SubagentReplySelection } from '../../shared/desktop-api';
import { isPiLinkId, type PiResponseRef } from '../../shared/workspace-links';
import { readMcpApps } from '../../shared/mcp-app';
import { readPiSleepPoint, type PiSleepPoint } from './pi-sleep-store';

const maxTextBytes = 48 * 1024;
type PiTextCommand = 'insert-draft' | 'append-draft';

type PiRequest = PiResponseRef | { command: PiTextCommand; text: string }
  | { command: 'resume-child'; id: string }
  | { command: 'list-mcp-apps' } | { command: 'close-mcp-app'; id: string }
  | { command: 'snapshot-history'; sessionId: string; destination: string }
  | { command: 'append-history-draft'; sessionId: string; text: string }
  | { command: 'append-file-draft'; sessionId: string; path: string; version: string }
  | { command: 'parent-replies'; ref?: SubagentReplySelection }
  | { command: 'delegation-access'; enabled?: boolean | 'reconnect' } | { command: 'manual-forwarding'; enabled?: boolean } | { command: 'current-conversation' }
  | { command: 'prepare-sleep' | 'prepare-restart' } | ({ command: 'sleep' | 'restart' } & PiSleepPoint);

type PiReply = { address?: unknown; savedChildren?: unknown; replies?: unknown; sent?: unknown; markdown?: unknown; inserted?: unknown; error?: unknown; apps?: unknown; closed?: unknown; historySessionId?: unknown;
  saved?: unknown; access?: unknown; forwarding?: unknown; sessionId?: unknown; point?: unknown; sleeping?: unknown; restarting?: unknown; reason?: unknown; fileKind?: unknown };

const restartReasons = {
  'integration-unavailable': 'The Workspace restart integration is not active in this terminal.',
  'shutting-down': 'Pi is already shutting down.',
  'prompt-open': 'Close or answer the open prompt in Pi before restarting.',
  'mcp-app-open': 'Close the open MCP App before restarting Pi.',
  'work-pending': 'Pi still has work or queued messages. Wait for it to finish.',
  'draft-present': 'There is an unsent draft in Pi. Send it or save it and clear the editor before restarting.',
  'editor-unverified': 'Workspace cannot verify the state of Pi’s custom editor. Close it before restarting.',
  'delegation-pending': 'Pi still has an active delegation or peer request. Wait for it to finish.',
  'conversation-unsaved': 'Pi has not saved this conversation yet. Finish a turn before restarting.',
  'branch-not-at-end': 'The selected /tree branch is not at the last saved position. Return to the last saved position before restarting.',
  'conversation-changed': 'The conversation changed while preparing the restart. Try again when Pi is idle.',
} as const;

function restartRefusal(reason: unknown) {
  return typeof reason === 'string' && Object.hasOwn(restartReasons, reason)
    ? restartReasons[reason as keyof typeof restartReasons] : undefined;
}

async function request(path: string, input: PiRequest, maxReplyBytes: number, timeout = 2000, checkScope?: () => void) {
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
    socket.once('connect', () => {
      try { checkScope?.(); }
      catch (error) { socket.destroy(); reject(error); return; }
      socket.write(`${JSON.stringify(input)}\n`);
    });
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

export async function preparePiRestart(path: string): Promise<PiSleepPoint | undefined> {
  const reply = await request(path, { command: 'prepare-restart' }, 16 * 1024);
  const point = readPiSleepPoint(reply?.point);
  if (point) return point;
  // Older extensions explicitly responded not-found to commands they did not recognize.
  if (reply?.error === 'not-found' && reply.reason === undefined) return;
  throw new Error(restartRefusal(reply?.reason) ?? 'Pi could not report a valid restart checkpoint.');
}

export async function requestPiRestart(path: string, point: PiSleepPoint): Promise<{ accepted: true } | { accepted: false; reason: string } | undefined> {
  const reply = await request(path, { ...point, command: 'restart' }, 1024);
  if (reply?.restarting === true) return { accepted: true };
  const reason = restartRefusal(reply?.reason);
  return reason ? { accepted: false, reason } : undefined;
}

export async function subagentReplies(path: string, ref?: SubagentReplySelection, checkScope?: () => void) {
  const reply = await request(path, { command: 'parent-replies', ref }, 96 * 1024, ref ? 18_000 : 2000, checkScope);
  if (ref) {
    if (reply?.sent !== true) throw new Error('Delivery not confirmed. Check the parent conversation before retrying.');
    return [];
  }
  if (!Array.isArray(reply?.replies) || reply.replies.length > 50) throw new Error('Reply selection is unavailable. Start a new subagent.');
  return reply.replies.map(item => {
    if (!isPiLinkId(item?.sessionId) || !isPiLinkId(item.entryId) || typeof item.label !== 'string' || item.label.length > 160
      || typeof item.truncated !== 'boolean') throw new Error('Invalid subagent reply.');
    const timestamp = typeof item.timestamp === 'string' && Number.isFinite(Date.parse(item.timestamp)) ? item.timestamp : undefined;
    return { sessionId: item.sessionId, entryId: item.entryId, timestamp, label: item.label as string, truncated: item.truncated as boolean };
  });
}

export async function subagentDelegation(path: string, enabled: boolean | 'reconnect' | undefined, checkScope: () => void): Promise<'enabled' | 'disabled' | 'limit'> {
  const reply = await request(path, { command: 'delegation-access', enabled }, 1024, 3000, checkScope);
  const access = reply?.access;
  if (access !== 'enabled' && access !== 'disabled' && access !== 'limit') throw new Error('Wait for the child to finish. Run /reload in the original parent and child sessions, then reconnect.');
  return access;
}

export async function subagentForwarding(path: string, enabled?: boolean): Promise<boolean | null> {
  const reply = await request(path, { command: 'manual-forwarding', enabled }, 1024);
  if (reply?.error === 'forwarding-unavailable') return null;
  if (typeof reply?.forwarding !== 'boolean') throw new Error('Invalid forwarding response from Pi.');
  return reply.forwarding;
}

export async function resumeChild(path: string, id: string) {
  const reply = await request(path, { command: 'resume-child', id }, 8192, 20_000);
  if (typeof reply?.address !== 'string') throw new Error(typeof reply?.error === 'string' ? reply.error : 'Restart the parent Pi to enable recovery.');
  return reply.address;
}

export async function readPiViewState(path: string) {
  const reply = await request(path, { command: 'list-mcp-apps' }, 512 * 1024);
  const savedChildren = Array.isArray(reply?.savedChildren) ? reply.savedChildren.filter((child): child is SavedSubagent =>
    isTerminalKey(child?.id) && typeof child.name === 'string' && child.name.length <= 64) : undefined;
  const historySessionId = isPiLinkId(reply?.historySessionId) ? reply.historySessionId : null;
  // Older extensions only report the ID after compaction.
  const sessionId = isPiLinkId(reply?.sessionId) ? reply.sessionId : historySessionId;
  return { apps: readMcpApps(reply?.apps), sessionId, historySessionId, ...(savedChildren && { savedChildren }) };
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

export async function appendPiFileDraft(channel: string, sessionId: string, file: { path: string; version: string }, checkScope: () => void) {
  const reply = await request(channel, { command: 'append-file-draft', sessionId, ...file }, 1024, 6000, checkScope);
  if (reply?.inserted === true && (reply.fileKind === 'image' || reply.fileKind === 'reference')) return reply.fileKind;
  if (reply?.error === 'draft-file-refused' && typeof reply.reason === 'string') throw new Error(reply.reason);
  throw new Error('Pi could not attach the file. Reload the Workspace extension in that conversation and try again.');
}
