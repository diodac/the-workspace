import { randomUUID } from 'node:crypto';
import { rmdirSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { dirname } from 'node:path';
import { requestWorkspaceHost } from './pi-host-request';
import { inboxPromptTitle, writeInboxConversation, type InboxConversation } from './pi-inbox-state';
import { createDraftImages, DraftFileError, prepareDraftFile, type DraftFileKind } from './pi-draft-files';

type Message = { role: string; stopReason?: string; content?: string | { type: string; text?: string }[] };
type Entry = { type: string; id: string; timestamp?: string; message?: Message; customType?: string; data?: { entryId?: string } };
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
    notify(text: string, level: 'warning'): void;
  };
};
type Turn = { messageEntryId: string; message: Message; entries: unknown[] };
type AppView = { url: string; server: string; tool: string; close(): Promise<void> };
type AppHostRequest = {
  open?: (view: AppView) => (() => void) | undefined;
};
type Pi = {
  events?: {
    on(name: 'workspace:mcp-apps:host:v1', handler: (request: AppHostRequest) => void): void;
    emit(name: 'workspace:send-to-parent:v1', request: { answer: string; comment?: string; sent?: Promise<boolean> }): void;
    emit(name: 'workspace:saved-children:v1', request: { children?: { id: string; name: string }[] }): void;
    emit(name: 'workspace:resume-child:v1', request: { id: string; result?: Promise<string> }): void;
    emit(name: 'workspace:recover-child:v1', request: { id: string; terminal: string; result?: Promise<object> }): void;
    emit(name: 'workspace:delegation-access:v1', request: { enabled?: boolean | 'reconnect'; result?: Promise<string> }): void;
    emit(name: 'workspace:manual-forwarding:v1', request: { enabled?: boolean; current?: boolean }): void;
    emit(name: 'workspace:reserve-sleep:v1', request: { sessionFile: string; leafId: string; result?: Promise<boolean>; cancel?: () => void }): void;
    emit(name: 'workspace:can-sleep:v1', request: { allowed?: boolean }): void;
  };
  on(name: 'session_start' | 'session_tree' | 'session_compact' | 'ui_prompt_start' | 'ui_prompt_end' | 'agent_start', handler: (event: unknown, ctx: Context) => void | Promise<void>): void;
  on(name: 'input', handler: (event: { text: string; source: string; images?: unknown[] }, ctx: Context) =>
    Promise<void | { action: 'handled' } | { action: 'transform'; text: string; images: unknown[] }>): void;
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

export function parentReplyChoices(branch: Entry[]) {
  const choices: { entryId: string; answer: string; timestamp?: string }[] = [];
  for (let i = branch.length - 1; i >= 0 && choices.length < 50; i--) {
    const { type, message, id } = branch[i];
    if (type !== 'message' || message?.role !== 'assistant' || message.stopReason !== 'stop' || !validId(id)) continue;
    const answer = (typeof message.content === 'string' ? message.content : blocks(message).join('\n\n')).trim();
    if (answer) choices.push({ entryId: id, answer, ...(branch[i].timestamp && { timestamp: branch[i].timestamp }) });
  }
  return choices;
}

export function appendToDraft(draft: string, text: string): string {
  const separator = draft.slice(draft.lastIndexOf('\n') + 1).trim() ? '\n' : '';
  return `${draft}${separator}${text.replace(/\n+$/, '')}\n`;
}

export default function installResponsePreview(pi: Pi): void {
  const socketPath = process.env.WORKSPACE_PI_PREVIEW_SOCKET;
  if (!socketPath || !process.stdout.isTTY) return;
  const inbox = process.env.WORKSPACE_DELEGATION_ID ? undefined : process.env.WORKSPACE_INBOX_RESPONSES;
  const taskId = process.env.WORKSPACE_INBOX_TASK || undefined;
  const tabId = process.env.WORKSPACE_INBOX_TAB || undefined;
  let latestTitle: string | undefined;
  let promptAt: number | undefined;

  async function publish(ctx: Context, state: InboxConversation['state'], title: string) {
    const sessionId = ctx.sessionManager.getSessionId();
    const sessionFile = ctx.sessionManager.getSessionFile();
    if (!inbox || !ctx.hasUI || !validId(sessionId) || !sessionFile) return;
    try { await writeInboxConversation(inbox, { sessionId, sessionFile, taskId, tabId, title, state, promptAt, version: randomUUID(), updatedAt: Date.now() }); }
    catch { ctx.ui.setStatus('workspace-inbox', 'Could not update the Workspace Inbox'); }
  }
  let session: Session | undefined;
  let catalog: { session: Session; leaf: string | null; children?: { id: string; name: string }[] } | undefined;
  let insertDraft: ((text: string, append: boolean) => boolean) | undefined;
  let insertDraftFile: ((path: unknown, version: unknown, expected: unknown, isClosed: () => boolean) => Promise<DraftFileKind>) | undefined;
  const draftImages = createDraftImages();
  let fileAttachmentPending = false;
  let listening = false;
  let linked = new Set<string>();
  let historySessionId: string | null = null;
  const apps = new Map<string, AppView>();
  const isChild = Boolean(process.env.WORKSPACE_DELEGATION_ID);
  let leadContext: Context | undefined;
  let stopWatchingInput: (() => void) | undefined;
  let inputRevision = 0;
  let startedAtRevision: number | undefined;
  let safeAtRevision = 0;
  let prompts = 0;
  let shuttingDown = false;
  pi.on('ui_prompt_start', () => { prompts++; });
  pi.on('ui_prompt_end', () => { prompts = Math.max(0, prompts - 1); });
  pi.on('agent_start', () => { startedAtRevision ??= inputRevision; });

  function checkpoint(mode: 'sleep' | 'restart') {
    const ctx = leadContext;
    if (!ctx || !session || !listening) return { reason: 'integration-unavailable' } as const;
    if (shuttingDown) return { reason: 'shutting-down' } as const;
    if (prompts) return { reason: 'prompt-open' } as const;
    if (apps.size) return { reason: 'mcp-app-open' } as const;
    if (!ctx.isIdle() || ctx.hasPendingMessages()) return { reason: 'work-pending' } as const;
    if (ctx.ui.getEditorText()) return { reason: 'draft-present' } as const;
    if (typeof ctx.ui.getEditorComponent !== 'function' || ctx.ui.getEditorComponent()) return { reason: 'editor-unverified' } as const;
    // Unclassified input can open a terminal-only view. That makes automatic sleep unsafe,
    // but explicit restart may close those views after the user confirms.
    if (mode === 'sleep' && (!stopWatchingInput || inputRevision !== safeAtRevision)) return { reason: 'terminal-input' } as const;
    if (isChild && mode === 'restart') return { reason: 'integration-unavailable' } as const;
    if (isChild || process.env.WORKSPACE_DELEGATION_PROFILE) {
      const decision: { allowed?: boolean } = {};
      pi.events?.emit('workspace:can-sleep:v1', decision);
      if (decision.allowed !== true) return { reason: 'delegation-pending' } as const;
    }
    const sessionId = session.getSessionId();
    const sessionFile = session.getSessionFile();
    const leafId = session.getLeafId();
    if (!validId(sessionId) || !sessionFile || !validId(leafId)) return { reason: 'conversation-unsaved' } as const;
    if (session.getEntries().at(-1)?.id !== leafId) return { reason: 'branch-not-at-end' } as const;
    const user = session.getBranch().findLast(entry => entry.type === 'message' && entry.message?.role === 'user')?.message;
    const text = typeof user?.content === 'string' ? user.content : user ? blocks(user).join(' ') : '';
    return { point: { sessionId, sessionFile, leafId, cwd: ctx.cwd, title: latestTitle ?? inboxPromptTitle(text) } };
  }

  pi.events?.on('workspace:mcp-apps:host:v1', (request) => {
    if (!listening || !session || request.open) return;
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
    async function read(data: string) {
      input += data;
      if (input.length > 128 * 1024) { socket.destroy(); return; }
      if (!input.endsWith('\n')) return;
      socket.off('data', read);
      let preparingRestart = false;
      let committingRestart = false;
      try {
        const request = JSON.parse(input);
        preparingRestart = request?.command === 'prepare-restart';
        committingRestart = request?.command === 'restart';
        if (request?.command === 'prepare-sleep' || request?.command === 'prepare-restart') {
          const prepared = checkpoint(request.command === 'prepare-restart' ? 'restart' : 'sleep');
          socket.end(JSON.stringify(request.command === 'prepare-restart' ? prepared : { point: prepared.point }));
          return;
        }
        if (request?.command === 'sleep' || request?.command === 'restart') {
          const restart = request.command === 'restart';
          const { point, reason } = checkpoint(restart ? 'restart' : 'sleep');
          if (!point || point.sessionId !== request.sessionId || point.sessionFile !== request.sessionFile || point.leafId !== request.leafId || point.cwd !== request.cwd) {
            socket.end(JSON.stringify(restart ? { reason: reason ?? 'conversation-changed' } : { sleeping: false }));
            return;
          }
          if (isChild) {
            const reservation: { sessionFile: string; leafId: string; result?: Promise<boolean>; cancel?: () => void } = { sessionFile: point.sessionFile, leafId: point.leafId };
            pi.events?.emit('workspace:reserve-sleep:v1', reservation);
            const accepted = await reservation.result?.catch(() => false);
            const current = checkpoint('sleep').point;
            if (!accepted || socket.destroyed || !current || current.sessionFile !== point.sessionFile || current.leafId !== point.leafId) {
              reservation.cancel?.();
              socket.end('{"sleeping":false}');
              return;
            }
          }
          // Check again in the final request, then enter Pi's normal shutdown synchronously.
          shuttingDown = true;
          leadContext!.shutdown();
          socket.end(restart ? '{"restarting":true}' : '{"sleeping":true}');
          return;
        }
        if (shuttingDown) { socket.end('{"error":"shutting-down"}'); return; }
        if (request?.command === 'current-conversation') {
          socket.end(JSON.stringify({ sessionId: session?.getSessionId() }));
          return;
        }
        if (request?.command === 'list-mcp-apps') {
          if (session && (catalog?.session !== session || catalog.leaf !== session.getLeafId())) {
            catalog = { session, leaf: session.getLeafId() };
            pi.events?.emit('workspace:saved-children:v1', catalog);
          }
          socket.end(JSON.stringify({ sessionId: session?.getSessionId(), historySessionId,
            savedChildren: session ? catalog?.children : undefined,
            apps: Array.from(apps, ([id, { url, server, tool }]) => ({ id, url, server, tool })) }));
          return;
        }
        if (request?.command === 'parent-replies') {
          if (!session || !process.env.WORKSPACE_DELEGATION_ID) { socket.end('{"error":"not-a-child"}'); return; }
          const sessionId = session.getSessionId();
          const choices = parentReplyChoices(session.getBranch());
          if (request.ref === undefined) {
            socket.end(JSON.stringify({ replies: choices.map(({ entryId, answer, timestamp }) => ({ sessionId, entryId, timestamp,
              label: answer.slice(0, 160).replace(/\s+/g, ' '), truncated: answer.length + 'Selected subagent reply:\n'.length > 24 * 1024 })) }));
            return;
          }
          // Resolve the selection again in the live branch; never send renderer-supplied text.
          const choice = request.ref?.sessionId === sessionId && choices.find(item => item.entryId === request.ref.entryId);
          if (!choice) { socket.end('{"error":"reply-unavailable"}'); return; }
          const { comment } = request.ref;
          if (comment !== undefined && (typeof comment !== 'string' || comment.length > 2000)) { socket.end('{"error":"invalid-comment"}'); return; }
          const selection: { answer: string; comment?: string; sent?: Promise<boolean> } = { answer: choice.answer, comment };
          socket.setTimeout(17_000);
          pi.events?.emit('workspace:send-to-parent:v1', selection);
          void Promise.resolve(selection.sent).then(sent => socket.end(JSON.stringify({ sent: sent === true })), () => socket.end('{"sent":false}'));
          return;
        }
        if (request?.command === 'resume-child') {
          const state: { id: string; result?: Promise<string> } = { id: request.id };
          if (session && validId(request.id)) pi.events?.emit('workspace:resume-child:v1', state);
          socket.setTimeout(20_000);
          void Promise.resolve(state.result).then(address => socket.end(JSON.stringify({ address })),
            error => socket.end(JSON.stringify({ error: error instanceof Error ? error.message : 'Subagent unavailable.' })));
          return;
        }
        if (request?.command === 'recover-child') {
          const state: { id: string; terminal: string; result?: Promise<object> } = { id: request.id, terminal: request.terminal };
          if (session) pi.events?.emit('workspace:recover-child:v1', state);
          void Promise.resolve(state.result).then(value => socket.end(`${JSON.stringify(value ?? {})}\n`), () => socket.end('{}\n'));
          return;
        }
        if (request?.command === 'delegation-access') {
          if (!session || !process.env.WORKSPACE_DELEGATION_ID || (request.enabled !== undefined && request.enabled !== 'reconnect' && typeof request.enabled !== 'boolean')) {
            socket.end('{"error":"invalid-access-request"}'); return;
          }
          const state: { enabled?: boolean | 'reconnect'; result?: Promise<string> } = { enabled: request.enabled };
          pi.events?.emit('workspace:delegation-access:v1', state);
          void Promise.resolve(state.result).then(access => socket.end(JSON.stringify({ access })), () => socket.end('{"error":"access-unavailable"}'));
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

        if (request?.command === 'append-file-draft') {
          if (!insertDraftFile) { socket.end('{"error":"draft-unavailable"}'); return; }
          if (fileAttachmentPending) { socket.end('{"error":"draft-file-refused","reason":"Another Pi draft attachment is still loading."}'); return; }
          fileAttachmentPending = true;
          socket.setTimeout(5000);
          void insertDraftFile(request.path, request.version, request.sessionId, () => socket.destroyed).then(
            fileKind => socket.end(JSON.stringify({ inserted: true, fileKind })),
            (error: unknown) => socket.end(JSON.stringify({ error: 'draft-file-refused',
              reason: error instanceof DraftFileError ? error.message : 'Pi could not attach the file to its current editor.' })),
          ).finally(() => { fileAttachmentPending = false; });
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
        const markdown = entry?.type === 'message' && entry.message?.role === 'assistant' ? (typeof entry.message.content === 'string' ? entry.message.content : blocks(entry.message).join('\n\n')) : '';
        socket.end(JSON.stringify(markdown ? Buffer.byteLength(markdown) <= 512 * 1024 ? { markdown } : { error: 'too-large' } : { error: 'not-found' }));
      } catch {
        socket.end(preparingRestart ? '{"reason":"integration-unavailable"}'
          : committingRestart ? '{"error":"restart-unconfirmed"}' : '{"error":"not-found"}');
      }
    }
    socket.on('data', read);
  });
  server.unref();
  server.on('error', () => { listening = false; });

  pi.on('session_start', async (_event, ctx) => {
    if (!ctx.hasUI) return;
    session = ctx.sessionManager;
    latestTitle = undefined;
    promptAt = undefined;
    leadContext = ctx;
    if (typeof ctx.ui.onTerminalInput === 'function') stopWatchingInput = ctx.ui.onTerminalInput(() => { inputRevision++; });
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
    insertDraftFile = async (path, version, expected, isClosed) => {
      function checkDraft() {
        if (isClosed() || shuttingDown || session !== ctx.sessionManager || !validId(expected) || session.getSessionId() !== expected) {
          throw new DraftFileError('That Pi conversation is no longer open. Choose the destination again.');
        }
        if (prompts) throw new DraftFileError('Close or answer the open Pi prompt before attaching a file.');
      }
      checkDraft();
      const file = await prepareDraftFile(path, version);
      checkDraft();
      const draft = ctx.ui.getEditorText();
      const staged = draftImages.stage(file, draft);
      ctx.ui.setEditorText(appendToDraft(draft, staged.label));
      const updated = ctx.ui.getEditorText();
      if (updated === draft || !updated.includes(staged.label)) throw new DraftFileError('The current Pi editor could not add this attachment.');
      staged.commit();
      return file.kind;
    };
    updateBranch();
    await new Promise<void>((resolve) => {
      server.once('error', resolve);
      server.listen(socketPath, () => { server.off('error', resolve); listening = true; resolve(); });
    });
  });
  pi.on('session_shutdown', async ({ reason }) => {
    session = undefined;
    leadContext = undefined;
    stopWatchingInput?.();
    stopWatchingInput = undefined;
    historySessionId = null;
    insertDraft = undefined;
    insertDraftFile = undefined;
    draftImages.clear();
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
    if (source !== 'interactive') return;
    const submitted = draftImages.submitted(text, images);
    if (submitted && 'unavailable' in submitted) {
      ctx.ui.setEditorText(text);
      ctx.ui.notify('A Workspace image is no longer attached. Remove its marker or attach the image again.', 'warning');
      return { action: 'handled' } as const;
    }
    const transform = submitted?.transform;
    if (inbox && (text.trim() || images?.length)) {
      promptAt = Date.now();
      latestTitle = inboxPromptTitle(transform?.text ?? text);
      await publish(ctx, 'waiting', latestTitle);
    }
    return transform;
  });
  pi.on('agent_settled', async (event, ctx) => {
    // A selector or a terminal-only command opened by input after the turn began
    // may have no durable state, even if the editor is empty.
    if (!event.aborted && startedAtRevision === inputRevision) safeAtRevision = inputRevision;
    startedAtRevision = undefined;
    if (!inbox) return;
    const entry = ctx.sessionManager.getBranch().findLast(entry => entry.type === 'message' && entry.message?.role === 'user');
    const user = entry?.message;
    if (!promptAt && entry?.timestamp) promptAt = Date.parse(entry.timestamp) || undefined;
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
