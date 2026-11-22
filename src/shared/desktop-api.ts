import type { PerformanceSample, RepositoryStatus } from './runtime-status';
import type { TagColorRule } from './tag-colors';

export type BackendStatus = { state: 'ready' };

export type TaskSummary = { id: string; title: string; archived: boolean; tags: string[]; error: string | null };
export type TaskDetail = TaskSummary & { markdown: string };
export type WorkspaceCatalog = { root: string; tasks: TaskSummary[] };
export type OpenedWorkspace = WorkspaceCatalog & { openTabs: string[]; tabsWarning?: string };

export type FileEntry = { name: string; path: string; kind: 'directory' | 'file' };
export type FileDirectory = { path: string; entries: FileEntry[]; truncated: boolean };
export type TextFile = { path: string; text: string };

export interface WorkspaceOperations {
  listFiles(root: string, taskId: string, path: string | null): Promise<FileDirectory>;
  readFile(root: string, path: string): Promise<TextFile>;
  readTask(root: string, id: string): Promise<TaskDetail>;
}

export type AgentState = 'unknown' | 'idle' | 'working' | 'done' | 'blocked' | 'error' | 'exited';
export type AgentActivity = { state: AgentState; question: boolean };
export type TaskAgentActivity = { taskId: string; activity: AgentActivity };

export type TerminalProgram = 'pi' | 'shell';
export type TerminalSize = { cols: number; rows: number };
export type TerminalOutput = { bytes: Uint8Array } | { closed: string };
export interface TerminalApi {
  attachTerminal(root: string, taskId: string, program: TerminalProgram, size: TerminalSize): Promise<string>;
  readTerminal(id: string): Promise<TerminalOutput>;
  writeTerminal(id: string, text: string): Promise<void>;
  resizeTerminal(id: string, size: TerminalSize): Promise<void>;
  detachTerminal(id: string): Promise<void>;
  endTerminal(id: string): Promise<void>;
}

export interface DesktopApi extends WorkspaceOperations, TerminalApi {
  getBackendStatus(): Promise<BackendStatus>;
  chooseWorkspace(): Promise<OpenedWorkspace | null>;
  restoreWorkspace(): Promise<OpenedWorkspace | null>;
  saveOpenTabs(root: string, taskIds: string[]): Promise<void>;
  getRepositoryStatus(root: string): Promise<RepositoryStatus | null>;
  refreshRepositories(root: string): Promise<void>;
  onRepositoryStatusChanged(listener: (status: RepositoryStatus) => void): () => void;
  samplePerformance(): Promise<PerformanceSample>;
  getTagSettings(root: string): Promise<TagColorRule[]>;
  onTagSettingsChanged(listener: () => void): () => void;
  getAgentActivity(root: string): Promise<TaskAgentActivity[]>;
  onAgentActivityChanged(listener: () => void): () => void;
}

export const channels = {
  backendStatus: 'backend:status',
  chooseWorkspace: 'workspace:choose',
  restoreWorkspace: 'workspace:restore',
  saveOpenTabs: 'workspace:save-open-tabs',
  readTask: 'workspace:read-task',
  listFiles: 'workspace:list-files',
  readFile: 'workspace:read-file',
  attachTerminal: 'terminal:attach',
  readTerminal: 'terminal:read',
  writeTerminal: 'terminal:write',
  resizeTerminal: 'terminal:resize',
  detachTerminal: 'terminal:detach',
  endTerminal: 'terminal:end',
  repositoryStatus: 'repositories:status',
  repositoryRefresh: 'repositories:refresh',
  repositoryChanged: 'repositories:changed',
  performanceSample: 'performance:sample',
  tagSettings: 'workspace:tag-settings',
  tagSettingsChanged: 'workspace:tag-settings-changed',
  agentActivity: 'agent:activity',
  agentActivityChanged: 'agent:activity-changed',
} as const;
