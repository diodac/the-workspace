import { isPiSessionKey, isTerminalKey } from '../../shared/desktop-api';
import { createZone, findZone } from '../layout/zone-tree';
import { decodeZoneTree, persistedZoneLayout } from '../layout/zone-layout-storage';
import type { ZoneLayoutState } from '../layout/use-zone-layout';
import { isMcpAppsModule, type McpAppsModule } from './mcp-apps';

export type SubagentModule = `subagent:${string}`;
export type ParentModule = `parent:${string}`;
export type TaskPreviewModule = 'pi-response' | 'image-preview';
export type TaskModule = 'pi' | 'shell' | 'briefing' | 'files' | TaskPreviewModule | SubagentModule | ParentModule | McpAppsModule;
export const isSubagentModule = (value: unknown): value is SubagentModule => typeof value === 'string' && value.startsWith('subagent:') && isTerminalKey(value.slice(9));
export const isParentModule = (value: unknown): value is ParentModule => typeof value === 'string' && value.startsWith('parent:') && isPiSessionKey(value.slice(7));
export const isLeadPiModule = (value: TaskModule) => value === 'pi' || isParentModule(value);
export type TaskLayout = ZoneLayoutState<TaskModule> & { seenSubagents: string[] };

export function taskLayoutKey(root: string, taskId: string, archived: boolean) {
  return `workspace-task-layout:v1:${JSON.stringify([root, taskId, archived])}`;
}

export function restoreTaskLayout(key: string, canRun: boolean): TaskLayout {
  try {
    const value = localStorage.getItem(key);
    if (value && value.length <= 256 * 1024) {
      const { tree: saved, maximizedZone, seenSubagents } = JSON.parse(value);
      const tree = decodeZoneTree(saved, isTerminalKey, (value): value is TaskModule => value === 'files' || value === 'briefing'
        || (canRun && (value === 'pi' || value === 'shell' || isSubagentModule(value) || isParentModule(value))));
      if (tree) return { tree, maximizedZone: findZone(tree, ({ id }) => id === maximizedZone)?.id,
        seenSubagents: Array.isArray(seenSubagents) ? seenSubagents.filter(isTerminalKey) : [] };
    }
  } catch { /* Unavailable or invalid storage falls back to a fresh layout. */ }
  return { seenSubagents: [], tree: createZone(crypto.randomUUID(), { id: crypto.randomUUID(), value: canRun ? 'pi' : 'briefing' }) };
}

export function saveTaskLayout(key: string, layout: TaskLayout) {
  // Previews are transient and may contain conversation content. Save only the layout.
  const saved = persistedZoneLayout(layout, (value) => value !== 'pi-response' && value !== 'image-preview' && !isMcpAppsModule(value));
  localStorage.setItem(key, JSON.stringify({ ...saved, seenSubagents: layout.seenSubagents }));
}
