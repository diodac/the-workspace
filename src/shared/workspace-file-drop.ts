export const maxDroppedFiles = 64;

export type FileDropResult = {
  copied: string[];
  skipped: { name: string; reason: 'exists' | 'not-file' | 'reserved' | 'failed' }[];
};
