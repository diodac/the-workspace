import type { BackendStatus, TaskDetail, TerminalProgram, TerminalSize, WorkspaceCatalog } from '../shared/desktop-api';
import { MessageBus } from './message-bus';
import { createWorkspaceCli } from './workspace-cli';
import type { WorkspaceReader } from './workspace-cli';
import { createTerminalSessions } from './terminal/sessions';

type AttachRequest = { root: string; taskId: string; program: TerminalProgram; size: TerminalSize };

type Commands = {
  'backend.status': { request: undefined; response: BackendStatus };
  'workspace.list-tasks': { request: string; response: WorkspaceCatalog };
  'workspace.read-task': { request: { root: string; id: string }; response: TaskDetail };
  'terminal.attach': { request: AttachRequest; response: string };
  'terminal.end': { request: string; response: void };
};

export function createServer(workspace: WorkspaceReader = createWorkspaceCli(), options: { profile?: string; questionExtension?: string } = {}) {
  const bus = new MessageBus<Commands, { 'agent.activity-changed': string }>();
  bus.register('backend.status', () => ({ state: 'ready' }));
  bus.register('workspace.read-task', async ({ root, id }) => {
    const { directory: _directory, ...detail } = await workspace.readTask(root, id);
    return detail;
  });
  const terminal = createTerminalSessions(workspace, options.profile ?? 'standalone', options.questionExtension, (root) => {
    void bus.publish('agent.activity-changed', root).catch((error: unknown) => console.error('Could not deliver agent activity:', error));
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
    listTasks: (root: string) => bus.execute('workspace.list-tasks', root),
    readTask: (root: string, id: string) => bus.execute('workspace.read-task', { root, id }),
    getAgentActivity: terminal.getActivity,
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
