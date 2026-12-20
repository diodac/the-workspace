import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { channels } from '../shared/desktop-api';
import type { DesktopApi, TasksChanged } from '../shared/desktop-api';
import type { CanvasesChanged } from '../shared/canvas.mts';
import { maxDroppedFiles } from '../shared/workspace-file-drop';

// Keep OS paths inside the isolated preload. The renderer can only consume a
// trusted drop on its Files list, once and during that event's native dispatch.
type NativeFileDrop = { root: string; path: string; paths?: string[]; error?: string };
let pendingFileDrop: NativeFileDrop | undefined;
window.addEventListener('drop', event => {
  pendingFileDrop = undefined;
  const list = event.target instanceof Element && event.target.closest<HTMLElement>('[data-file-drop-root][data-file-drop-directory]');
  const files = event.dataTransfer?.files;
  if (!event.isTrusted || !list || !files?.length) return;
  const pending: NativeFileDrop = { root: list.dataset.fileDropRoot!, path: list.dataset.fileDropDirectory! };
  if (files.length > maxDroppedFiles) pending.error = `Drop at most ${maxDroppedFiles} files at once.`;
  else {
    const paths = Array.from(files, file => webUtils.getPathForFile(file));
    if (paths.some(path => !path)) pending.error = 'Only files dragged from the system file manager can be copied.';
    else pending.paths = paths;
  }
  pendingFileDrop = pending;
  setTimeout(() => { if (pendingFileDrop === pending) pendingFileDrop = undefined; }, 0);
}, { capture: true });

const taskListeners = new Set<(change: TasksChanged) => void>();
function deliverTaskChange(_event: unknown, change: TasksChanged) {
  for (const listener of taskListeners) listener(change);
}
const canvasListeners = new Set<(change: CanvasesChanged) => void>();
function deliverCanvasChange(_event: unknown, change: CanvasesChanged) {
  for (const listener of canvasListeners) listener(change);
}

const api: DesktopApi = {
  recentPiConversations: root => ipcRenderer.invoke(channels.recentPiConversations, root),
  getInbox: root => ipcRenderer.invoke(channels.inbox, root),
  addInboxItem: (root, draft) => ipcRenderer.invoke(channels.inboxAdd, root, draft),
  editInboxItem: (root, edit) => ipcRenderer.invoke(channels.inboxEdit, root, edit),
  changeInbox: (root, change) => ipcRenderer.invoke(channels.inboxChange, root, change),
  deleteInboxItem: (root, ref) => ipcRenderer.invoke(channels.inboxDelete, root, ref),
  undoInboxDelete: (root, ref) => ipcRenderer.invoke(channels.inboxUndoDelete, root, ref),
  setInboxNow: (root, change) => ipcRenderer.invoke(channels.inboxNow, root, change),
  setInboxNowLimit: (root, limit) => ipcRenderer.invoke(channels.inboxNowLimit, root, limit),
  moveInboxToEnd: (root, ref) => ipcRenderer.invoke(channels.inboxMoveToEnd, root, ref),
  openInboxItem: (root, ref) => ipcRenderer.invoke(channels.inboxOpen, root, ref),
  openPiLink: (root, href) => ipcRenderer.invoke(channels.openPiLink, root, href),
  onTaskPiStarted: listener => {
    const started = (_event: unknown, update: Parameters<typeof listener>[0]) => listener(update);
    ipcRenderer.on(channels.taskPiStarted, started);
    return () => { ipcRenderer.removeListener(channels.taskPiStarted, started); };
  },
  onPiConversationOpened: listener => {
    const opened = (_event: unknown, update: Parameters<typeof listener>[0]) => listener(update);
    ipcRenderer.on(channels.piConversationOpened, opened);
    return () => { ipcRenderer.removeListener(channels.piConversationOpened, opened); };
  },
  onInboxChanged: listener => {
    const changed = (_event: unknown, update: Parameters<typeof listener>[0]) => listener(update);
    ipcRenderer.on(channels.inboxChanged, changed);
    return () => { ipcRenderer.removeListener(channels.inboxChanged, changed); };
  },
  getPiAlerts: root => ipcRenderer.invoke(channels.piAlerts, root),
  markPiAlertsRead: root => ipcRenderer.invoke(channels.piAlertsRead, root),
  openPiAlert: (root, id) => ipcRenderer.invoke(channels.openPiAlert, root, id),
  onPiAlertsChanged: (listener) => {
    const changed = (_event: unknown, update: Parameters<typeof listener>[0]) => listener(update);
    ipcRenderer.on(channels.piAlertsChanged, changed);
    return () => { ipcRenderer.removeListener(channels.piAlertsChanged, changed); };
  },
  getBackendStatus: () => ipcRenderer.invoke(channels.backendStatus),
  chooseWorkspace: () => ipcRenderer.invoke(channels.chooseWorkspace),
  restoreWorkspace: () => ipcRenderer.invoke(channels.restoreWorkspace),
  saveOpenTabs: (root, tabs, selectedTab, colors) => ipcRenderer.invoke(channels.saveOpenTabs, root, tabs, selectedTab, colors),
  showTabMenu: (root, x, y, canDetach = false, attachment, canvasFiles, screenKind) => ipcRenderer.invoke(channels.tabMenu, root, x, y, canDetach, attachment, canvasFiles, screenKind),
  listTasks: (root) => ipcRenderer.invoke(channels.listTasks, root),
  onTasksChanged: (listener) => {
    if (!taskListeners.size) ipcRenderer.on(channels.tasksChanged, deliverTaskChange);
    taskListeners.add(listener);
    return () => {
      taskListeners.delete(listener);
      if (!taskListeners.size) ipcRenderer.removeListener(channels.tasksChanged, deliverTaskChange);
    };
  },
  gitChanges: (root, task) => ipcRenderer.invoke(channels.gitChanges, root, task),
  gitPatch: (root, task, request) => ipcRenderer.invoke(channels.gitPatch, root, task, request),
  openWorkspaceFile: (root, path) => ipcRenderer.invoke(channels.openWorkspaceFile, root, path),
  listFiles: (root, task, path) => ipcRenderer.invoke(channels.listFiles, root, task, path),
  async copyDroppedFiles(root, path) {
    const drop = pendingFileDrop;
    pendingFileDrop = undefined;
    if (!drop || drop.root !== root || drop.path !== path) throw new Error('Copy requires a file drop onto this folder.');
    if (!drop.paths) throw new Error(drop.error ?? 'No files to copy.');
    return ipcRenderer.invoke(channels.copyDroppedFiles, root, path, drop.paths);
  },
  readFile: (root, path) => ipcRenderer.invoke(channels.readFile, root, path),
  getFileVersion: (root, path) => ipcRenderer.invoke(channels.fileVersion, root, path),
  onCanvasChanged: (listener) => {
    if (!canvasListeners.size) ipcRenderer.on(channels.canvasChanged, deliverCanvasChange);
    canvasListeners.add(listener);
    return () => {
      canvasListeners.delete(listener);
      if (!canvasListeners.size) ipcRenderer.removeListener(channels.canvasChanged, deliverCanvasChange);
    };
  },
  onCanvasOpenRequested: listener => {
    const open = (_event: unknown, request: Parameters<typeof listener>[0]) => listener(request);
    ipcRenderer.on(channels.canvasOpenRequested, open);
    return () => { ipcRenderer.removeListener(channels.canvasOpenRequested, open); };
  },
  listCanvases: (root, taskId) => ipcRenderer.invoke(channels.listCanvases, root, taskId),
  readCanvas: (root, taskId, file) => ipcRenderer.invoke(channels.readCanvas, root, taskId, file),
  createCanvas: (root, taskId, file, example) => ipcRenderer.invoke(channels.createCanvas, root, taskId, file, example),
  editCanvasItem: (root, taskId, file, revision, change) => ipcRenderer.invoke(channels.editCanvasItem, root, taskId, file, revision, change),
  moveCanvasNodes: (root, taskId, file, revision, positions) => ipcRenderer.invoke(channels.moveCanvasNodes, root, taskId, file, revision, positions),
  updateTag: (root, id, action, tag) => ipcRenderer.invoke(channels.updateTag, root, id, action, tag),
  openWebLink: href => ipcRenderer.invoke(channels.openWebLink, href),
  openMcpAppLink: (source, href, modified, bounds) => ipcRenderer.invoke(channels.openMcpAppLink, source, href, modified, bounds),
  onOpenSettings: listener => {
    const open = () => listener();
    ipcRenderer.on(channels.openSettings, open);
    return () => { ipcRenderer.removeListener(channels.openSettings, open); };
  },
  onApplicationMenuCommand: (listener) => {
    const run = (_event: unknown, command: Parameters<typeof listener>[0]) => listener(command);
    ipcRenderer.on(channels.applicationMenuCommand, run);
    return () => { ipcRenderer.removeListener(channels.applicationMenuCommand, run); };
  },
  updateApplicationMenu: (state) => ipcRenderer.invoke(channels.applicationMenuState, state),
  getPiRecommendations: () => ipcRenderer.invoke(channels.piRecommendations),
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
  browserCommand: (scope, command) => ipcRenderer.invoke(channels.browserCommand, scope, command),
  confirmBrowserPlacement: (scope) => ipcRenderer.invoke(channels.confirmBrowserPlacement, scope),
  canvasCommand: (root, id, command) => ipcRenderer.invoke(channels.canvasCommand, root, id, command),
  htmlPreviewCommand: (root, id, command) => ipcRenderer.invoke(channels.htmlPreviewCommand, root, id, command),
  browserPopupCommand: (scope, command) => ipcRenderer.invoke(channels.browserPopupCommand, scope, command),
  openBrowserExternally: (scope, page) => {
    if (!navigator.userActivation.isActive) return Promise.reject(new Error('Use the Browser toolbar to open this page.'));
    return ipcRenderer.invoke(channels.openBrowserExternally, scope, page);
  },
  browserHistory: (root) => ipcRenderer.invoke(channels.browserHistory, root),
  clearBrowserHistory: (root) => ipcRenderer.invoke(channels.clearBrowserHistory, root),
  onBrowserHistoryChanged: (listener) => {
    const changed = (_event: unknown, root: string) => listener(root);
    ipcRenderer.on(channels.browserHistoryChanged, changed);
    return () => { ipcRenderer.removeListener(channels.browserHistoryChanged, changed); };
  },
  onBrowserChanged: (listener) => {
    const changed = (_event: unknown, state: Parameters<typeof listener>[0]) => listener(state);
    ipcRenderer.on(channels.browserChanged, changed);
    return () => { ipcRenderer.removeListener(channels.browserChanged, changed); };
  },
  onBrowserFind: (listener) => {
    const found = (_event: unknown, message: Parameters<typeof listener>[0]) => listener(message);
    ipcRenderer.on(channels.browserFind, found);
    return () => { ipcRenderer.removeListener(channels.browserFind, found); };
  },
  onBrowserOpenRequest: (listener) => {
    const open = (_event: unknown, request: Parameters<typeof listener>[0]) => listener(request);
    ipcRenderer.on(channels.browserOpenRequest, open);
    return () => { ipcRenderer.removeListener(channels.browserOpenRequest, open); };
  },
  attachTerminal: (root, context, target, size, colors) => ipcRenderer.invoke(channels.attachTerminal, root, context, target, size, colors),
  listSubagents: (root, task) => ipcRenderer.invoke(channels.subagents, root, task),
  subagentReplyPreview: (root, task, id, ref) => ipcRenderer.invoke(channels.subagentReplyPreview, root, task, id, ref),
  subagentReplies: (root, task, id, ref) => ipcRenderer.invoke(channels.subagentReplies, root, task, id, ref),
  subagentDelegation: (root, task, id, enabled) => ipcRenderer.invoke(channels.subagentDelegation, root, task, id, enabled),
  subagentForwarding: (root, task, id, enabled) => ipcRenderer.invoke(channels.subagentForwarding, root, task, id, enabled),
  onSubagentsChanged: (listener) => {
    const changed = () => listener();
    ipcRenderer.on(channels.subagentsChanged, changed);
    return () => { ipcRenderer.removeListener(channels.subagentsChanged, changed); };
  },
  readTerminal: (id) => ipcRenderer.invoke(channels.readTerminal, id),
  previewPiResponse: (id, href) => ipcRenderer.invoke(channels.previewPiResponse, id, href),
  resolvePiFileLink: (id, href) => ipcRenderer.invoke(channels.resolvePiFileLink, id, href),
  getPiViewState: (id) => ipcRenderer.invoke(channels.getPiViewState, id),
  openPiHistory: (id, sessionId) => ipcRenderer.invoke(channels.openPiHistory, id, sessionId),
  readPiHistory: (ref) => ipcRenderer.invoke(channels.readPiHistory, ref),
  appendPiHistoryDraft: (ref, text) => ipcRenderer.invoke(channels.appendPiHistoryDraft, ref, text),
  closePiMcpApp: (attachment, id) => ipcRenderer.invoke(channels.closePiMcpApp, attachment, id),
  getSubagentMcpApps: (root, taskId) => ipcRenderer.invoke(channels.getSubagentMcpApps, root, taskId),
  closeSubagentMcpApp: (root, taskId, subagentId, id) => ipcRenderer.invoke(channels.closeSubagentMcpApp, root, taskId, subagentId, id),
  insertPiDraft: (root, taskId, text, target) => ipcRenderer.invoke(channels.insertPiDraft, root, taskId, text, target),
  appendPiDraft: (root, taskId, text, target) => ipcRenderer.invoke(channels.appendPiDraft, root, taskId, text, target),
  appendPiFileDraft: (root, context, ref, path) => ipcRenderer.invoke(channels.appendPiFileDraft, root, context, ref, path),
  writeTerminal: (id, text) => ipcRenderer.invoke(channels.writeTerminal, id, text),
  resizeTerminal: (id, size) => ipcRenderer.invoke(channels.resizeTerminal, id, size),
  updateTerminalColors: (id, colors) => ipcRenderer.invoke(channels.updateTerminalColors, id, colors),
  setTerminalVisibility: (id, visible, tabTitle) => ipcRenderer.invoke(channels.terminalVisibility, id, visible, tabTitle),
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
  getTaskPromptTimes: (root) => ipcRenderer.invoke(channels.taskPromptTimes, root),
  getAgentActivity: (root) => ipcRenderer.invoke(channels.agentActivity, root),
  onAgentActivityChanged: (listener) => {
    const changed = () => listener();
    ipcRenderer.on(channels.agentActivityChanged, changed);
    return () => { ipcRenderer.removeListener(channels.agentActivityChanged, changed); };
  },
};

contextBridge.exposeInMainWorld('workspace', api);
