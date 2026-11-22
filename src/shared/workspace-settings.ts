import type { TagColorRule } from './tag-colors';

export const defaultPiScrollSensitivity = 4;
export const defaultMarkdownTextWidthCh = 80;

export type WorkspaceSettings = {
  tagRules: TagColorRule[];
  tagError?: string;
  piScrollSensitivity?: number;
  markdownTextWidthCh?: number;
  appErrors?: string[];
};
