import { contextBridge, ipcRenderer } from 'electron';
import { channels } from '../shared/desktop-api';
import type { DesktopApi } from '../shared/desktop-api';

const api: DesktopApi = {
  getBackendStatus: () => ipcRenderer.invoke(channels.backendStatus),
  chooseWorkspace: () => ipcRenderer.invoke(channels.chooseWorkspace),
  restoreWorkspace: () => ipcRenderer.invoke(channels.restoreWorkspace),
  readTask: (root, id) => ipcRenderer.invoke(channels.readTask, root, id),
  attachTerminal: (root, task, program, size) => ipcRenderer.invoke(channels.attachTerminal, root, task, program, size),
  readTerminal: (id) => ipcRenderer.invoke(channels.readTerminal, id),
  writeTerminal: (id, text) => ipcRenderer.invoke(channels.writeTerminal, id, text),
  resizeTerminal: (id, size) => ipcRenderer.invoke(channels.resizeTerminal, id, size),
  detachTerminal: (id) => ipcRenderer.invoke(channels.detachTerminal, id),
  endTerminal: (id) => ipcRenderer.invoke(channels.endTerminal, id),
  getAgentActivity: (root) => ipcRenderer.invoke(channels.agentActivity, root),
  onAgentActivityChanged: (listener) => {
    const changed = () => listener();
    ipcRenderer.on(channels.agentActivityChanged, changed);
    return () => { ipcRenderer.removeListener(channels.agentActivityChanged, changed); };
  },
};

contextBridge.exposeInMainWorld('workspace', api);
