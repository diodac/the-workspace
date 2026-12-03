import { randomUUID } from 'node:crypto';
import { rmdirSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { dirname } from 'node:path';
import { requestWorkspaceHost } from './pi-host-request';
import { inboxPromptTitle, writeInboxConversation, type InboxConversation } from './pi-inbox-state';
import { shouldOpenMcpApp } from './pi-mcp-settings';

type Message = { role: string; content?: string | { type: string; text?: string }[] };
type Entry = { type: string; id: string; message?: Message; customType?: string; data?: { entryId?: string } };
type Session = { getSessionId(): string; getSessionFile(): string | undefined; getEntry(id: string): Entry | undefined; getBranch(): Entry[]; getHeader(): unknown;
  getLeafId(): string | null; getEntries(): Entry[] };
type Context = {
  sessionManager: Session;
  hasUI: boolean;
  cwd: string;
  isIdle(): boolean;
  hasPendingMessages(): boolean;
  shutdown(): void;
  ui: {
    onTerminalInput(handler: (data: string) => void): () => void;
    getEditorComponent(): unknown;
    getEditorText(): string;
    pasteToEditor(text: string): void;
    setEditorText(text: string): void;
    setStatus(key: string, text: string | undefined): void;
  };
};
type Turn = { messageEntryId: string; message: Message; entries: unknown[] };
type AppView = { url: string; server: string; tool: string; close(): Promise<void> };
type AppHostRequest = {
  open?: (view: AppView) => (() => void) | undefined;
  shouldOpen?: (server: string, tool: string) => Promise<boolean>;
};
type Pi = {
  events?: {
    on(name: 'workspace:mcp-apps:host:v1', handler: (request: AppHostRequest) => void): void;
    emit(name: 'workspace:manual-forwarding:v1', request: { enabled?: boolean; current?: boolean }): void;
    emit(name: 'workspace:can-sleep:v1', request: { allowed?: boolean }): void;
  };
  on(name: 'session_start' | 'session_tree' | 'session_compact' | 'ui_prompt_start' | 'ui_prompt_end' | 'agent_start', handler: (event: unknown, ctx: Context) => void | Promise<void>): void;
  on(name: 'input', handler: (event: { text: string; source: string; images?: unknown[] }, ctx: Context) => Promise<void>): void;
  on(name: 'agent_settled', handler: (event: { aborted?: boolean }, ctx: Context) => Promise<void>): void;
  on(name: 'session_shutdown', handler: (event: { reason: string }) => void | Promise<void>): void;
  on(name: 'turn_end', handler: (event: Turn) => { entries: unknown[] } | undefined): void;
  registerMarkdownTransformer(transform: (markdown: string, info: { messageId?: string; isStreaming: boolean }) => string, options: { messageTypes: string[] }): void;
  registerEntryRenderer(type: string, render: (entry: Entry) => { render(width: number): string[]; invalidate(): void } | undefined): void;
};

const card = 'workspace-response-link';
const title = 'Open in Workspace';
const buttonLabel = `[ ${title} ]`;
const validId = (value: unknown): value is string => typeof value === 'string' && value.length <= 128 && value.length > 0 && !/[^a-zA-Z0-9_.-]/.test(value);
const url = (sessionId: string, entryId: string) => `workspace://pi/response/${sessionId}/${entryId}`;
const blocks = (message: Message) => Array.isArray(message.content) ? message.content.flatMap((block) => block.type === 'text' && typeof block.text === 'string' && block.text.trim() ? [block.text] : []) : [];

export function appendToDraft(draft: string, text: string): string {
  const separator = draft.slice(draft.lastIndexOf('\n') + 1).trim() ? '\n' : '';
  return `${draft}${separator}${text.replace(/\n+$/, '')}\n`;
}

export default function installResponsePreview(pi: Pi): void {
  const socketPath = process.env.WORKSPACE_PI_PREVIEW_SOCKET;
  if (!socketPath || !process.stdout.isTTY) return;
  const inbox = process.env.WORKSPACE_DELEGATION_ID ? undefined : process.env.WORKSPACE_INBOX_RESPONSES;
  const taskId = process.env.WORKSPACE_INBOX_TASK || undefined;
  const settingsFile = process.env.WORKSPACE_SETTINGS_FILE || process.env.WORKSPACE_DELEGATION_SETTINGS;
  const tabId = process.env.WORKSPACE_INBOX_TAB || undefined;
  let latestTitle: string | undefined;

  async function publish(ctx: Context, state: InboxConversation['state'], title: string) {
    const sessionId = ctx.sessionManager.getSessionId();
    const sessionFile = ctx.sessionManager.getSessionFile();
    if (!inbox || !ctx.hasUI || !validId(sessionId) || !sessionFile) return;
    try { await writeInboxConversation(inbox, { sessionId, sessionFile, taskId, tabId, title, state, version: randomUUID(), updatedAt: Date.now() }); }
    catch { ctx.ui.setStatus('workspace-inbox', 'Could not update the Workspace Inbox'); }
  }
  let session: Session | undefined;
  let insertDraft: ((text: string, append: boolean) => boolean) | undefined;
  let listening = false;
  let linked = new Set<string>();
  let historySessionId: string | null = null;
  const apps = new Map<string, AppView>();
  let sleepContext: Context | undefined;
  let stopWatchingInput: (() => void) | undefined;
  let inputRevision = 0;
  let startedAtRevision: number | undefined;
  let safeAtRevision = 0;
  let prompts = 0;
  let shuttingDown = false;
  pi.on('ui_prompt_start', () => { prompts++; });
  pi.on('ui_prompt_end', () => { prompts = Math.max(0, prompts - 1); });
  pi.on('agent_start', () => { startedAtRevision ??= inputRevision; });

  function sleepPoint() {
    const ctx = sleepContext;
    if (!ctx || !session || !listening || shuttingDown || prompts || apps.size || inputRevision !== safeAtRevision
      || !ctx.isIdle() || ctx.hasPendingMessages() || ctx.ui.getEditorText() || ctx.ui.getEditorComponent()) return;
    if (process.env.WORKSPACE_DELEGATION_PROFILE) {
      const decision: { allowed?: boolean } = {};
      pi.events?.emit('workspace:can-sleep:v1', decision);
      if (decision.allowed !== true) return;
    }
    const sessionId = session.getSessionId();
    const sessionFile = session.getSessionFile();
    const leafId = session.getLeafId();
    if (!validId(sessionId) || !sessionFile || !validId(leafId) || session.getEntries().at(-1)?.id !== leafId) return;
    const user = session.getBranch().findLast(entry => entry.type === 'message' && entry.message?.role === 'user')?.message;
    const text = typeof user?.content === 'string' ? user.content : user ? blocks(user).join(' ') : '';
    return { sessionId, sessionFile, leafId, cwd: ctx.cwd, title: latestTitle ?? inboxPromptTitle(text) };
  }

  pi.events?.on('workspace:mcp-apps:host:v1', (request) => {
    if (!listening || !session || request.open) return;
    request.shouldOpen = (server, tool) => shouldOpenMcpApp(settingsFile, server, tool);
    request.open = (view) => {
      if (!listening || !session || apps.size >= 12) return;
      const id = randomUUID();
      apps.set(id, view);
      return () => { apps.delete(id); };
    };
  });

  function updateBranch() {
    const branch = session?.getBranch() ?? [];
    linked = new Set(branch.flatMap((entry) => entry.type === 'custom' && entry.customType === card && validId(entry.data?.entryId) ? [entry.data.entryId] : []));
    const id = session?.getSessionId();
    historySessionId = validId(id) && branch.some(({ type }) => type === 'compaction') ? id : null;
  }

  function link(entryId: string): string | undefined {
    const sessionId = session?.getSessionId();
    if (validId(sessionId) && validId(entryId)) return url(sessionId, entryId);
  }

  const server = createServer((socket) => {
    socket.setTimeout(2000, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    let input = '';
    socket.setEncoding('utf8');
    function read(data: string) {
      input += data;
      if (input.length > 128 * 1024) { socket.destroy(); return; }
      if (!input.endsWith('\n')) return;
      socket.off('data', read);
      try {
        const request = JSON.parse(input);
        if (request?.command === 'prepare-sleep') {
          socket.end(JSON.stringify({ point: sleepPoint() }));
          return;
        }
        if (request?.command === 'sleep') {
          const point = sleepPoint();
          if (!point || point.sessionId !== request.sessionId || point.sessionFile !== request.sessionFile || point.leafId !== request.leafId || point.cwd !== request.cwd) {
            socket.end('{"sleeping":false}');
            return;
          }
          // Check again in the final request, then enter Pi's normal shutdown synchronously.
          shuttingDown = true;
          sleepContext!.shutdown();
          socket.end('{"sleeping":true}');
          return;
        }
        if (shuttingDown) { socket.end('{"error":"shutting-down"}'); return; }
        if (request?.command === 'current-conversation') {
          socket.end(JSON.stringify({ sessionId: session?.getSessionId() }));
          return;
        }
        if (request?.command === 'list-mcp-apps') {
          socket.end(JSON.stringify({ sessionId: session?.getSessionId(), historySessionId,
            apps: Array.from(apps, ([id, { url, server, tool }]) => ({ id, url, server, tool })) }));
          return;
        }
        if (request?.command === 'manual-forwarding') {
          if (request.enabled !== undefined && typeof request.enabled !== 'boolean') {
            socket.end('{"error":"invalid-forwarding-state"}');
            return;
          }
          const state: { enabled?: boolean; current?: boolean } = { enabled: request.enabled };
          pi.events?.emit('workspace:manual-forwarding:v1', state);
          socket.end(JSON.stringify(typeof state.current === 'boolean' ? { forwarding: state.current } : { error: 'forwarding-unavailable' }));
          return;
        }
        if (request?.command === 'close-mcp-app') {
          const app = typeof request.id === 'string' ? apps.get(request.id) : undefined;
          void Promise.resolve(app?.close()).then(
            () => socket.end('{"closed":true}'),
            () => socket.end('{"closed":false}'),
          );
          return;
        }
        if (request?.command === 'snapshot-history') {
          const current = session;
          const header = current?.getHeader();
          if (!current || !header || request.sessionId !== current.getSessionId() || typeof request.destination !== 'string') {
            socket.end('{"error":"history-unavailable"}');
            return;
          }
          // The on-disk last entry may be on a different branch after /tree navigation.
          const snapshot = [header, ...current.getBranch()].map((entry) => JSON.stringify(entry)).join('\n') + '\n';
          socket.setTimeout(15_000);
          void writeFile(request.destination, snapshot, { flag: 'wx', mode: 0o600 }).then(
            () => socket.end('{"saved":true}'),
            () => socket.end('{"error":"snapshot-failed"}'),
          );
          return;
        }

        if (request?.command === 'insert-draft' || request?.command === 'append-draft' || request?.command === 'append-history-draft') {
          if (request.command === 'append-history-draft' && (!session || request.sessionId !== session.getSessionId())) {
            socket.end('{"error":"history-unavailable"}');
            return;
          }
          const text: unknown = request.text;
          const valid = typeof text === 'string' && text.trim() && Buffer.byteLength(text) <= 48 * 1024 && !/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(text);
          if (!valid) socket.end('{"error":"invalid-text"}');
          else socket.end(JSON.stringify(insertDraft?.(text, request.command !== 'insert-draft') ? { inserted: true } : { error: 'draft-unavailable' }));
          return;
        }
        const entry = session && request?.sessionId === session.getSessionId() && validId(request.entryId) ? session.getEntry(request.entryId) : null;
        const markdown = entry?.type === 'message' && entry.message?.role === 'assistant' ? blocks(entry.message).join('\n\n') : '';
        socket.end(JSON.stringify(markdown ? Buffer.byteLength(markdown) <= 512 * 1024 ? { markdown } : { error: 'too-large' } : { error: 'not-found' }));
      } catch { socket.end('{"error":"not-found"}'); }
    }
    socket.on('data', read);
  });
  server.unref();
  server.on('error', () => { listening = false; });

  pi.on('session_start', async (_event, ctx) => {
    if (!ctx.hasUI) return;
    session = ctx.sessionManager;
    latestTitle = undefined;
    if (!process.env.WORKSPACE_DELEGATION_ID && typeof ctx.ui.onTerminalInput === 'function') {
      sleepContext = ctx;
      stopWatchingInput = ctx.ui.onTerminalInput(() => { inputRevision++; });
    }
    insertDraft = (text, append) => {
      try {
        const before = ctx.ui.getEditorText();
        if (append) {
          // Pi places the cursor at the end of the new draft, including its final blank line.
          ctx.ui.setEditorText(appendToDraft(before, text));
          ctx.ui.setStatus('workspace-draft', undefined);
        } else ctx.ui.pasteToEditor(before ? `\n\n${text}\n\n` : text);
        return ctx.ui.getEditorText() !== before;
      } catch { return false; }
    };
    updateBranch();
    await new Promise<void>((resolve) => {
      server.once('error', resolve);
      server.listen(socketPath, () => { server.off('error', resolve); listening = true; resolve(); });
    });
  });
  pi.on('session_shutdown', async ({ reason }) => {
    session = undefined;
    sleepContext = undefined;
    stopWatchingInput?.();
    historySessionId = null;
    insertDraft = undefined;
    await Promise.allSettled(Array.from(apps.values(), (app) => app.close()));
    apps.clear();
    if (!listening) return;
    listening = false;
    await new Promise<void>((resolve) => { server.close(() => resolve()); });
    if (reason === 'quit') {
      try { rmdirSync(dirname(socketPath)); } catch { /* The directory may already have been removed. */ }
    }
  });
  pi.on('session_tree', updateBranch);
  pi.on('session_compact', updateBranch);

  pi.registerMarkdownTransformer((markdown, { messageId, isStreaming }) => {
    // Older conversations have no stored card. Decorate their transcript on read, without migrating it.
    const href = !isStreaming && messageId && !linked.has(messageId) && link(messageId);
    return href ? `${markdown}\n\n[${buttonLabel}](${href})` : markdown;
  }, { messageTypes: ['assistant'] });

  pi.on('input', async ({ text, source, images }, ctx) => {
    if (!inbox || source !== 'interactive' || (!text.trim() && !images?.length)) return;
    latestTitle = inboxPromptTitle(text);
    await publish(ctx, 'waiting', latestTitle);
  });
  pi.on('agent_settled', async (event, ctx) => {
    // A selector or a terminal-only command opened by input after the turn began
    // may have no durable state, even if the editor is empty.
    if (!event.aborted && startedAtRevision === inputRevision) safeAtRevision = inputRevision;
    startedAtRevision = undefined;
    if (!inbox) return;
    const user = ctx.sessionManager.getBranch().findLast(entry => entry.type === 'message' && entry.message?.role === 'user')?.message;
    const text = typeof user?.content === 'string' ? user.content : user ? blocks(user).join(' ') : '';
    // When the app is closed or cannot confirm visibility, keep the completion in Inbox.
    const attention = await requestWorkspaceHost({ attention: true }, 'Inbox attention', undefined, 400).catch(() => undefined);
    await publish(ctx, attention?.attended ? 'attended' : 'ready', latestTitle ?? inboxPromptTitle(text));
  });
  pi.on('turn_end', ({ messageEntryId, message, entries }) => {
    // Pi's live Markdown renderer has no message ID; the turn boundary can reference the actual saved entry.
    if (!link(messageEntryId) || message.role !== 'assistant' || !blocks(message).length) return;
    linked.add(messageEntryId);
    return { entries: [...entries, { type: 'custom', customType: card, data: { entryId: messageEntryId } }] };
  });

  pi.registerEntryRenderer(card, (entry) => {
    const entryId = entry.data?.entryId;
    if (validId(entryId)) return {
      render(width) {
        // Pi rebuilds the transcript before emitting session_start on /reload.
        const href = link(entryId);
        const label = width > buttonLabel.length ? buttonLabel : '[ Open ]';
        if (!href || width <= label.length) return [];
        return [` \x1b]8;;${href}\x1b\\${label}\x1b]8;;\x1b\\`];
      },
      invalidate() {},
    };
  });
}
