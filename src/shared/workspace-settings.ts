import workspaceTemplate from '../../tools/workspace-template/settings.json';
import type { McpAppDisplaySettings } from './mcp-app';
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
  mcpApps?: McpAppDisplaySettings;
  appErrors?: string[];
};
