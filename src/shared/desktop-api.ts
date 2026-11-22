export type BackendStatus = { state: 'ready' };

export type TaskSummary = { id: string; title: string; archived: boolean; tags: string[]; error: string | null };
export type TaskDetail = TaskSummary & { markdown: string };
export type WorkspaceCatalog = { root: string; tasks: TaskSummary[] };

export interface WorkspaceOperations {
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
  chooseWorkspace(): Promise<WorkspaceCatalog | null>;
  restoreWorkspace(): Promise<WorkspaceCatalog | null>;
  getAgentActivity(root: string): Promise<TaskAgentActivity[]>;
  onAgentActivityChanged(listener: () => void): () => void;
}

export const channels = {
  backendStatus: 'backend:status',
  chooseWorkspace: 'workspace:choose',
  restoreWorkspace: 'workspace:restore',
  readTask: 'workspace:read-task',
  attachTerminal: 'terminal:attach',
  readTerminal: 'terminal:read',
  writeTerminal: 'terminal:write',
  resizeTerminal: 'terminal:resize',
  detachTerminal: 'terminal:detach',
  endTerminal: 'terminal:end',
  agentActivity: 'agent:activity',
  agentActivityChanged: 'agent:activity-changed',
} as const;
