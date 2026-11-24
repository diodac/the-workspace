import { contextBridge, ipcRenderer } from 'electron';
import { channels } from '../shared/desktop-api';
import type { DesktopApi, TasksChanged } from '../shared/desktop-api';

const taskListeners = new Set<(change: TasksChanged) => void>();
function deliverTaskChange(_event: unknown, change: TasksChanged) {
  for (const listener of taskListeners) listener(change);
}

const api: DesktopApi = {
  getBackendStatus: () => ipcRenderer.invoke(channels.backendStatus),
  chooseWorkspace: () => ipcRenderer.invoke(channels.chooseWorkspace),
  restoreWorkspace: () => ipcRenderer.invoke(channels.restoreWorkspace),
  saveOpenTabs: (root, tabs, selectedTab) => ipcRenderer.invoke(channels.saveOpenTabs, root, tabs, selectedTab),
  showTabMenu: (root, x, y, canDetach = false, attachment) => ipcRenderer.invoke(channels.tabMenu, root, x, y, canDetach, attachment),
  listTasks: (root) => ipcRenderer.invoke(channels.listTasks, root),
  onTasksChanged: (listener) => {
    if (!taskListeners.size) ipcRenderer.on(channels.tasksChanged, deliverTaskChange);
    taskListeners.add(listener);
    return () => {
      taskListeners.delete(listener);
      if (!taskListeners.size) ipcRenderer.removeListener(channels.tasksChanged, deliverTaskChange);
    };
  },
  listFiles: (root, task, path) => ipcRenderer.invoke(channels.listFiles, root, task, path),
  readFile: (root, path) => ipcRenderer.invoke(channels.readFile, root, path),
  getFileVersion: (root, path) => ipcRenderer.invoke(channels.fileVersion, root, path),
  updateTag: (root, id, action, tag) => ipcRenderer.invoke(channels.updateTag, root, id, action, tag),
  openWebLink: href => ipcRenderer.invoke(channels.openWebLink, href),
  onOpenSettings: listener => {
    const open = () => listener();
    ipcRenderer.on(channels.openSettings, open);
    return () => { ipcRenderer.removeListener(channels.openSettings, open); };
  },
  getJiraSettings: () => ipcRenderer.invoke(channels.jiraSettings),
  saveJiraSettings: credentials => ipcRenderer.invoke(channels.jiraSaveSettings, credentials),
  removeJiraSettings: () => ipcRenderer.invoke(channels.jiraRemoveSettings),
  getJiraSyncStatus: root => ipcRenderer.invoke(channels.jiraSyncStatus, root),
  refreshJiraSync: root => ipcRenderer.invoke(channels.jiraRefresh, root),
  onJiraSyncUpdate: (listener) => {
    const changed = (_event: unknown, update: Parameters<typeof listener>[0]) => listener(update);
    ipcRenderer.on(channels.jiraSyncUpdate, changed);
    return () => { ipcRenderer.removeListener(channels.jiraSyncUpdate, changed); };
  },
  readTask: (root, id) => ipcRenderer.invoke(channels.readTask, root, id),
  attachTerminal: (root, context, target, size) => ipcRenderer.invoke(channels.attachTerminal, root, context, target, size),
  listSubagents: (root, task) => ipcRenderer.invoke(channels.subagents, root, task),
  onSubagentsChanged: (listener) => {
    const changed = () => listener();
    ipcRenderer.on(channels.subagentsChanged, changed);
    return () => { ipcRenderer.removeListener(channels.subagentsChanged, changed); };
  },
  readTerminal: (id) => ipcRenderer.invoke(channels.readTerminal, id),
  previewPiResponse: (id, href) => ipcRenderer.invoke(channels.previewPiResponse, id, href),
  getPiViewState: (id) => ipcRenderer.invoke(channels.getPiViewState, id),
  closePiMcpApp: (attachment, id) => ipcRenderer.invoke(channels.closePiMcpApp, attachment, id),
  insertPiDraft: (root, taskId, text, target) => ipcRenderer.invoke(channels.insertPiDraft, root, taskId, text, target),
  appendPiDraft: (root, taskId, text, target) => ipcRenderer.invoke(channels.appendPiDraft, root, taskId, text, target),
  writeTerminal: (id, text) => ipcRenderer.invoke(channels.writeTerminal, id, text),
  resizeTerminal: (id, size) => ipcRenderer.invoke(channels.resizeTerminal, id, size),
  detachTerminal: (id) => ipcRenderer.invoke(channels.detachTerminal, id),
  endTerminal: (id) => ipcRenderer.invoke(channels.endTerminal, id),
  getRepositoryStatus: (root) => ipcRenderer.invoke(channels.repositoryStatus, root),
  refreshRepositories: (root) => ipcRenderer.invoke(channels.repositoryRefresh, root),
  onRepositoryStatusChanged: (listener) => {
    const changed = (_event: unknown, status: Parameters<typeof listener>[0]) => listener(status);
    ipcRenderer.on(channels.repositoryChanged, changed);
    return () => { ipcRenderer.removeListener(channels.repositoryChanged, changed); };
  },
  samplePerformance: () => ipcRenderer.invoke(channels.performanceSample),
  getWorkspaceSettings: (root) => ipcRenderer.invoke(channels.workspaceSettings, root),
  onWorkspaceSettingsChanged: (listener) => {
    const changed = () => listener();
    ipcRenderer.on(channels.workspaceSettingsChanged, changed);
    return () => { ipcRenderer.removeListener(channels.workspaceSettingsChanged, changed); };
  },
  getAgentActivity: (root) => ipcRenderer.invoke(channels.agentActivity, root),
  onAgentActivityChanged: (listener) => {
    const changed = () => listener();
    ipcRenderer.on(channels.agentActivityChanged, changed);
    return () => { ipcRenderer.removeListener(channels.agentActivityChanged, changed); };
  },
};

contextBridge.exposeInMainWorld('workspace', api);
