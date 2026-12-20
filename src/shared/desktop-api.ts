import type { JiraCredentials, JiraSettings } from './jira-config';
import type { JiraLink } from './jira-links';
import type { JiraSyncStatus, PerformanceSample, RepositoryStatus } from './runtime-status';
import type { WorkspaceSettings } from './workspace-settings';
import { isTerminalLink, type TerminalLink, type PiResponseRef } from './workspace-links';
import type { WorkshopChange } from './canvas-workshop.mts';
import type { CanvasBatch } from './canvas-batch.mts';
import type { CanvasCreateNode, CanvasResize, CanvasDelete, CanvasSelectionStyle, CanvasStyleEdit, CanvasItemEdit, CanvasFileName, CanvasesChanged, CanvasPositions, CanvasSnapshot } from './canvas.mts';
import type { OpenTabsState, OpenTab, ScreenTabColors } from './screen-tabs';
import type { McpApp } from './mcp-app';
import type { PiHistory, PiHistoryRef } from './pi-history';
import type { ChangedRepo, PatchRequest } from './git-changes';
import type { PiAlertNavigation, PiAlertsSnapshot, PiAlertsUpdate } from './pi-alerts';
import type { BrowserCommand, BrowserFindEvent, BrowserOpenRequest, BrowserPopupCommand, BrowserScope, BrowserState, BrowserVisit } from './browser';
import type { CanvasCommand } from './canvas-preview';
import type { HtmlPreviewCommand } from './html-preview';
import type { CanvasOpenRequest } from './canvas-inspection';
import type { FileDropResult } from './workspace-file-drop';
import type { InboxChange, InboxDestination, InboxDraft, InboxEdit, InboxNowChange, InboxRef, InboxSnapshot } from './inbox';

export type BackendStatus = { state: 'ready' };

export type TaskSummary = { parent?: string; jiraLinks?: JiraLink[]; id: string; title: string; archived: boolean; tags: string[]; error: string | null; workspacePath?: string };
export type RecentPiConversation = { taskId: string; href: string; title: string; updatedAt: number };
export type TaskDetail = TaskSummary & { markdown: string };
export type WorkspaceCatalog = { root: string; tasks: TaskSummary[] };
export type TasksChanged = { root: string; taskIds: string[] };
export type TaskPiStarted = { root: string; taskId: string; terminalKey: string; beside?: { taskId: string; terminalKey?: string } };
export type PiConversationOpened = { root: string; source: import('./pi-alerts').AlertSource; key: string };
export type OpenedWorkspace = WorkspaceCatalog & OpenTabsState & { tabsWarning?: string };
export type JiraSyncUpdate = { root: string } & (
  { kind: 'tags'; id: string; tags: string[] } | { kind: 'status'; status: JiraSyncStatus }
);

export type FileEntry = { name: string; path: string; kind: 'directory' | 'file' };
export type FileDirectory = { path: string; entries: FileEntry[]; truncated: boolean };
export type TextFile = { path: string; text: string };

export interface WorkspaceOperations {
  gitChanges(root: string, task: string): Promise<ChangedRepo[]>;
  gitPatch(root: string, task: string, request: PatchRequest): Promise<string>;
  openWorkspaceFile(root: string, path: string): Promise<void>;
  listFiles(root: string, taskId: string | null, path: string | null): Promise<FileDirectory>;
  copyDroppedFiles(root: string, path: string): Promise<FileDropResult>;
  readFile(root: string, path: string): Promise<TextFile>;
  listCanvases(root: string, taskId: string): Promise<CanvasFileName[]>;
  readCanvas(root: string, taskId: string, file: CanvasFileName): Promise<CanvasSnapshot | null>;
  createCanvas(root: string, taskId: string, file: CanvasFileName, example: boolean): Promise<CanvasSnapshot>;
  editCanvasItem(root: string, taskId: string, file: CanvasFileName, revision: string, change: { kind: 'undo' } | WorkshopChange | CanvasBatch | CanvasCreateNode | CanvasResize | CanvasDelete | CanvasItemEdit | CanvasSelectionStyle | CanvasStyleEdit): Promise<CanvasSnapshot>;
  moveCanvasNodes(root: string, taskId: string, file: CanvasFileName, revision: string, positions: CanvasPositions): Promise<CanvasSnapshot>;
  readTask(root: string, id: string): Promise<TaskDetail>;
}

export type AgentState = 'unknown' | 'idle' | 'working' | 'done' | 'blocked' | 'error' | 'exited' | 'sleeping';
export type AgentActivity = { state: AgentState; question: boolean; completionId?: string; questionId?: string };
export type AgentSession = { kind: 'pi-session'; key: string; terminalKey?: string } | { kind: 'subagent'; id: string };
export type SessionActivity = { context: TerminalContext; address: string; session: AgentSession; activity: AgentActivity; sleepingTitle?: string };
export type SubagentReplySelection = PiResponseRef & { comment?: string };
export type SubagentReply = PiResponseRef & { timestamp?: string; label: string; truncated: boolean };
export type Subagent = { id: string; name: string; address: string; parent: string; parentSubagentId?: string; parentKey?: string; parentTerminalKey?: string; activity: AgentActivity; supportsBrowser?: boolean; supportsPreview?: boolean };
export type SubagentMcpApps = { subagentId: string; apps: McpApp[] | null };

export function isPiSessionKey(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

export type TerminalProgram = 'pi' | 'shell';

export function isTerminalKey(value: unknown): value is string {
  return typeof value === 'string' && value.length === 36 && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
}
type TerminalKeyTarget = { kind: 'terminal'; key: string };
type PiSessionTarget = { kind: 'pi-session'; key: string };
export type SavedSubagent = { id: string; name: string };
type SubagentTarget = { kind: 'subagent'; id: string; resumeFrom?: string };
export type PiTarget = TerminalKeyTarget | PiSessionTarget | SubagentTarget;
export type TerminalObserverTarget = { kind: 'observe-child'; source: string; href: TerminalLink };
export type TerminalTarget = (TerminalKeyTarget & { program: TerminalProgram }) | PiSessionTarget | SubagentTarget | { kind: 'alert-source'; key: string } | { kind: 'navigation-source'; key: string } | ({ kind: 'inbox-source' } & InboxRef) | TerminalObserverTarget;

export function isPiTarget(value: unknown): value is PiTarget {
  if (!value || typeof value !== 'object') return false;
  const { kind, key, id } = value as Record<string, unknown>;
  return (kind === 'terminal' && isTerminalKey(key)) || (kind === 'pi-session' && isPiSessionKey(key)) || (kind === 'subagent' && isTerminalKey(id));
}

export function isTerminalTarget(value: unknown): value is TerminalTarget {
  if (!value || typeof value !== 'object') return false;
  const { kind, key, program, id, version, source, href, resumeFrom } = value as Record<string, unknown>;
  return (kind === 'observe-child' && isTerminalKey(source) && isTerminalLink(href))
    || (kind === 'terminal' && isTerminalKey(key) && (program === 'pi' || program === 'shell'))
    || (kind === 'pi-session' && isPiSessionKey(key)) || (kind === 'subagent' && isTerminalKey(id) && (resumeFrom === undefined || isTerminalKey(resumeFrom)))
    || ((kind === 'alert-source' || kind === 'navigation-source') && isTerminalKey(key)) || (kind === 'inbox-source' && isPiSessionKey(id) && isPiSessionKey(version));
}

export type TerminalContext = { kind: 'task' | 'workspace'; id: string };

export function isTerminalContext(value: unknown): value is TerminalContext {
  if (!value || typeof value !== 'object') return false;
  const { kind, id } = value as Record<string, unknown>;
  return kind === 'task' ? typeof id === 'string' : kind === 'workspace' && isTerminalKey(id);
}

export type TerminalSize = { cols: number; rows: number };
export type TerminalColors = { foreground: string; background: string; cursor: string };
export type TerminalOutput = { bytes: Uint8Array } | { size: TerminalSize } | { closed: string };
export interface TerminalApi {
  attachTerminal(root: string, context: TerminalContext, target: TerminalTarget, size: TerminalSize, colors: TerminalColors): Promise<{ attachment: string; browserAvailable: boolean }>;
  readTerminal(id: string): Promise<TerminalOutput>;
  writeTerminal(id: string, text: string): Promise<void>;
  resizeTerminal(id: string, size: TerminalSize): Promise<void>;
  updateTerminalColors(id: string, colors: TerminalColors): Promise<void>;
  detachTerminal(id: string): Promise<void>;
  setTerminalVisibility(id: string, visible: boolean, tabTitle?: string): Promise<void>;
  endTerminal(id: string): Promise<void>;
}

export type TabMenuAction = 'rename' | 'set-color' | 'detach' | 'restart-pi' | 'new-canvas' | { kind: 'choose-canvas'; file: CanvasFileName } | { kind: 'open-pi-history'; ref: PiHistoryRef };
export type ScreenTabKind = OpenTab['kind'] | 'dashboard';

export const appThemes = ['system', 'light', 'dark'] as const;
export type AppTheme = typeof appThemes[number];
export const isAppTheme = (value: unknown): value is AppTheme => appThemes.some((theme) => theme === value);
export type ApplicationMenuCommand = { kind: 'theme'; theme: AppTheme } | { kind: 'open-workspace' } | { kind: 'toggle-performance' } | { kind: 'pi-extensions' };
export type ApplicationMenuState = { theme: AppTheme; showPerformance: boolean; canOpenWorkspace: boolean };

export interface DesktopApi extends WorkspaceOperations, TerminalApi {
  recentPiConversations(root: string): Promise<RecentPiConversation[]>;
  getInbox(root: string): Promise<InboxSnapshot>;
  onInboxChanged(listener: (snapshot: InboxSnapshot) => void): () => void;
  addInboxItem(root: string, draft: InboxDraft): Promise<void>;
  editInboxItem(root: string, edit: InboxEdit): Promise<void>;
  changeInbox(root: string, change: InboxChange): Promise<void>;
  deleteInboxItem(root: string, ref: InboxRef): Promise<void>;
  undoInboxDelete(root: string, ref: InboxRef): Promise<void>;
  setInboxNow(root: string, change: InboxNowChange): Promise<void>;
  setInboxNowLimit(root: string, limit: number): Promise<void>;
  moveInboxToEnd(root: string, ref: InboxRef): Promise<void>;
  openInboxItem(root: string, ref: InboxRef): Promise<InboxDestination>;
  openPiLink(root: string, href: string): Promise<{ source: import('./pi-alerts').AlertSource; key: string }>;
  onTaskPiStarted(listener: (event: TaskPiStarted) => void): () => void;
  onPiConversationOpened(listener: (event: PiConversationOpened) => void): () => void;
  getPiAlerts(root: string): Promise<PiAlertsSnapshot>;
  onPiAlertsChanged(listener: (update: PiAlertsUpdate) => void): () => void;
  markPiAlertsRead(root: string): Promise<void>;
  openPiAlert(root: string, id: string): Promise<PiAlertNavigation>;
  browserCommand(scope: BrowserScope, command: BrowserCommand): Promise<void>;
  confirmBrowserPlacement(scope: BrowserScope): Promise<boolean>;
  canvasCommand(root: string, id: string, command: CanvasCommand): Promise<void>;
  htmlPreviewCommand(root: string, id: string, command: HtmlPreviewCommand): Promise<void>;
  // A positive placement is complete only on a literal true response.
  browserPopupCommand?(scope: BrowserScope, command: BrowserPopupCommand): Promise<boolean | void>;
  openBrowserExternally?(scope: BrowserScope, page: string): Promise<void>;
  browserHistory?(root: string): Promise<BrowserVisit[]>;
  clearBrowserHistory?(root: string): Promise<void>;
  onBrowserHistoryChanged?(listener: (root: string) => void): () => void;
  onBrowserChanged(listener: (state: BrowserState) => void): () => void;
  onBrowserFind?(listener: (event: BrowserFindEvent) => void): () => void;
  onBrowserOpenRequest(listener: (request: BrowserOpenRequest) => void): () => void;
  previewPiResponse(attachment: string, href: string): Promise<string>;
  resolvePiFileLink(attachment: string, href: string): Promise<string | undefined>;
  getPiViewState(attachment: string): Promise<{ savedChildren?: SavedSubagent[]; apps: McpApp[]; sessionId: string | null; historySessionId: string | null }>;
  openPiHistory(attachment: string, sessionId: string): Promise<void>;
  readPiHistory(ref: PiHistoryRef): Promise<PiHistory>;
  appendPiHistoryDraft(ref: PiHistoryRef, text: string): Promise<void>;
  closePiMcpApp(attachment: string, id: string): Promise<void>;
  getSubagentMcpApps(root: string, taskId: string): Promise<SubagentMcpApps[]>;
  closeSubagentMcpApp(root: string, taskId: string, subagentId: string, id: string): Promise<void>;
  updateTag(root: string, id: string, action: 'add' | 'remove', tag: string): Promise<string[]>;
  openWebLink(href: string): Promise<void>;
  openMcpAppLink(source: string, href: string, modified: boolean, bounds: [number, number, number, number]): Promise<'external' | 'browser' | false>;
  onOpenSettings(listener: () => void): () => void;
  onApplicationMenuCommand(listener: (command: ApplicationMenuCommand) => void): () => void;
  updateApplicationMenu(state: ApplicationMenuState): Promise<void>;
  getPiRecommendations(): Promise<import('../../tools/pi-recommendations.mjs').PiRecommendation[]>;
  getJiraSettings(): Promise<JiraSettings | null>;
  saveJiraSettings(credentials: JiraCredentials): Promise<JiraSettings>;
  removeJiraSettings(): Promise<void>;
  getJiraSyncStatus(root: string): Promise<JiraSyncStatus | null>;
  refreshJiraSync(root: string): Promise<void>;
  onJiraSyncUpdate(listener: (update: JiraSyncUpdate) => void): () => void;
  insertPiDraft(root: string, taskId: string, text: string, target?: PiTarget): Promise<void>;
  appendPiDraft(root: string, taskId: string, text: string, target?: PiTarget): Promise<void>;
  appendPiFileDraft(root: string, context: TerminalContext, ref: PiHistoryRef, path: string): Promise<'image' | 'reference'>;
  getBackendStatus(): Promise<BackendStatus>;
  listTasks(root: string): Promise<WorkspaceCatalog>;
  onTasksChanged(listener: (change: TasksChanged) => void): () => void;
  onCanvasChanged(listener: (change: CanvasesChanged) => void): () => void;
  onCanvasOpenRequested(listener: (request: CanvasOpenRequest) => void): () => void;
  getFileVersion(root: string, path: string): Promise<string | null>;
  chooseWorkspace(): Promise<OpenedWorkspace | null>;
  restoreWorkspace(): Promise<OpenedWorkspace | null>;
  saveOpenTabs(root: string, tabs: OpenTab[], selectedTab: string | null, colors?: ScreenTabColors): Promise<void>;
  showTabMenu(root: string, x: number, y: number, canDetach?: boolean, attachment?: string, canvasFiles?: CanvasFileName[], screenKind?: ScreenTabKind): Promise<TabMenuAction | null>;
  getRepositoryStatus(root: string): Promise<RepositoryStatus | null>;
  refreshRepositories(root: string): Promise<void>;
  onRepositoryStatusChanged(listener: (status: RepositoryStatus) => void): () => void;
  samplePerformance(): Promise<PerformanceSample>;
  getWorkspaceSettings(root: string): Promise<WorkspaceSettings>;
  onWorkspaceSettingsChanged(listener: () => void): () => void;
  getTaskPromptTimes(root: string): Promise<Map<string, number>>;
  getAgentActivity(root: string): Promise<SessionActivity[]>;
  onAgentActivityChanged(listener: () => void): () => void;
  listSubagents(root: string, taskId: string): Promise<Subagent[]>;
  subagentReplyPreview(root: string, taskId: string, id: string, ref: PiResponseRef): Promise<string>;
  subagentReplies(root: string, taskId: string, id: string, send?: SubagentReplySelection): Promise<SubagentReply[]>;
  subagentDelegation(root: string, taskId: string, id: string, enabled?: boolean | 'reconnect'): Promise<'enabled' | 'disabled' | 'limit'>;
  subagentForwarding(root: string, taskId: string, id: string, enabled?: boolean): Promise<boolean | null>;
  onSubagentsChanged(listener: () => void): () => void;
}

export const channels = {
  recentPiConversations: 'pi:recent-conversations',
  inbox: 'inbox:get',
  inboxChanged: 'inbox:changed',
  inboxAdd: 'inbox:add',
  inboxEdit: 'inbox:edit',
  inboxChange: 'inbox:change',
  inboxDelete: 'inbox:delete',
  inboxUndoDelete: 'inbox:undo-delete',
  inboxNow: 'inbox:now',
  inboxNowLimit: 'inbox:now-limit',
  inboxMoveToEnd: 'inbox:move-to-end',
  inboxOpen: 'inbox:open',
  openPiLink: 'pi:open-link',
  taskPiStarted: 'pi:task-started',
  piConversationOpened: 'pi:conversation-opened',
  piAlerts: 'pi:alerts',
  piAlertsChanged: 'pi:alerts-changed',
  piAlertsRead: 'pi:alerts-read',
  openPiAlert: 'pi:open-alert',
  backendStatus: 'backend:status',
  chooseWorkspace: 'workspace:choose',
  restoreWorkspace: 'workspace:restore',
  saveOpenTabs: 'workspace:save-open-tabs',
  tabMenu: 'workspace:tab-menu',
  listTasks: 'workspace:list-tasks',
  tasksChanged: 'workspace:tasks-changed',
  readTask: 'workspace:read-task',
  updateTag: 'workspace:update-tag',
  openWebLink: 'workspace:open-web-link',
  openMcpAppLink: 'workspace:open-mcp-app-link',
  jiraSyncUpdate: 'jira:sync-update',
  jiraSyncStatus: 'jira:sync-status',
  jiraRefresh: 'jira:refresh',
  openSettings: 'app:open-settings',
  applicationMenuCommand: 'app:menu-command',
  applicationMenuState: 'app:menu-state',
  jiraSettings: 'jira:settings',
  jiraSaveSettings: 'jira:save-settings',
  jiraRemoveSettings: 'jira:remove-settings',
  gitChanges: 'workspace:git-changes', gitPatch: 'workspace:git-patch',
  listFiles: 'workspace:list-files',
  openWorkspaceFile: 'workspace:open-file',
  copyDroppedFiles: 'workspace:copy-dropped-files',
  readFile: 'workspace:read-file',
  fileVersion: 'workspace:file-version',
  canvasChanged: 'canvas:changed',
  canvasOpenRequested: 'canvas:open-requested',
  listCanvases: 'canvas:list',
  readCanvas: 'canvas:read',
  createCanvas: 'canvas:create',
  editCanvasItem: 'canvas:edit',
  moveCanvasNodes: 'canvas:move',
  browserCommand: 'browser:command',
  confirmBrowserPlacement: 'browser:confirm-placement',
  canvasCommand: 'canvas:command',
  htmlPreviewCommand: 'html-preview:command',
  browserPopupCommand: 'browser:popup-command',
  openBrowserExternally: 'browser:open-externally',
  browserHistory: 'browser:history',
  clearBrowserHistory: 'browser:clear-history',
  browserHistoryChanged: 'browser:history-changed',
  browserChanged: 'browser:changed',
  browserFind: 'browser:find',
  browserOpenRequest: 'browser:open-request',
  attachTerminal: 'terminal:attach',
  readTerminal: 'terminal:read',
  previewPiResponse: 'pi:preview-response',
  resolvePiFileLink: 'pi:resolve-file-link',
  getPiViewState: 'pi:view-state',
  openPiHistory: 'pi:open-history',
  readPiHistory: 'pi:read-history',
  appendPiHistoryDraft: 'pi:append-history-draft',
  closePiMcpApp: 'pi:close-mcp-app',
  getSubagentMcpApps: 'pi:subagent-mcp-apps',
  closeSubagentMcpApp: 'pi:close-subagent-mcp-app',
  insertPiDraft: 'pi:insert-draft',
  appendPiDraft: 'pi:append-draft',
  appendPiFileDraft: 'pi:append-file-draft',
  writeTerminal: 'terminal:write',
  resizeTerminal: 'terminal:resize',
  updateTerminalColors: 'terminal:colors',
  detachTerminal: 'terminal:detach',
  terminalVisibility: 'terminal:visibility',
  endTerminal: 'terminal:end',
  repositoryStatus: 'repositories:status',
  repositoryRefresh: 'repositories:refresh',
  repositoryChanged: 'repositories:changed',
  performanceSample: 'performance:sample',
  piRecommendations: 'pi:recommendations',
  workspaceSettings: 'workspace:settings',
  workspaceSettingsChanged: 'workspace:settings-changed',
  taskPromptTimes: 'agent:task-prompt-times',
  agentActivity: 'agent:activity',
  agentActivityChanged: 'agent:activity-changed',
  subagents: 'agent:subagents',
  subagentDelegation: 'agent:subagent-delegation',
  subagentForwarding: 'agent:subagent-forwarding',
  subagentReplies: 'agent:subagent-replies',
  subagentReplyPreview: 'agent:subagent-reply-preview',
  subagentsChanged: 'agent:subagents-changed',
} as const;
