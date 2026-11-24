import type { JiraCredentials, JiraSettings } from './jira-config';
import type { JiraLink } from './jira-links';
import type { JiraSyncStatus, PerformanceSample, RepositoryStatus } from './runtime-status';
import type { WorkspaceSettings } from './workspace-settings';
import type { OpenTabsState, OpenTab } from './screen-tabs';
import type { McpApp } from './mcp-app';

export type BackendStatus = { state: 'ready' };

export type TaskSummary = { jiraLinks?: JiraLink[]; id: string; title: string; archived: boolean; tags: string[]; error: string | null };
export type TaskDetail = TaskSummary & { markdown: string };
export type WorkspaceCatalog = { root: string; tasks: TaskSummary[] };
export type TasksChanged = { root: string; taskIds: string[] };
export type OpenedWorkspace = WorkspaceCatalog & OpenTabsState & { tabsWarning?: string };
export type JiraSyncUpdate = { root: string } & (
  { kind: 'tags'; id: string; tags: string[] } | { kind: 'status'; status: JiraSyncStatus }
);

export type FileEntry = { name: string; path: string; kind: 'directory' | 'file' };
export type FileDirectory = { path: string; entries: FileEntry[]; truncated: boolean };
export type TextFile = { path: string; text: string };

export interface WorkspaceOperations {
  listFiles(root: string, taskId: string | null, path: string | null): Promise<FileDirectory>;
  readFile(root: string, path: string): Promise<TextFile>;
  readTask(root: string, id: string): Promise<TaskDetail>;
}

export type AgentState = 'unknown' | 'idle' | 'working' | 'done' | 'blocked' | 'error' | 'exited';
export type AgentActivity = { state: AgentState; question: boolean; completionId?: string };
export type AgentSession = { kind: 'pi-session'; key: string; terminalKey?: string } | { kind: 'subagent'; id: string };
export type SessionActivity = { context: TerminalContext; address: string; session: AgentSession; activity: AgentActivity };
export type Subagent = { id: string; name: string; address: string; parent: string; parentKey?: string; parentTerminalKey?: string; activity: AgentActivity };

export function isPiSessionKey(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

export type TerminalProgram = 'pi' | 'shell';

export function isTerminalKey(value: unknown): value is string {
  return typeof value === 'string' && value.length === 36 && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
}
type TerminalKeyTarget = { kind: 'terminal'; key: string };
type PiSessionTarget = { kind: 'pi-session'; key: string };
export type PiTarget = TerminalKeyTarget | PiSessionTarget;
export type TerminalTarget = (TerminalKeyTarget & { program: TerminalProgram }) | PiSessionTarget | { kind: 'subagent'; id: string };

export function isPiTarget(value: unknown): value is PiTarget {
  if (!value || typeof value !== 'object') return false;
  const { kind, key } = value as Record<string, unknown>;
  return (kind === 'terminal' && isTerminalKey(key)) || (kind === 'pi-session' && isPiSessionKey(key));
}

export function isTerminalTarget(value: unknown): value is TerminalTarget {
  if (!value || typeof value !== 'object') return false;
  const { kind, key, program, id } = value as Record<string, unknown>;
  return (kind === 'terminal' && isTerminalKey(key) && (program === 'pi' || program === 'shell'))
    || (kind === 'pi-session' && isPiSessionKey(key)) || (kind === 'subagent' && isTerminalKey(id));
}

export type TerminalContext = { kind: 'task' | 'workspace'; id: string };

export function isTerminalContext(value: unknown): value is TerminalContext {
  if (!value || typeof value !== 'object') return false;
  const { kind, id } = value as Record<string, unknown>;
  return kind === 'task' ? typeof id === 'string' : kind === 'workspace' && isTerminalKey(id);
}

export type TerminalSize = { cols: number; rows: number };
export type TerminalOutput = { bytes: Uint8Array } | { closed: string };
export type PiResponseRef = { sessionId: string; entryId: string };

export function parsePiResponseLink(href: string): PiResponseRef | undefined {
  const match = /^workspace-pi:\/\/response\/([a-zA-Z0-9_.-]{1,128})\/([a-zA-Z0-9_.-]{1,128})$/.exec(href);
  if (match?.[0] === href) return { sessionId: match[1], entryId: match[2] };
}
export interface TerminalApi {
  attachTerminal(root: string, context: TerminalContext, target: TerminalTarget, size: TerminalSize): Promise<string>;
  readTerminal(id: string): Promise<TerminalOutput>;
  writeTerminal(id: string, text: string): Promise<void>;
  resizeTerminal(id: string, size: TerminalSize): Promise<void>;
  detachTerminal(id: string): Promise<void>;
  endTerminal(id: string): Promise<void>;
}

export type TabMenuAction = 'rename' | 'detach';

export interface DesktopApi extends WorkspaceOperations, TerminalApi {
  previewPiResponse(attachment: string, href: string): Promise<string>;
  getPiViewState(attachment: string): Promise<{ apps: McpApp[] }>;
  closePiMcpApp(attachment: string, id: string): Promise<void>;
  updateTag(root: string, id: string, action: 'add' | 'remove', tag: string): Promise<string[]>;
  openWebLink(href: string): Promise<void>;
  onOpenSettings(listener: () => void): () => void;
  getJiraSettings(): Promise<JiraSettings | null>;
  saveJiraSettings(credentials: JiraCredentials): Promise<JiraSettings>;
  removeJiraSettings(): Promise<void>;
  getJiraSyncStatus(root: string): Promise<JiraSyncStatus | null>;
  refreshJiraSync(root: string): Promise<void>;
  onJiraSyncUpdate(listener: (update: JiraSyncUpdate) => void): () => void;
  insertPiDraft(root: string, taskId: string, text: string, target?: PiTarget): Promise<void>;
  appendPiDraft(root: string, taskId: string, text: string, target?: PiTarget): Promise<void>;
  getBackendStatus(): Promise<BackendStatus>;
  listTasks(root: string): Promise<WorkspaceCatalog>;
  onTasksChanged(listener: (change: TasksChanged) => void): () => void;
  getFileVersion(root: string, path: string): Promise<string | null>;
  chooseWorkspace(): Promise<OpenedWorkspace | null>;
  restoreWorkspace(): Promise<OpenedWorkspace | null>;
  saveOpenTabs(root: string, tabs: OpenTab[], selectedTab: string | null): Promise<void>;
  showTabMenu(root: string, x: number, y: number, canDetach?: boolean, attachment?: string): Promise<TabMenuAction | null>;
  getRepositoryStatus(root: string): Promise<RepositoryStatus | null>;
  refreshRepositories(root: string): Promise<void>;
  onRepositoryStatusChanged(listener: (status: RepositoryStatus) => void): () => void;
  samplePerformance(): Promise<PerformanceSample>;
  getWorkspaceSettings(root: string): Promise<WorkspaceSettings>;
  onWorkspaceSettingsChanged(listener: () => void): () => void;
  getAgentActivity(root: string): Promise<SessionActivity[]>;
  onAgentActivityChanged(listener: () => void): () => void;
  listSubagents(root: string, taskId: string): Promise<Subagent[]>;
  onSubagentsChanged(listener: () => void): () => void;
}

export const channels = {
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
  jiraSyncUpdate: 'jira:sync-update',
  jiraSyncStatus: 'jira:sync-status',
  jiraRefresh: 'jira:refresh',
  openSettings: 'app:open-settings',
  jiraSettings: 'jira:settings',
  jiraSaveSettings: 'jira:save-settings',
  jiraRemoveSettings: 'jira:remove-settings',
  listFiles: 'workspace:list-files',
  readFile: 'workspace:read-file',
  fileVersion: 'workspace:file-version',
  attachTerminal: 'terminal:attach',
  readTerminal: 'terminal:read',
  previewPiResponse: 'pi:preview-response',
  getPiViewState: 'pi:view-state',
  closePiMcpApp: 'pi:close-mcp-app',
  insertPiDraft: 'pi:insert-draft',
  appendPiDraft: 'pi:append-draft',
  writeTerminal: 'terminal:write',
  resizeTerminal: 'terminal:resize',
  detachTerminal: 'terminal:detach',
  endTerminal: 'terminal:end',
  repositoryStatus: 'repositories:status',
  repositoryRefresh: 'repositories:refresh',
  repositoryChanged: 'repositories:changed',
  performanceSample: 'performance:sample',
  workspaceSettings: 'workspace:settings',
  workspaceSettingsChanged: 'workspace:settings-changed',
  agentActivity: 'agent:activity',
  agentActivityChanged: 'agent:activity-changed',
  subagents: 'agent:subagents',
  subagentsChanged: 'agent:subagents-changed',
} as const;
