export type RepositoryEntry = {
  name: string;
  state: 'pending' | 'checking' | 'fetching' | 'updating' | 'updated' | 'local' | 'blocked' | 'error';
  lastFetched: number | null;
  detail?: string;
};

export type RepositoryStatus = {
  root: string;
  running: boolean;
  entries: RepositoryEntry[];
  nextCheck: number | null;
};

export type ProcessUsage = { cpu: number | null; memory: number; count: number };
export type PerformanceSample = { electron: Record<'main' | 'renderer' | 'other', ProcessUsage>; pi: ProcessUsage | null };
