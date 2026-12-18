import type { AgentState, TerminalContext } from './desktop-api';

export type RepositoryEntry = {
  name: string;
  state: 'pending' | 'checking' | 'fetching' | 'updating' | 'updated' | 'current' | 'update available' | 'local' | 'blocked' | 'error';
  lastFetched: number | null;
  detail?: string;
};

export type RepositoryStatus = {
  root: string;
  running: boolean;
  entries: RepositoryEntry[];
  nextCheck: number | null;
};

export type JiraSyncStatus = {
  root: string;
  state: 'checking' | 'not-configured' | 'ready' | 'error';
  issuesFound: number;
  issuesChecked: number;
  tasksUpdated: number;
  errors: string[];
  lastCheck: number | null;
  lastSuccess: number | null;
  nextCheck: number | null;
  retryNotBefore: number | null;
};

export type ProcessUsage = { cpu: number | null; memory: number; count: number };
export type PiProcess = {
  pid: number;
  address: string;
  context: TerminalContext;
  state: AgentState;
  attached: boolean;
};
export type PiSessionSample = PiProcess & { memory: number | null };
export type PerformanceSample = {
  electron: Record<'main' | 'renderer' | 'other', ProcessUsage>;
  pi: ProcessUsage | null;
  piSessions: PiSessionSample[];
};
