import type { BackendStatus, FileDirectory, JiraSyncUpdate, PiResponseRef, TaskDetail, TasksChanged, TextFile, PiTarget, TerminalContext, TerminalSize, TerminalTarget, WorkspaceCatalog } from '../shared/desktop-api';
import type { JiraSyncStatus, RepositoryStatus } from '../shared/runtime-status';
import { createRepositorySync } from './repository-sync';
import { createJiraSync } from './jira-sync';
import { readWorkspaceSettings, watchWorkspaceSettings } from './workspace-settings';
import { MessageBus } from './message-bus';
import { createWorkspaceFiles } from './workspace-files';
import { watchActiveTasks } from './task-watcher';
import { createWorkspaceCli } from './workspace-cli';
import type { WorkspaceReader, WorkspaceWriter } from './workspace-cli';
import { createTerminalSessions } from './terminal/sessions';
import { appendPiDraft, closePiMcpApp, insertPiDraft, readPiViewState, readPiResponse } from './terminal/pi-channel';
import { herdrProvider } from './terminal/herdr-provider';
import type { TerminalProvider } from './terminal/provider';

type AttachRequest = { root: string; context: TerminalContext; target: TerminalTarget; size: TerminalSize };

type Commands = {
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
  'workspace.update-tag': { request: { root: string; id: string; action: 'add' | 'remove'; tag: string }; response: string[] };
  'workspace.read-task': { request: { root: string; id: string }; response: TaskDetail };
  'terminal.attach': { request: AttachRequest; response: string };
  'terminal.end': { request: string; response: void };
  'pi.preview-response': { request: { attachment: string; ref: PiResponseRef }; response: string };
  'pi.view-state': { request: string; response: Awaited<ReturnType<typeof readPiViewState>> };
  'pi.close-mcp-app': { request: { attachment: string; id: string }; response: void };
  'pi.insert-draft': { request: { root: string; taskId: string; text: string; target?: PiTarget }; response: void };
  'pi.append-draft': Commands['pi.insert-draft'];
};

export function createServer(workspace: WorkspaceReader & WorkspaceWriter = createWorkspaceCli(), options: { profile?: string; terminalProfileId?: string; readJiraCredentials?: Parameters<typeof createJiraSync>[0]['readCredentials']; jiraRequest?: Parameters<typeof createJiraSync>[0]['request']; questionExtension?: string; previewExtension?: string; delegationExtension?: string; terminalProvider?: TerminalProvider } = {}) {
  type CompletedTurn = { root: string; taskId: string };
  const bus = new MessageBus<Commands, { 'agent.activity-changed': string; 'agent.subagents-changed': string; 'agent.turn-completed': CompletedTurn; 'repositories.changed': RepositoryStatus; 'workspace.settings-changed': string; 'workspace.tasks-changed': TasksChanged; 'jira.updated': JiraSyncUpdate }>();
  let sync: ReturnType<typeof createRepositorySync> | undefined;
  let active: { root: string; stopSettings?: () => void; stopTasks?: () => void; jira?: ReturnType<typeof createJiraSync> } | undefined;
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
  const files = createWorkspaceFiles(workspace);
  bus.register('workspace.list-files', ({ root, taskId, path }) => files.list(root, taskId, path));
  bus.register('workspace.read-file', ({ root, path }) => files.read(root, path));
  bus.register('workspace.file-version', ({ root, path }) => files.version(root, path));
  bus.register('workspace.settings', readWorkspaceSettings);
  bus.register('backend.status', () => ({ state: 'ready' }));
  bus.register('workspace.update-tag', ({ root, id, action, tag }) => withTagWrite(root, id, () => workspace.updateTags(root, id, { [action]: [tag] })));
  bus.register('workspace.read-task', async ({ root, id }) => {
    const { directory: _directory, ...detail } = await workspace.readTask(root, id);
    return detail;
  });
  const terminal = createTerminalSessions(options.terminalProvider ?? herdrProvider, workspace, options.profile ?? 'standalone', { questions: options.questionExtension, preview: options.previewExtension, delegation: options.delegationExtension }, (root) => {
    void bus.publish('agent.activity-changed', root).catch((error: unknown) => console.error('Could not deliver agent activity:', error));
  }, (root, taskId) => {
    void bus.publish('agent.turn-completed', { root, taskId }).catch((error: unknown) => console.error('Could not deliver completed turn:', error));
  }, (root) => {
    void bus.publish('agent.subagents-changed', root).catch((error: unknown) => console.error('Could not deliver subagent activity:', error));
  }, options.terminalProfileId);
  bus.register('workspace.list-tasks', async (root) => {
    const catalog = await workspace.listTasks(root);
    return { root: catalog.root, tasks: catalog.tasks.map(({ directory: _directory, ...task }) => task) };
  });
  bus.register('terminal.attach', ({ root, context, target, size }) => terminal.attach(root, context, target, size));
  bus.register('terminal.end', (id) => terminal.end(id));
  bus.register('pi.preview-response', ({ attachment, ref }) => readPiResponse(terminal.piChannelForAttachment(attachment), ref));
  bus.register('pi.view-state', (attachment) => readPiViewState(terminal.piChannelForAttachment(attachment)));
  bus.register('pi.close-mcp-app', ({ attachment, id }) => closePiMcpApp(terminal.piChannelForAttachment(attachment), id));
  bus.register('pi.insert-draft', async ({ root, taskId, text, target }) => insertPiDraft(await terminal.findPiChannel(root, taskId, target), text));
  bus.register('pi.append-draft', async ({ root, taskId, text, target }) => appendPiDraft(await terminal.findPiChannel(root, taskId, target), text));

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
    previous?.stopSettings?.();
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
      const scope: NonNullable<typeof active> = { root };
      active = scope;
      scope.stopTasks = watchActiveTasks(root, (taskIds) => {
        if (active === scope) void bus.publish('workspace.tasks-changed', { root, taskIds }).catch((error: unknown) => console.error('Could not deliver task changes:', error));
      }, (error) => console.error('Task observation failed; retrying:', error));
      scope.stopSettings = watchWorkspaceSettings(root, () => {
        if (active === scope) void bus.publish('workspace.settings-changed', root).catch((error: unknown) => console.error('Could not deliver workspace settings change:', error));
      });
      sync = createRepositorySync(root, (status) => {
        if (active === scope) void bus.publish('repositories.changed', status).catch((error: unknown) => console.error('Could not deliver repository status:', error));
      });
      void sync.refresh();
      restartJiraSync();
      terminal.startObserving(root);
    },
    deactivateWorkspace,
    restartJiraSync,
    getJiraSyncStatus: (root: string) => bus.execute('jira.status', root),
    refreshJiraSync: (root: string) => bus.execute('jira.refresh', root),
    onJiraSyncUpdate: (listener: (update: JiraSyncUpdate) => void) => bus.subscribe('jira.updated', listener),
    onWorkspaceSettingsChanged: (listener: (root: string) => void) => bus.subscribe('workspace.settings-changed', listener),
    previewPiResponse: (attachment: string, ref: PiResponseRef) => bus.execute('pi.preview-response', { attachment, ref }),
    getPiViewState: (attachment: string) => bus.execute('pi.view-state', attachment),
    closePiMcpApp: (attachment: string, id: string) => bus.execute('pi.close-mcp-app', { attachment, id }),
    insertPiDraft: (root: string, taskId: string, text: string, target?: PiTarget) => bus.execute('pi.insert-draft', { root, taskId, text, target }),
    appendPiDraft: (root: string, taskId: string, text: string, target?: PiTarget) => bus.execute('pi.append-draft', { root, taskId, text, target }),
    getBackendStatus: () => bus.execute('backend.status', undefined),
    listFiles: (root: string, taskId: string | null, path: string | null) => bus.execute('workspace.list-files', { root, taskId, path }),
    readFile: (root: string, path: string) => bus.execute('workspace.read-file', { root, path }),
    repositories: {
      status: (root: string) => bus.execute('repositories.status', root),
      refresh: (root: string) => bus.execute('repositories.refresh', root),
      onChanged: (listener: (status: RepositoryStatus) => void) => bus.subscribe('repositories.changed', listener),
    },
    getWorkspaceSettings: (root: string) => bus.execute('workspace.settings', root),
    listTasks: (root: string) => bus.execute('workspace.list-tasks', root),
    onTasksChanged: (listener: (change: TasksChanged) => void) => bus.subscribe('workspace.tasks-changed', listener),
    getFileVersion: (root: string, path: string) => bus.execute('workspace.file-version', { root, path }),
    updateTag: (root: string, id: string, action: 'add' | 'remove', tag: string) => bus.execute('workspace.update-tag', { root, id, action, tag }),
    readTask: (root: string, id: string) => bus.execute('workspace.read-task', { root, id }),
    listSubagents: terminal.listSubagents,
    onSubagentsChanged: (listener: (root: string) => void) => bus.subscribe('agent.subagents-changed', listener),
    getAgentActivity: terminal.getActivity,
    getAgentProcesses: terminal.getAgentProcesses,
    onTurnCompleted: (listener: (turn: CompletedTurn) => void) => bus.subscribe('agent.turn-completed', listener),
    onAgentActivityChanged: (listener: (root: string) => void) => bus.subscribe('agent.activity-changed', listener),
    terminal: {
      livePiReference: terminal.livePiReference,
      read: terminal.read,
      write: terminal.write,
      resize: terminal.resize,
      detach: terminal.detach,
      detachAll: terminal.detachAll,
      attach: (request: AttachRequest) => bus.execute('terminal.attach', request),
      end: (id: string) => bus.execute('terminal.end', id),
    },
  };
}
