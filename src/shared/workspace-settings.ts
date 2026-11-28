import workspaceTemplate from '../../tools/workspace-template/settings.json';
import { tagSettingsFromWorkspace, type TagColorRule } from './tag-colors';

export const defaultPiScrollSensitivity = workspaceTemplate.app.piScrollSensitivity;
export const defaultMarkdownTextWidthCh = workspaceTemplate.app.markdownTextWidthCh;
export const defaultWorkspaceSettings: WorkspaceSettings = {
  tagRules: tagSettingsFromWorkspace(workspaceTemplate),
  piScrollSensitivity: defaultPiScrollSensitivity,
  markdownTextWidthCh: defaultMarkdownTextWidthCh,
};

export type WorkspaceSettings = {
  tagRules: TagColorRule[];
  tagError?: string;
  piScrollSensitivity?: number;
  markdownTextWidthCh?: number;
  appErrors?: string[];
};
