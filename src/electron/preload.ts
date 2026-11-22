import { contextBridge, ipcRenderer } from 'electron';
import { channels } from '../shared/desktop-api';
import type { DesktopApi } from '../shared/desktop-api';

const api: DesktopApi = {
  getBackendStatus: () => ipcRenderer.invoke(channels.backendStatus),
  chooseWorkspace: () => ipcRenderer.invoke(channels.chooseWorkspace),
  restoreWorkspace: () => ipcRenderer.invoke(channels.restoreWorkspace),
  saveOpenTabs: (root, ids) => ipcRenderer.invoke(channels.saveOpenTabs, root, ids),
  listFiles: (root, task, path) => ipcRenderer.invoke(channels.listFiles, root, task, path),
  readFile: (root, path) => ipcRenderer.invoke(channels.readFile, root, path),
  readTask: (root, id) => ipcRenderer.invoke(channels.readTask, root, id),
  attachTerminal: (root, task, program, size) => ipcRenderer.invoke(channels.attachTerminal, root, task, program, size),
  readTerminal: (id) => ipcRenderer.invoke(channels.readTerminal, id),
  previewPiResponse: (id, href) => ipcRenderer.invoke(channels.previewPiResponse, id, href),
  insertPiDraft: (root, taskId, text) => ipcRenderer.invoke(channels.insertPiDraft, root, taskId, text),
  appendPiDraft: (root, taskId, text) => ipcRenderer.invoke(channels.appendPiDraft, root, taskId, text),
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
