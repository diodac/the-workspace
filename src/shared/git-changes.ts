export type GitDiffLayout = 'unified' | 'split';
export type ChangedFile = { path: string; index: string; working: string };
export type ChangedRepo = { id: string; files: ChangedFile[]; error?: string };
export type PatchRequest = { repo: string; path: string; side: 'index' | 'working' };
