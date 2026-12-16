import { isCanvasPath, type CanvasFileName } from '../../shared/canvas.mts';
import { isPiSessionKey, isTerminalKey } from '../../shared/desktop-api';
import { readBrowserUrls, restoreBrowserLayout } from './browser-layout';
import { isTerminalLink, type TerminalLink } from '../../shared/workspace-links';
import { activateModule, addModule, createZone, findZone, setModuleState } from '../layout/zone-tree';
import { decodeZoneTree, persistedZoneLayout } from '../layout/zone-layout-storage';
import { isPreviewModule, readFilePreviews, type PreviewLayout } from './preview-history';
import { isMcpAppsModule, type McpAppsModule } from './mcp-apps';
import { decodePiHistoryState, isPiHistoryModule, type PiHistoryModule } from './pi-history';
import type { HtmlBrowserModule } from './html-browser';

export type SubagentModule = `subagent:${string}`;
export type ParentModule = `parent:${string}`;
export type TaskPreviewModule = 'pi-response' | 'image-preview' | 'canvas-preview';
export type TaskModule = 'pi' | 'shell' | 'briefing' | 'files' | 'git' | 'browser' | 'canvas' | TaskPreviewModule | SubagentModule | ParentModule | McpAppsModule | PiHistoryModule | TerminalLink | HtmlBrowserModule;
export const isSubagentModule = (value: unknown): value is SubagentModule => typeof value === 'string' && value.startsWith('subagent:') && isTerminalKey(value.slice(9));
export const isParentModule = (value: unknown): value is ParentModule => typeof value === 'string' && value.startsWith('parent:') && isPiSessionKey(value.slice(7));
export const isLeadPiModule = (value: TaskModule) => value === 'pi' || isParentModule(value);
export const isPiModule = (value: TaskModule) => isLeadPiModule(value) || isSubagentModule(value);
export type TaskLayout = PreviewLayout<TaskModule> & { seenSubagents: string[]; browserUrls: Record<string, string> };

export function canvasDocument(state: unknown) {
  const file = state && typeof state === 'object' && 'file' in state ? state.file : undefined;
  return isCanvasPath(file) ? file : undefined;
}

export function taskLayoutKey(root: string, taskId: string, archived: boolean) {
  return `workspace-task-layout:v1:${JSON.stringify([root, taskId, archived])}`;
}

export function restoreTaskLayout(key: string, canRun: boolean, startWithPi = canRun, firstPiKey?: string): TaskLayout {
  try {
    const value = localStorage.getItem(key);
    if (value && value.length <= 256 * 1024) {
      const { tree: saved, maximizedZone, seenSubagents, browserUrls, filePreviews } = JSON.parse(value);
      const tree = decodeZoneTree(saved, isTerminalKey, (value): value is TaskModule => value === 'files' || value === 'briefing' || isPreviewModule(value)
        || (canRun && (value === 'pi' || value === 'shell' || value === 'git' || value === 'browser' || value === 'canvas' || isSubagentModule(value) || isParentModule(value) || isPiHistoryModule(value))), 'inbox', (module, state) => {
          const file = module === 'canvas' ? canvasDocument(state) : undefined;
          return file ? { file } : decodePiHistoryState(module, state);
        });
      if (tree) return { ...restoreBrowserLayout(tree, browserUrls), filePreviews: readFilePreviews(tree, filePreviews),
        maximizedZone: findZone(tree, ({ id }) => id === maximizedZone)?.id,
        seenSubagents: Array.isArray(seenSubagents) ? seenSubagents.filter(isTerminalKey) : [] };
    }
  } catch { /* Unavailable or invalid storage falls back to a fresh layout. */ }
  return { seenSubagents: [], browserUrls: {}, filePreviews: {}, tree: createZone(crypto.randomUUID(),
    { id: (startWithPi ? firstPiKey : undefined) ?? crypto.randomUUID(), value: startWithPi ? 'pi' : 'briefing' }) };
}

export function placeCanvas(layout: TaskLayout, file: CanvasFileName, newId: string): TaskLayout {
  const matches = (module: { value: TaskModule; state?: unknown }) => module.value === 'canvas' && canvasDocument(module.state) === file;
  const empty = (module: { value: TaskModule; state?: unknown }) => module.value === 'canvas' && !canvasDocument(module.state);
  const preferred = findZone(layout.tree, zone => zone.id === layout.maximizedZone) ?? findZone(layout.tree, () => true)!;
  const existingZone = findZone(layout.tree, zone => zone.modules.some(matches));
  const zone = existingZone ?? preferred;
  const existing = zone.modules.find(existingZone ? matches : empty);
  const moduleId = existing?.id ?? newId;
  const tree = existing ? activateModule(setModuleState(layout.tree, moduleId, { file }), zone.id, moduleId)
    : addModule<TaskModule>(layout.tree, zone.id, { id: moduleId, value: 'canvas', state: { file } });
  return { ...layout, tree, maximizedZone: layout.maximizedZone ? zone.id : undefined };
}

export function addStartedPi(layout: TaskLayout, keys: string[], select: boolean): TaskLayout {
  const zone = findZone(layout.tree, entry => entry.id === layout.maximizedZone) ?? findZone(layout.tree, () => true);
  if (!zone) return layout;
  let { tree } = layout;
  for (const id of keys) {
    if (!findZone(tree, entry => entry.modules.some(module => module.id === id))) {
      tree = addModule(tree, zone.id, { id, value: 'pi' }, select);
    }
  }
  return tree === layout.tree ? layout : { ...layout, tree };
}

export function saveTaskLayout(key: string, layout: TaskLayout) {
  // Persist Browser source destinations, not live views, popups, grants or Canvas paths.
  const saved = persistedZoneLayout(layout, (value) => !isMcpAppsModule(value) && !isTerminalLink(value) && value !== 'canvas-preview' && value !== 'html-browser');
  localStorage.setItem(key, JSON.stringify({ ...saved, seenSubagents: layout.seenSubagents, browserUrls: readBrowserUrls(saved.tree, layout.browserUrls),
    filePreviews: readFilePreviews(saved.tree, layout.filePreviews) }));
}
