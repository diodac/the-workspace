import { createHash, randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// This source also runs inside Pi, without access to the app bundle.
export type InboxConversation = {
  sessionId: string; sessionFile: string; taskId?: string; tabId?: string;
  title: string; version: string; state: 'waiting' | 'ready' | 'attended'; updatedAt: number; promptAt?: number;
};
export const conversationKey = (sessionId: string) => createHash('sha256').update(sessionId).digest('hex');

export function inboxPromptTitle(text: string) {
  const words = text.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').trim().split(/\s+/u).filter(Boolean);
  const title: string[] = [];
  for (const word of words.slice(0, 8)) {
    if (title.join(' ').length + word.length + (title.length ? 1 : 0) > 100) break;
    title.push(word);
  }
  return title.length ? title.join(' ') + (title.length < words.length ? '…' : '') : 'Pi conversation';
}

export async function writeInboxConversation(directory: string, conversation: InboxConversation) {
  const name = `conversation-${conversationKey(conversation.sessionId)}.json`;
  const temporary = join(directory, `${name}.${randomUUID()}.tmp`);
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(temporary, JSON.stringify(conversation), { flag: 'wx', mode: 0o600 });
    await rename(temporary, join(directory, name));
  } finally { await rm(temporary, { force: true }).catch(() => {}); }
}
