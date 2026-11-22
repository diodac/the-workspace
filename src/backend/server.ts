import type { BackendStatus, FileDirectory, TaskDetail, TextFile, TerminalProgram, TerminalSize, WorkspaceCatalog } from '../shared/desktop-api';
import type { RepositoryStatus } from '../shared/runtime-status';
import { createRepositorySync } from './repository-sync';
import { readTagSettings } from './tag-settings';
import { MessageBus } from './message-bus';
import { createWorkspaceFiles } from './workspace-files';
import { createWorkspaceCli } from './workspace-cli';
import type { WorkspaceReader } from './workspace-cli';
import { createTerminalSessions } from './terminal/sessions';

type AttachRequest = { root: string; taskId: string; program: TerminalProgram; size: TerminalSize };

type Commands = {
  'backend.status': { request: undefined; response: BackendStatus };
  'repositories.status': { request: string; response: RepositoryStatus | null };
  'repositories.refresh': { request: string; response: void };
  'workspace.tag-settings': { request: string; response: Awaited<ReturnType<typeof readTagSettings>> };
  'workspace.list-tasks': { request: string; response: WorkspaceCatalog };
  'workspace.list-files': { request: { root: string; taskId: string; path: string | null }; response: FileDirectory };
  'workspace.read-file': { request: { root: string; path: string }; response: TextFile };
  'workspace.read-task': { request: { root: string; id: string }; response: TaskDetail };
  'terminal.attach': { request: AttachRequest; response: string };
  'terminal.end': { request: string; response: void };
};

export function createServer(workspace: WorkspaceReader = createWorkspaceCli(), options: { profile?: string; questionExtension?: string } = {}) {
  type CompletedTurn = { root: string; taskId: string };
  const bus = new MessageBus<Commands, { 'agent.activity-changed': string; 'agent.turn-completed': CompletedTurn; 'repositories.changed': RepositoryStatus }>();
  let sync: ReturnType<typeof createRepositorySync> | undefined;
  bus.register('repositories.status', (root) => {
    const status = sync?.snapshot();
    return status?.root === root ? status : null;
  });
  bus.register('repositories.refresh', (root) => {
    if (sync?.snapshot().root === root) void sync.refresh();
  });
  const files = createWorkspaceFiles(workspace);
  bus.register('workspace.list-files', ({ root, taskId, path }) => files.list(root, taskId, path));
  bus.register('workspace.read-file', ({ root, path }) => files.read(root, path));
  bus.register('workspace.tag-settings', readTagSettings);
  bus.register('backend.status', () => ({ state: 'ready' }));
  bus.register('workspace.read-task', async ({ root, id }) => {
    const { directory: _directory, ...detail } = await workspace.readTask(root, id);
    return detail;
  });
  const terminal = createTerminalSessions(workspace, options.profile ?? 'standalone', options.questionExtension, (root) => {
    void bus.publish('agent.activity-changed', root).catch((error: unknown) => console.error('Could not deliver agent activity:', error));
  }, (root, taskId) => {
    void bus.publish('agent.turn-completed', { root, taskId }).catch((error: unknown) => console.error('Could not deliver completed turn:', error));
  });
  bus.register('workspace.list-tasks', async (root) => {
    const catalog = await workspace.listTasks(root);
    // An unavailable terminal provider must not prevent opening a workspace.
    void terminal.restoreActivity(catalog).catch(() => {});
    return { root: catalog.root, tasks: catalog.tasks.map(({ directory: _directory, ...task }) => task) };
  });
  bus.register('terminal.attach', ({ root, taskId, program, size }) => terminal.attach(root, taskId, program, size));
  bus.register('terminal.end', (id) => terminal.end(id));

  return {
    getBackendStatus: () => bus.execute('backend.status', undefined),
    listFiles: (root: string, taskId: string, path: string | null) => bus.execute('workspace.list-files', { root, taskId, path }),
    readFile: (root: string, path: string) => bus.execute('workspace.read-file', { root, path }),
    repositories: {
      start(root: string) {
        sync?.close();
        sync = createRepositorySync(root, (status) => {
          void bus.publish('repositories.changed', status).catch((error: unknown) => console.error('Could not deliver repository status:', error));
        });
        void sync.refresh();
      },
      stop() { sync?.close(); sync = undefined; },
      status: (root: string) => bus.execute('repositories.status', root),
      refresh: (root: string) => bus.execute('repositories.refresh', root),
      onChanged: (listener: (status: RepositoryStatus) => void) => bus.subscribe('repositories.changed', listener),
    },
    getTagSettings: (root: string) => bus.execute('workspace.tag-settings', root),
    listTasks: (root: string) => bus.execute('workspace.list-tasks', root),
    readTask: (root: string, id: string) => bus.execute('workspace.read-task', { root, id }),
    getAgentActivity: terminal.getActivity,
    getAgentPids: terminal.getAgentPids,
    onTurnCompleted: (listener: (turn: CompletedTurn) => void) => bus.subscribe('agent.turn-completed', listener),
    onAgentActivityChanged: (listener: (root: string) => void) => bus.subscribe('agent.activity-changed', listener),
    terminal: {
      read: terminal.read,
      write: terminal.write,
      resize: terminal.resize,
      detach: terminal.detach,
      detachAll: terminal.detachAll,
      stopObservers: terminal.stopObservers,
      attach: (request: AttachRequest) => bus.execute('terminal.attach', request),
      end: (id: string) => bus.execute('terminal.end', id),
    },
  };
}
