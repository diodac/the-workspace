import { randomUUID } from 'node:crypto';
import { isAbsolute, relative, sep } from 'node:path';
import type { BrowserTaskDirectory } from '../shared/browser';
import type { RecentPiConversation, SubagentReplySelection, BackendStatus, FileDirectory, JiraSyncUpdate, TaskDetail, TasksChanged, TextFile, PiConversationOpened, PiTarget, TaskPiStarted, TerminalColors, TerminalContext, TerminalSize, TerminalTarget, WorkspaceCatalog } from '../shared/desktop-api';
import { isPiLinkId, isTaskId, livePiLink, parsePiSessionReference, piConversationLink, taskLink, type PiConversationResult, type PiNavigationLink, type PiResponseRef, type WorkspaceLinkResult } from '../shared/workspace-links';
import type { JiraSyncStatus, RepositoryStatus } from '../shared/runtime-status';
import { createRepositorySync } from './repository-sync';
import { createJiraSync } from './jira-sync';
import { readWorkspaceSettings, watchWorkspaceSettings } from './workspace-settings';
import { createMcpAppPresentation } from './mcp-app-presentation';
import { MessageBus } from './message-bus';
import { createGitChanges } from './git-changes';
import type { ChangedRepo, PatchRequest } from '../shared/git-changes';
import { createWorkspaceFiles, resolveDefaultAppFile } from './workspace-files';
import { createTaskCanvas } from './task-canvas';
import { queryOpenAgents } from './pi-agents';
import { createPiCanvasHandler, type PiCanvasPresentation } from './pi-canvas';
import type { CanvasFileName, CanvasesChanged, CanvasSnapshot } from '../shared/canvas.mts';
import { canvasScreenshotRegion, readCanvasScreenshotRequest, type CanvasCaptureInput } from '../shared/canvas-screenshot';
import { watchActiveTasks } from './task-watcher';
import { createWorkspaceCli } from './workspace-cli';
import type { WorkspaceReader, WorkspaceWriter } from './workspace-cli';
import { createTerminalSessions } from './terminal/sessions';
import type { RestartConfirmation } from './terminal/pi-restart';
import { appendPiDraft, appendPiFileDraft, appendPiHistoryDraft, closePiMcpApp, insertPiDraft, readPiViewState, readPiResponse, subagentDelegation, subagentForwarding, subagentReplies } from './terminal/pi-channel';
import { hasPiFeature, type PiLaunchProfile } from './terminal/pi-launch';
import { exportPiHistory, readPiHistory } from './terminal/pi-history';
import type { PiHistory, PiHistoryRef } from '../shared/pi-history';
import { herdrProvider } from './terminal/herdr-provider';
import type { TerminalProvider } from './terminal/provider';
import { notifyLocator, startNotifyEndpoint } from './terminal/notify-endpoint';
import { createPiAlerts } from './pi-alerts';
import type { AlertInput, AlertSource, PiAlert, PiAlertsSnapshot } from '../shared/pi-alerts';
import type { InboxDestination, InboxSnapshot } from '../shared/inbox';
import { createInbox, inboxFile, readAgentInboxFields } from './inbox';
import { createPiInboxSource } from './inbox-pi';
import { createInboxConversations, inboxConversationDirectory } from './inbox-conversations';

export { checkHerdrInstallation } from './terminal/herdr-installation';

type AttachRequest = { root: string; context: TerminalContext; target: TerminalTarget; size: TerminalSize; colors: TerminalColors };
const readMcpDisplaySettings = (root: string) => readWorkspaceSettings(root).then(settings => settings.mcpApps, () => undefined);

type Commands = {
  'pi.recent': { request: string; response: RecentPiConversation[] };
  'inbox.get': { request: string; response: InboxSnapshot };
  'inbox.add': { request: { root: string; input: unknown }; response: void };
  'inbox.edit': Commands['inbox.add'];
  'inbox.change': { request: { root: string; input: unknown }; response: void };
  'inbox.delete': Commands['inbox.change'];
  'inbox.undo-delete': Commands['inbox.change'];
  'inbox.move-to-end': Commands['inbox.change'];
  'inbox.now': Commands['inbox.change'];
  'inbox.now-limit': Commands['inbox.change'];
  'inbox.open': { request: { root: string; input: unknown }; response: InboxDestination };
  'pi.open-link': { request: { root: string; link: PiNavigationLink }; response: { source: AlertSource; key: string } };
  'git.changes': { request: { root: string; id: string }; response: ChangedRepo[] };
  'git.patch': { request: { root: string; id: string; patch: PatchRequest }; response: string };
  'backend.status': { request: undefined; response: BackendStatus };
  'repositories.status': { request: string; response: RepositoryStatus | null };
  'repositories.refresh': { request: string; response: void };
  'jira.status': { request: string; response: JiraSyncStatus | null };
  'jira.refresh': { request: string; response: void };
  'workspace.settings': { request: string; response: Awaited<ReturnType<typeof readWorkspaceSettings>> };
  'workspace.list-tasks': { request: string; response: WorkspaceCatalog };
  'workspace.list-files': { request: { root: string; taskId: string | null; path: string | null }; response: FileDirectory };
  'workspace.read-file': { request: { root: string; path: string }; response: TextFile };
  'workspace.file-version': { request: { root: string; path: string }; response: string | null };
  'canvas.list': { request: { root: string; id: string }; response: CanvasFileName[] };
  'canvas.read': { request: { root: string; id: string; file: CanvasFileName }; response: CanvasSnapshot | null };
  'canvas.create': { request: { root: string; id: string; file: CanvasFileName; example: boolean }; response: CanvasSnapshot };
  'canvas.edit': { request: { root: string; id: string; file: CanvasFileName; revision: string; change: unknown }; response: CanvasSnapshot };
  'canvas.move': { request: { root: string; id: string; file: CanvasFileName; revision: string; positions: unknown }; response: CanvasSnapshot };
  'workspace.update-tag': { request: { root: string; id: string; action: 'add' | 'remove'; tag: string }; response: string[] };
  'workspace.read-task': { request: { root: string; id: string }; response: TaskDetail };
  'terminal.attach': { request: AttachRequest; response: string };
  'terminal.end': { request: string; response: void };
  'pi.preview-response': { request: { attachment: string; ref: PiResponseRef }; response: string };
  'pi.resolve-file-link': { request: { attachment: string; href: string }; response: string | undefined };
  'pi.view-state': { request: string; response: Awaited<ReturnType<typeof readPiViewState>> };
  'pi.export-history': { request: PiHistoryRef & { directory: string }; response: string };
  'pi.read-history': { request: PiHistoryRef; response: PiHistory };
  'pi.append-history-draft': { request: PiHistoryRef & { text: string }; response: void };
  'pi.close-mcp-app': { request: { attachment: string; id: string }; response: void };
  'pi.subagent-mcp-apps': { request: { root: string; taskId: string }; response: { subagentId: string; apps: Awaited<ReturnType<typeof readPiViewState>>['apps'] | null }[] };
  'pi.close-subagent-mcp-app': { request: { root: string; taskId: string; subagentId: string; id: string }; response: void };
  'pi.subagent-reply-preview': { request: { root: string; taskId: string; subagentId: string; ref: PiResponseRef }; response: string };
  'pi.subagent-replies': { request: { root: string; taskId: string; subagentId: string; ref?: SubagentReplySelection }; response: Awaited<ReturnType<typeof subagentReplies>> };
  'pi.subagent-delegation': { request: { root: string; taskId: string; subagentId: string; enabled?: boolean | 'reconnect' }; response: Awaited<ReturnType<typeof subagentDelegation>> };
  'pi.subagent-forwarding': { request: { root: string; taskId: string; subagentId: string; enabled?: boolean }; response: Awaited<ReturnType<typeof subagentForwarding>> };
  'pi.insert-draft': { request: { root: string; taskId: string; text: string; target?: PiTarget }; response: void };
  'pi.append-draft': Commands['pi.insert-draft'];
};

export function createServer(workspace: WorkspaceReader & WorkspaceWriter = createWorkspaceCli(), options: { profile?: string; terminalProfileId?: string; readJiraCredentials?: Parameters<typeof createJiraSync>[0]['readCredentials']; jiraRequest?: Parameters<typeof createJiraSync>[0]['request']; piExtensions?: PiLaunchProfile; terminalProvider?: TerminalProvider; isWindowAttentive?: () => boolean;
  captureCanvas?(input: CanvasCaptureInput, signal: AbortSignal): Promise<string>;
  onBrowserTaskScope?(root: string, taskId: string, directory: BrowserTaskDirectory | undefined): void } & PiCanvasPresentation = {}) {
  type CompletedTurn = { root: string; context: TerminalContext; subagentName?: string };
  type AlertsChanged = { snapshot: PiAlertsSnapshot; announce?: PiAlert };
  const bus = new MessageBus<Commands, { 'inbox.changed': InboxSnapshot; 'agent.alerts-changed': AlertsChanged; 'agent.activity-changed': string; 'agent.subagents-changed': string; 'agent.turn-completed': CompletedTurn; 'agent.task-pi-started': TaskPiStarted; 'agent.pi-conversation-opened': PiConversationOpened; 'repositories.changed': RepositoryStatus; 'workspace.settings-changed': string; 'workspace.tasks-changed': TasksChanged; 'canvas.changed': CanvasesChanged; 'jira.updated': JiraSyncUpdate }>();
  let sync: ReturnType<typeof createRepositorySync> | undefined;
  const inboxStorage = inboxFile(options.profile);
  const inboxDirectory = options.profile && hasPiFeature(options.piExtensions, 'preview')
    ? (root: string) => inboxConversationDirectory(options.profile!, root) : undefined;
  let active: { root: string; inbox: ReturnType<typeof createInbox>; inboxPi: ReturnType<typeof createPiInboxSource>; inboxConversations?: ReturnType<typeof createInboxConversations>; navigationSources: Map<string, AlertSource>; alerts: ReturnType<typeof createPiAlerts>;
    mcpPresentation: ReturnType<typeof createMcpAppPresentation>; mcpSettings: ReturnType<typeof readMcpDisplaySettings>;
    stopSettings?: () => void; stopTasks?: () => void; jira?: ReturnType<typeof createJiraSync> } | undefined;
  const tagWrites = new Map<string, Promise<unknown>>();

  async function withTagWrite<T>(root: string, id: string, write: () => Promise<T>): Promise<T> {
    const key = JSON.stringify([root, id]);
    const previous = tagWrites.get(key);
    const current = (previous ?? Promise.resolve()).catch(() => {}).then(write);
    tagWrites.set(key, current);
    try { return await current; }
    finally { if (tagWrites.get(key) === current) tagWrites.delete(key); }
  }
  bus.register('repositories.status', (root) => {
    const status = sync?.snapshot();
    return status?.root === root ? status : null;
  });
  bus.register('repositories.refresh', (root) => {
    if (sync?.snapshot().root === root) void sync.refresh();
  });
  bus.register('jira.status', (root) => active?.root === root ? active.jira?.snapshot() ?? null : null);
  bus.register('jira.refresh', (root) => { if (active?.root === root) void active.jira?.refresh(); });
  const changes = createGitChanges(workspace);
  bus.register('git.changes', ({ root, id }) => changes.list(root, id));
  bus.register('git.patch', ({ root, id, patch }) => changes.patch(root, id, patch));
  const files = createWorkspaceFiles(workspace);
  bus.register('workspace.list-files', ({ root, taskId, path }) => files.list(root, taskId, path));
  bus.register('workspace.read-file', ({ root, path }) => files.read(root, path));
  bus.register('workspace.file-version', ({ root, path }) => files.version(root, path));
  const canvas = createTaskCanvas(workspace);
  function canvasScope(root: string) {
    const scope = active;
    if (scope?.root !== root) throw new Error('Invalid workspace selection.');
    return () => { if (active !== scope) throw new Error('The active workspace changed.'); };
  }
  bus.register('canvas.list', ({ root, id }) => canvas.list(root, id, canvasScope(root)));
  bus.register('canvas.read', ({ root, id, file }) => canvas.read(root, id, file, canvasScope(root)));
  bus.register('canvas.create', ({ root, id, file, example }) => canvas.create(root, id, file, example, canvasScope(root)));
  bus.register('canvas.edit', ({ root, id, file, revision, change }) => canvas.edit(root, id, file, revision, change, canvasScope(root)));
  bus.register('canvas.move', ({ root, id, file, revision, positions }) => canvas.move(root, id, file, revision, positions, canvasScope(root)));
  bus.register('workspace.settings', readWorkspaceSettings);
  bus.register('backend.status', () => ({ state: 'ready' }));
  bus.register('workspace.update-tag', ({ root, id, action, tag }) => withTagWrite(root, id, () => workspace.updateTags(root, id, { [action]: [tag] })));
  bus.register('workspace.read-task', async ({ root, id }) => {
    const reconcile = terminal.beginBrowserTaskRefresh(root, [id]);
    const task = await workspace.readTask(root, id);
    await reconcile?.([task]);
    const { directory: _directory, ...detail } = task;
    return detail;
  });
  const notify = options.profile && process.platform !== 'win32' && hasPiFeature(options.piExtensions, 'notify')
    ? notifyLocator(options.profile) : undefined;
  const terminal = createTerminalSessions(options.terminalProvider ?? herdrProvider, workspace, options.profile ?? 'standalone', options.piExtensions, (root) => {
    if (active?.root === root) active.inbox.reconcile('pi', active.inboxPi(terminal.getInboxActivity(root)));
    void bus.publish('agent.activity-changed', root).catch((error: unknown) => console.error('Could not deliver agent activity:', error));
  }, (root, context, subagentName) => {
    void bus.publish('agent.turn-completed', { root, context, subagentName }).catch((error: unknown) => console.error('Could not deliver completed turn:', error));
  }, (root) => {
    void bus.publish('agent.subagents-changed', root).catch((error: unknown) => console.error('Could not deliver subagent activity:', error));
  }, options.terminalProfileId, notify, inboxDirectory, options.profile ? { profile: options.profile } : undefined, options.onBrowserTaskScope);
  bus.register('workspace.list-tasks', async (root) => {
    const reconcile = terminal.beginBrowserTaskRefresh(root);
    const catalog = await workspace.listTasks(root);
    if (catalog.root === root) await reconcile?.(catalog.tasks, 'refresh');
    return { root: catalog.root, tasks: catalog.tasks.map(({ directory, ...task }) => {
      const workspacePath = directory && isAbsolute(directory) && relative(catalog.root, directory);
      return !task.archived && !task.error && workspacePath && workspacePath.startsWith(`tasks${sep}`) ? { ...task, workspacePath } : task;
    }) };
  });
  function requireInbox(root: string) {
    if (active?.root !== root) throw new Error('Invalid workspace selection.');
    return active.inbox;
  }
  bus.register('pi.recent', root => active?.root === root && active.inboxConversations ? active.inboxConversations.recent() : []);
  bus.register('inbox.get', root => requireInbox(root).snapshot());
  async function verifyInboxTask(root: string, id: string) {
    const { tasks } = await workspace.listTasks(root);
    if (!tasks.some(task => task.id === id && !task.error)) throw new Error('The selected task is unavailable or has a catalog error.');
  }
  bus.register('inbox.add', ({ root, input }) => requireInbox(root).add(input, id => verifyInboxTask(root, id)));
  bus.register('inbox.edit', ({ root, input }) => requireInbox(root).edit(input));
  bus.register('inbox.change', ({ root, input }) => requireInbox(root).change(input));
  bus.register('inbox.delete', ({ root, input }) => requireInbox(root).delete(input));
  bus.register('inbox.undo-delete', ({ root, input }) => requireInbox(root).undoDelete(input));
  bus.register('inbox.now', ({ root, input }) => requireInbox(root).setNow(input));
  bus.register('inbox.now-limit', ({ root, input }) => requireInbox(root).setNowLimit(input));
  bus.register('inbox.move-to-end', ({ root, input }) => requireInbox(root).moveToEnd(input));
  bus.register('inbox.open', async ({ root, input }) => {
    const inbox = requireInbox(root);
    const destination = await inbox.destination(input);
    if (destination.kind === 'pi' && !await terminal.isAlertSourceLive(destination.source).catch(() => false)) {
      throw new Error('The Pi session is not reachable. Try again once it reconnects.');
    }
    if (requireInbox(root) !== inbox) throw new Error('The active workspace changed.');
    if (destination.kind === 'pi-conversation') throw new Error('Open the Pi conversation link instead.');
    return destination;
  });
  async function openSavedConversation(scope: NonNullable<typeof active>, sessionId: string, signal?: AbortSignal) {
    await scope.inboxConversations?.ready;
    signal?.throwIfAborted();
    if (active !== scope) throw new Error('The active workspace changed.');
    return terminal.openConversation(scope.root, sessionId, scope.inboxConversations?.get(sessionId), signal);
  }
  function navigationSource(scope: NonNullable<typeof active>, source: AlertSource) {
    if (active !== scope) throw new Error('The active workspace changed.');
    const key = randomUUID();
    if (scope.navigationSources.size >= 256) scope.navigationSources.delete(scope.navigationSources.keys().next().value!);
    scope.navigationSources.set(key, source);
    return { source, key };
  }
  bus.register('pi.open-link', async ({ root, link }) => {
    const scope = active;
    if (scope?.root !== root) throw new Error('Invalid workspace selection.');
    const source = link.kind === 'live-pi' ? await terminal.resolveLivePi(root, link.ref) : await openSavedConversation(scope, link.sessionId);
    return navigationSource(scope, source);
  });
  bus.register('terminal.attach', ({ root, context, target, size, colors }) => {
    const scope = active?.root === root ? active : undefined;
    const source = target.kind === 'alert-source' ? scope?.alerts.get(target.key)?.source
      : target.kind === 'inbox-source' ? scope?.inbox.piSource(target.id, target.version)
        : target.kind === 'navigation-source' ? scope?.navigationSources.get(target.key) : undefined;
    return terminal.attach(root, context, target, size, colors, source);
  });
  bus.register('terminal.end', (id) => terminal.end(id));
  bus.register('pi.preview-response', ({ attachment, ref }) => readPiResponse(terminal.piChannelForAttachment(attachment), ref));
  bus.register('pi.resolve-file-link', async ({ attachment, href }) => {
    const scope = active;
    if (!scope) throw new Error('No workspace is active.');
    const { root } = scope;
    const path = await files.resolveRelativeLink(root, terminal.piDirectoryForAttachment(attachment, root), href);
    if (active !== scope) throw new Error('The active workspace changed.');
    return path;
  });
  async function presentedPiView(channel: string, scope: typeof active) {
    const view = await readPiViewState(channel);
    if (!scope) return view;
    const settings = await scope.mcpSettings;
    if (active !== scope) throw new Error('The active workspace changed.');
    const apps = await scope.mcpPresentation.visible(view.apps, settings, id => closePiMcpApp(channel, id));
    if (active !== scope) throw new Error('The active workspace changed.');
    return { ...view, apps };
  }
  bus.register('pi.view-state', (attachment) => {
    const scope = active;
    return presentedPiView(terminal.piChannelForAttachment(attachment, scope?.root), scope);
  });
  bus.register('pi.export-history', ({ attachment, sessionId, directory }) => exportPiHistory(terminal.piChannelForAttachment(attachment), sessionId, directory));
  bus.register('pi.read-history', ({ attachment, sessionId }) => readPiHistory(terminal.piChannelForAttachment(attachment), sessionId));
  bus.register('pi.append-history-draft', ({ attachment, sessionId, text }) => appendPiHistoryDraft(terminal.piChannelForAttachment(attachment), sessionId, text));
  bus.register('pi.close-mcp-app', ({ attachment, id }) => closePiMcpApp(terminal.piChannelForAttachment(attachment), id));
  bus.register('pi.subagent-mcp-apps', ({ root, taskId }) => {
    const scope = active;
    if (scope?.root !== root) return [];
    return Promise.all(terminal.subagentMcpChannels(root, taskId).map(async ({ subagentId, channel }) => ({
      subagentId, apps: await presentedPiView(channel, scope).then(({ apps }) => apps, () => null),
    })));
  });
  bus.register('pi.close-subagent-mcp-app', async ({ root, taskId, subagentId, id }) => {
    const source = terminal.subagentMcpChannels(root, taskId).find((child) => child.subagentId === subagentId);
    if (source) await closePiMcpApp(source.channel, id);
  });
  bus.register('pi.subagent-reply-preview', async ({ root, taskId, subagentId, ref }) => {
    const channel = await terminal.findPiChannel(root, taskId, { kind: 'subagent', id: subagentId });
    if (active?.root !== root) throw new Error('The active workspace changed.');
    return readPiResponse(channel, ref);
  });
  bus.register('pi.subagent-replies', async ({ root, taskId, subagentId, ref }) => {
    const channel = await terminal.findPiChannel(root, taskId, { kind: 'subagent', id: subagentId });
    return subagentReplies(channel, ref, () => { if (active?.root !== root) throw new Error('The active workspace changed.'); });
  });
  bus.register('pi.subagent-delegation', async ({ root, taskId, subagentId, enabled }) => {
    const channel = await terminal.findPiChannel(root, taskId, { kind: 'subagent', id: subagentId });
    return subagentDelegation(channel, enabled, () => { if (active?.root !== root) throw new Error('The active workspace changed.'); });
  });
  bus.register('pi.subagent-forwarding', async ({ root, taskId, subagentId, enabled }) => {
    const channel = await terminal.findPiChannel(root, taskId, { kind: 'subagent', id: subagentId });
    if (active?.root !== root) throw new Error('The active workspace changed.');
    return subagentForwarding(channel, enabled);
  });
  bus.register('pi.insert-draft', async ({ root, taskId, text, target }) => insertPiDraft(await terminal.findPiChannel(root, taskId, target), text));
  bus.register('pi.append-draft', async ({ root, taskId, text, target }) => appendPiDraft(await terminal.findPiChannel(root, taskId, target), text));

  function publishAlerts(snapshot: PiAlertsSnapshot | undefined, announce?: PiAlert) {
    if (snapshot) void bus.publish('agent.alerts-changed', { snapshot, announce }).catch(console.error);
  }

  async function identifyPiCaller(token: string) {
    const scope = active;
    const source = scope && await terminal.identifyAlertSource(scope.root, token);
    if (!scope || active !== scope || !source) throw new Error('The source is not a live Pi terminal in the active workspace.');
    return { scope, source };
  }

  async function buildWorkspaceLink(token: string, input: unknown): Promise<WorkspaceLinkResult> {
    const fields = input as { kind?: unknown; target?: unknown } | null;
    const { kind, target } = fields ?? {};
    if (typeof target !== 'string' || target.length > 256 || !target.length) throw new Error('Invalid Workspace link target.');
    const { scope, source } = await identifyPiCaller(token);
    let result: WorkspaceLinkResult;
    if (kind === 'task' && isTaskId(target)) {
      const { tasks } = await workspace.listTasks(scope.root);
      if (!tasks.some(task => task.id === target)) throw new Error(`Task “${target}” was not found in this workspace.`);
      result = { href: taskLink(target), label: `Open task ${target}` };
    } else if (kind === 'terminal') {
      result = { href: await terminal.childTerminalLink(source, target), label: `Open terminal ${target}` };
    } else if (kind === 'pi') {
      const ref = parsePiSessionReference(target);
      await terminal.resolveLivePi(scope.root, ref);
      result = { href: livePiLink(ref), label: `Open Pi ${ref.address}` };
    } else {
      throw new Error('Use a task ID, a child terminal ID, or the copied live Pi link.');
    }
    if (active !== scope) throw new Error('The active workspace changed.');
    return result;
  }

  async function startTaskPi(token: string, input: unknown, signal: AbortSignal): Promise<WorkspaceLinkResult> {
    const { taskId, prompt, placement = 'task-tab' } = (input as { taskId?: unknown; prompt?: unknown; placement?: unknown } | null) ?? {};
    if (typeof taskId !== 'string' || taskId.length > 256 || !isTaskId(taskId) || typeof prompt !== 'string' || prompt.length > 4000 || !prompt.trim()
      || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(prompt)) {
      throw new Error('Provide an exact task ID and a non-empty first prompt of at most 4000 characters.');
    }
    if (placement !== 'task-tab' && placement !== 'source-tab') throw new Error('Invalid task Pi placement.');
    const { scope, source } = await identifyPiCaller(token);
    if (source.session.kind !== 'pi-session') throw new Error('Only a lead Workspace Pi can start a task session.');
    let beside: TaskPiStarted['beside'];
    if (placement === 'source-tab') {
      if (source.context.kind !== 'task') throw new Error('Starting Pi in the source tab requires a Pi in a task.');
      beside = { taskId: source.context.id, terminalKey: source.session.terminalKey };
    }
    if (active !== scope) throw new Error('The active workspace changed.');
    const { terminalKey, ...ref } = await terminal.startTaskPi(scope.root, taskId, prompt, signal, beside?.taskId);
    if (active === scope) void bus.publish('agent.task-pi-started', { root: scope.root, taskId, terminalKey, beside }).catch(console.error);
    return { href: livePiLink(ref), label: `Open Pi for ${taskId}` };
  }

  async function resumePi(token: string, sessionId: unknown, signal: AbortSignal): Promise<PiConversationResult> {
    if (!isPiLinkId(sessionId)) throw new Error('Provide the exact saved Pi session ID, not a path or a Herdr terminal ID.');
    const { scope, source: caller } = await identifyPiCaller(token);
    if (caller.session.kind !== 'pi-session') throw new Error('Only a lead Workspace Pi can open a saved conversation.');
    const source = await openSavedConversation(scope, sessionId, signal);
    await terminal.confirmConversationPeer(scope.root, source, sessionId, signal);
    const target = navigationSource(scope, source);
    await bus.publish('agent.pi-conversation-opened', { root: scope.root, ...target });
    return { link: { href: piConversationLink(sessionId), label: 'Open Pi conversation' }, reference: livePiLink(source) };
  }

  async function identifyCanvasCaller(token: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const { scope, source } = await identifyPiCaller(token);
    if (source.context.kind !== 'task') throw new Error('Canvas is available from a Pi terminal in that task.');
    const checkScope = () => {
      signal.throwIfAborted();
      if (active !== scope) throw new Error('The active workspace changed.');
    };
    checkScope();
    return { root: scope.root, taskId: source.context.id, checkScope };
  }
  const handlePiCanvas = createPiCanvasHandler(canvas, identifyCanvasCaller, options);

  async function capturePiCanvas(token: string, input: unknown, signal: AbortSignal) {
    const request = readCanvasScreenshotRequest(input);
    const { file } = request;
    const { root, taskId, checkScope } = await identifyCanvasCaller(token, signal);
    if (!options.captureCanvas) throw new Error('Canvas screenshots are unavailable in this app instance.');
    const snapshot = await canvas.read(root, taskId, file, checkScope);
    if (!snapshot) throw new Error('The Canvas document does not exist in this task.');
    const region = canvasScreenshotRegion(snapshot.diagram, request);
    if (region && !snapshot.diagram.nodes.length) throw new Error('The Canvas has no cards to capture.');
    const image = await options.captureCanvas({ root, taskId, file, snapshot, region }, signal);
    checkScope();
    return image;
  }

  async function addInboxCase(token: string, input: unknown) {
    const { scope, source } = await identifyPiCaller(token);
    const fields = readAgentInboxFields(input);
    const taskId = source.context.kind === 'task' ? source.context.id : undefined;
    await scope.inbox.add({ ...fields, taskId }, id => verifyInboxTask(scope.root, id));
  }

  async function reportAlert(token: string, input: AlertInput) {
    const { scope, source } = await identifyPiCaller(token);
    if (active !== scope) throw new Error('The active workspace changed.');
    const { snapshot, announce } = scope.alerts.report(source, input);
    publishAlerts(snapshot, announce);
  }

  function restartJiraSync() {
    const scope = active;
    if (!scope || !options.readJiraCredentials) return;
    scope.jira?.close();
    const { root } = scope;
    const jira = createJiraSync({ root, readCredentials: options.readJiraCredentials, request: options.jiraRequest, workspace,
      writeStatus: (id, reconcile) => withTagWrite(root, id, async () => {
        const edits = await reconcile();
        if (edits) return workspace.updateTags(root, id, edits);
      }),
      publish: (update) => {
        if (active === scope && scope.jira === jira) void bus.publish('jira.updated', update).catch(console.error);
      },
    });
    scope.jira = jira;
    void jira.refresh();
  }

  function deactivateWorkspace() {
    const previous = active;
    active = undefined;
    previous?.inboxConversations?.close();
    previous?.inbox.close();
    previous?.stopSettings?.();
    previous?.mcpPresentation.close();
    previous?.stopTasks?.();
    previous?.jira?.close();
    terminal.stopObserving();
    sync?.close();
    sync = undefined;
  }

  return {
    activateWorkspace(root: string) {
      if (active?.root === root) return;
      deactivateWorkspace();
      const inbox = createInbox(root, inboxStorage, snapshot => {
        if (active?.inbox === inbox) void bus.publish('inbox.changed', snapshot).catch(console.error);
      });
      const scope: NonNullable<typeof active> = { root, inbox, inboxPi: createPiInboxSource(), navigationSources: new Map(), alerts: createPiAlerts(root),
        mcpPresentation: createMcpAppPresentation(), mcpSettings: readMcpDisplaySettings(root) };
      active = scope;
      if (inboxDirectory) scope.inboxConversations = createInboxConversations(inboxDirectory(root), facts => {
        inbox.reconcile('pi-conversations', facts);
        void bus.publish('agent.activity-changed', root).catch(error => console.error('Could not deliver prompt activity:', error));
      });
      let browserCatalogRefresh = false;
      let browserCatalogDirty = false;
      async function refreshBrowserCatalog() {
        browserCatalogDirty = true;
        if (browserCatalogRefresh) return;
        browserCatalogRefresh = true;
        try {
          while (active === scope && browserCatalogDirty) {
            browserCatalogDirty = false;
            const reconcile = terminal.beginBrowserTaskRefresh(root);
            if (!reconcile) continue;
            try {
              const catalog = await workspace.listTasks(root);
              if (active === scope && catalog.root === root) await reconcile(catalog.tasks, 'refresh');
            } catch { /* An unavailable catalog is not proof of task removal. */ }
          }
        } finally { browserCatalogRefresh = false; }
      }
      scope.stopTasks = watchActiveTasks(root, (taskIds) => {
        if (active !== scope) return;
        // Observe task authority even without a renderer displaying it. At
        // most one read can be in flight, plus a coalesced follow-up.
        void refreshBrowserCatalog();
        void bus.publish('workspace.tasks-changed', { root, taskIds }).catch((error: unknown) => console.error('Could not deliver task changes:', error));
      }, (error) => console.error('Task observation failed; retrying:', error), (files) => {
        if (active === scope) void bus.publish('canvas.changed', { root, files }).catch((error: unknown) => console.error('Could not deliver canvas changes:', error));
      });
      scope.stopSettings = watchWorkspaceSettings(root, () => {
        if (active !== scope) return;
        scope.mcpSettings = readMcpDisplaySettings(root);
        void bus.publish('workspace.settings-changed', root).catch((error: unknown) => console.error('Could not deliver workspace settings change:', error));
      });
      sync = createRepositorySync(root, (status) => {
        if (active === scope) void bus.publish('repositories.changed', status).catch((error: unknown) => console.error('Could not deliver repository status:', error));
      });
      void sync.refresh();
      restartJiraSync();
      terminal.startObserving(root);
    },
    deactivateWorkspace,
    startNotifyEndpoint: async () => notify ? startNotifyEndpoint(notify, {
      reportAlert, addInboxCase, buildWorkspaceLink, startTaskPi, resumePi, capturePiCanvas, handlePiCanvas,
      async queryAgents(token, input) {
        const { scope, source } = await identifyPiCaller(token);
        return queryOpenAgents(source, terminal.openAgents(scope.root), input);
      },
      isPiAttended: token => !!active && !!options.isWindowAttentive?.() && terminal.isPiAttended(active.root, token),
    }) : undefined,
    recentPiConversations: (root: string) => bus.execute('pi.recent', root),
    getInbox: (root: string) => bus.execute('inbox.get', root),
    refreshInbox: () => active?.inbox.refresh(),
    addInboxItem: (root: string, input: unknown) => bus.execute('inbox.add', { root, input }),
    editInboxItem: (root: string, input: unknown) => bus.execute('inbox.edit', { root, input }),
    changeInbox: (root: string, input: unknown) => bus.execute('inbox.change', { root, input }),
    deleteInboxItem: (root: string, input: unknown) => bus.execute('inbox.delete', { root, input }),
    undoInboxDelete: (root: string, input: unknown) => bus.execute('inbox.undo-delete', { root, input }),
    setInboxNow: (root: string, input: unknown) => bus.execute('inbox.now', { root, input }),
    setInboxNowLimit: (root: string, input: unknown) => bus.execute('inbox.now-limit', { root, input }),
    moveInboxToEnd: (root: string, input: unknown) => bus.execute('inbox.move-to-end', { root, input }),
    openInboxItem: (root: string, input: unknown) => bus.execute('inbox.open', { root, input }),
    openPiLink: (root: string, link: PiNavigationLink) => bus.execute('pi.open-link', { root, link }),
    onTaskPiStarted: (listener: (event: TaskPiStarted) => void) => bus.subscribe('agent.task-pi-started', listener),
    onPiConversationOpened: (listener: (event: PiConversationOpened) => void) => bus.subscribe('agent.pi-conversation-opened', listener),
    onInboxChanged: (listener: (snapshot: InboxSnapshot) => void) => bus.subscribe('inbox.changed', listener),
    getPiAlerts: (root: string) => active?.root === root ? active.alerts.snapshot() : { root, revision: 0, alerts: [] },
    onPiAlertsChanged: (listener: (change: AlertsChanged) => void) => bus.subscribe('agent.alerts-changed', listener),
    markPiAlertsRead: (root: string) => { if (active?.root === root) publishAlerts(active.alerts.markRead()); },
    requestOpenPiAlert: (root: string, id: string) => { if (active?.root === root) publishAlerts(active.alerts.requestOpen(id)); },
    async openPiAlert(root: string, id: string) {
      const scope = active;
      const alert = scope?.root === root ? scope.alerts.get(id) : undefined;
      if (!scope || !alert) throw new Error('This alert is no longer available.');
      publishAlerts(scope.alerts.consumeOpen(id));
      publishAlerts(scope.alerts.markRead(id));
      const live = await terminal.isAlertSourceLive(alert.source).catch(() => false);
      if (active !== scope) throw new Error('The active workspace changed.');
      return { alert, live };
    },
    restartJiraSync,
    getJiraSyncStatus: (root: string) => bus.execute('jira.status', root),
    refreshJiraSync: (root: string) => bus.execute('jira.refresh', root),
    onJiraSyncUpdate: (listener: (update: JiraSyncUpdate) => void) => bus.subscribe('jira.updated', listener),
    onWorkspaceSettingsChanged: (listener: (root: string) => void) => bus.subscribe('workspace.settings-changed', listener),
    previewPiResponse: (attachment: string, ref: PiResponseRef) => bus.execute('pi.preview-response', { attachment, ref }),
    resolvePiFileLink: (attachment: string, href: string) => bus.execute('pi.resolve-file-link', { attachment, href }),
    getPiViewState: (attachment: string) => bus.execute('pi.view-state', attachment),
    exportPiHistory: (attachment: string, sessionId: string, directory: string) => bus.execute('pi.export-history', { attachment, sessionId, directory }),
    readPiHistory: (ref: PiHistoryRef) => bus.execute('pi.read-history', ref),
    appendPiHistoryDraft: (ref: PiHistoryRef, text: string) => bus.execute('pi.append-history-draft', { ...ref, text }),
    closePiMcpApp: (attachment: string, id: string) => bus.execute('pi.close-mcp-app', { attachment, id }),
    getSubagentMcpApps: (root: string, taskId: string) => bus.execute('pi.subagent-mcp-apps', { root, taskId }),
    closeSubagentMcpApp: (root: string, taskId: string, subagentId: string, id: string) => bus.execute('pi.close-subagent-mcp-app', { root, taskId, subagentId, id }),
    insertPiDraft: (root: string, taskId: string, text: string, target?: PiTarget) => bus.execute('pi.insert-draft', { root, taskId, text, target }),
    appendPiDraft: (root: string, taskId: string, text: string, target?: PiTarget) => bus.execute('pi.append-draft', { root, taskId, text, target }),
    async appendPiFileDraft(root: string, context: TerminalContext, ref: PiHistoryRef, path: string, checkWindow: () => void) {
      const scope = active;
      if (scope?.root !== root) throw new Error('Invalid workspace selection.');
      const channel = terminal.piDraftChannel(root, context, ref.attachment);
      const checkScope = () => {
        checkWindow();
        if (active !== scope || terminal.piDraftChannel(root, context, ref.attachment) !== channel) throw new Error('That Pi conversation is no longer available.');
      };
      const file = await files.draftFile(root, path);
      checkScope();
      return appendPiFileDraft(channel, ref.sessionId, file, checkScope);
    },
    getBackendStatus: () => bus.execute('backend.status', undefined),
    gitChanges: (root: string, id: string) => bus.execute('git.changes', { root, id }),
    gitPatch: (root: string, id: string, patch: PatchRequest) => bus.execute('git.patch', { root, id, patch }),
    listFiles: (root: string, taskId: string | null, path: string | null) => bus.execute('workspace.list-files', { root, taskId, path }),
    copyDroppedFiles(root: string, path: string, sources: unknown, checkWindow: () => void) {
      const scope = active;
      if (scope?.root !== root) throw new Error('Invalid workspace selection.');
      return files.copyDroppedFiles(root, path, sources, () => {
        checkWindow();
        if (active !== scope) throw new Error('The active workspace changed.');
      });
    },
    readFile: (root: string, path: string) => bus.execute('workspace.read-file', { root, path }),
    listCanvases: (root: string, id: string) => bus.execute('canvas.list', { root, id }),
    readCanvas: (root: string, id: string, file: CanvasFileName) => bus.execute('canvas.read', { root, id, file }),
    createCanvas: (root: string, id: string, file: CanvasFileName, example: boolean) => bus.execute('canvas.create', { root, id, file, example }),
    editCanvasItem: (root: string, id: string, file: CanvasFileName, revision: string, change: unknown) => bus.execute('canvas.edit', { root, id, file, revision, change }),
    moveCanvasNodes: (root: string, id: string, file: CanvasFileName, revision: string, positions: unknown) => bus.execute('canvas.move', { root, id, file, revision, positions }),
    repositories: {
      status: (root: string) => bus.execute('repositories.status', root),
      refresh: (root: string) => bus.execute('repositories.refresh', root),
      onChanged: (listener: (status: RepositoryStatus) => void) => bus.subscribe('repositories.changed', listener),
    },
    getWorkspaceSettings: (root: string) => bus.execute('workspace.settings', root),
    listTasks: (root: string) => bus.execute('workspace.list-tasks', root),
    onTasksChanged: (listener: (change: TasksChanged) => void) => bus.subscribe('workspace.tasks-changed', listener),
    onCanvasChanged: (listener: (change: CanvasesChanged) => void) => bus.subscribe('canvas.changed', listener),
    getFileVersion: (root: string, path: string) => bus.execute('workspace.file-version', { root, path }),
    updateTag: (root: string, id: string, action: 'add' | 'remove', tag: string) => bus.execute('workspace.update-tag', { root, id, action, tag }),
    readTask: (root: string, id: string) => bus.execute('workspace.read-task', { root, id }),
    listSubagents: terminal.listSubagents,
    subagentReplyPreview: (root: string, taskId: string, subagentId: string, ref: PiResponseRef) => bus.execute('pi.subagent-reply-preview', { root, taskId, subagentId, ref }),
    subagentReplies: (root: string, taskId: string, subagentId: string, ref?: SubagentReplySelection) => bus.execute('pi.subagent-replies', { root, taskId, subagentId, ref }),
    subagentDelegation: (root: string, taskId: string, subagentId: string, enabled?: boolean | 'reconnect') => bus.execute('pi.subagent-delegation', { root, taskId, subagentId, enabled }),
    subagentForwarding: (root: string, taskId: string, subagentId: string, enabled?: boolean) => bus.execute('pi.subagent-forwarding', { root, taskId, subagentId, enabled }),
    onSubagentsChanged: (listener: (root: string) => void) => bus.subscribe('agent.subagents-changed', listener),
    resolveDefaultAppFile,
    getTaskPromptTimes(root: string) {
      return active?.root === root && active.inboxConversations
        ? active.inboxConversations.taskPromptTimes() : new Map<string, number>();
    },
    getAgentActivity: terminal.getActivity,
    getAgentProcesses: terminal.getAgentProcesses,
    onTurnCompleted: (listener: (turn: CompletedTurn) => void) => bus.subscribe('agent.turn-completed', listener),
    onAgentActivityChanged: (listener: (root: string) => void) => bus.subscribe('agent.activity-changed', listener),
    terminal: {
      livePiReference: terminal.livePiReference,
      canRestartPi: terminal.canRestartPi,
      restartPi(root: string, attachment: string, confirm: RestartConfirmation) {
        const scope = active;
        if (scope?.root !== root) throw new Error('The active workspace changed.');
        return terminal.restartPi(root, attachment, confirm, async (sessionId) => {
          await scope.inboxConversations?.ready;
          if (active !== scope) throw new Error('The active workspace changed.');
          return scope.inboxConversations?.get(sessionId);
        });
      },
      browserChannelForAttachment: terminal.browserChannelForAttachment,
      browserLaunches: terminal.browserLaunches,
      isBrowserLaunchLive: terminal.isBrowserLaunchLive,
      watchBrowserTerminalEnd: terminal.watchBrowserTerminalEnd,
      read: terminal.read,
      write: terminal.write,
      resize: terminal.resize,
      updateColors: terminal.updateColors,
      setViewVisibility: terminal.setViewVisibility,
      detach: terminal.detach,
      detachAll: terminal.detachAll,
      attach: (request: AttachRequest) => bus.execute('terminal.attach', request),
      end: (id: string) => bus.execute('terminal.end', id),
    },
  };
}
