import { constants, watch } from 'node:fs';
import { mkdir, open, readdir, unlink } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { isTerminalKey } from '../shared/desktop-api';
import { isPiLinkId, piConversationLink } from '../shared/workspace-links';
import { inboxKey, type InboxSourceFact } from './inbox';
import { conversationKey, type InboxConversation } from './terminal/pi-inbox-state';

const stateSchema = z.object({
  sessionId: z.string().refine(isPiLinkId), sessionFile: z.string().max(4096).refine(isAbsolute),
  taskId: z.string().min(1).max(1024).optional(), tabId: z.string().refine(isTerminalKey).optional(),
  title: z.string().min(1).max(101), state: z.enum(['waiting', 'ready', 'attended']),
  version: z.string().refine(isTerminalKey), updatedAt: z.number().int().nonnegative().max(8.64e15),
});
const filenamePattern = /^conversation-[a-f0-9]{64}\.json$/;
const legacyCopy = /^[a-f0-9]{64}\.json$/;
// Keep the directory given to existing Pi processes so /reload can enable the new protocol.
export const inboxConversationDirectory = (profile: string, root: string) => join(profile, 'inbox-responses', inboxKey(root));

export function createInboxConversations(directory: string, publish: (facts: InboxSourceFact[]) => void, onError = console.error) {
  let closed = false;
  let scanning = false;
  let dirty = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let watcher: ReturnType<typeof watch> | undefined;
  let conversations = new Map<string, InboxConversation>();

  async function read(name: string) {
    const file = await open(join(directory, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > 16 * 1024) throw new Error('Invalid Inbox conversation file.');
      const conversation = stateSchema.parse(JSON.parse(await file.readFile('utf8')));
      if (`conversation-${conversationKey(conversation.sessionId)}.json` !== name) throw new Error('Invalid Inbox conversation identifier.');
      return conversation;
    } finally { await file.close(); }
  }

  async function scan() {
    if (closed) return;
    if (scanning) { dirty = true; return; }
    scanning = true;
    try {
      const next = new Map<string, InboxConversation>();
      for (const name of await readdir(directory)) {
        if (closed) return;
        // Old Inbox builds wrote duplicate answer bodies under bare hashes in this directory.
        if (legacyCopy.test(name)) {
          await unlink(join(directory, name)).catch(error => {
            if (error.code !== 'ENOENT') onError('Could not remove an old Inbox response copy:', error);
          });
          continue;
        }
        if (!filenamePattern.test(name)) continue;
        const entry = await read(name).catch(error => { onError('Could not read Inbox conversation:', error); return undefined; });
        if (entry) next.set(entry.sessionId, entry);
      }
      if (closed) return;
      conversations = next;
      publish([...next.values()].flatMap(({ sessionId, taskId, title, state, version, updatedAt }): InboxSourceFact[] => {
        if (state !== 'ready') return [];
        const id = conversationKey(sessionId);
        const href = piConversationLink(sessionId);
        return [{ state: 'needed', item: { id, version: inboxKey(id, version), provider: 'pi', title, taskId, addedAt: updatedAt,
          conversationHref: href, destination: { kind: 'pi-conversation', sessionId } } }];
      }));
    } catch (error) { if (!closed) onError('Could not scan Inbox conversations:', error); }
    finally {
      scanning = false;
      if (dirty) { dirty = false; schedule(); }
    }
  }

  function schedule() {
    if (closed || timer) return;
    timer = setTimeout(() => { timer = undefined; void scan(); }, 35).unref();
  }
  const ready = mkdir(directory, { recursive: true, mode: 0o700 }).then(() => {
    if (closed) return;
    watcher = watch(directory, { persistent: false }, (_event, name) => { if (!name || filenamePattern.test(name) || legacyCopy.test(name)) schedule(); });
    watcher.on('error', error => { if (!closed) onError('Could not watch Inbox conversations:', error); });
    return scan();
  }).catch(error => { if (!closed) onError('Could not start Inbox conversations:', error); });

  return {
    ready,
    close() { closed = true; clearTimeout(timer); watcher?.close(); },
    get(sessionId: string) { return closed ? undefined : conversations.get(sessionId); },
  };
}
