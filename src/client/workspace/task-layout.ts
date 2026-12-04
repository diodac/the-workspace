import { isCanvasFileName } from '../../shared/canvas.mts';
import { isPiSessionKey, isTerminalKey } from '../../shared/desktop-api';
import { browserUrl, isManualBrowserId } from '../../shared/browser';
import { isTerminalLink, type TerminalLink } from '../../shared/workspace-links';
import { addModule, createZone, findZone, type ZoneTree } from '../layout/zone-tree';
import { decodeZoneTree, persistedZoneLayout } from '../layout/zone-layout-storage';
import { isPreviewModule, readFilePreviews, type PreviewLayout } from './preview-history';
import { isMcpAppsModule, type McpAppsModule } from './mcp-apps';
import { decodePiHistoryState, isPiHistoryModule, type PiHistoryModule } from './pi-history';

export type SubagentModule = `subagent:${string}`;
export type ParentModule = `parent:${string}`;
export type TaskPreviewModule = 'pi-response' | 'image-preview' | 'canvas-preview';
export type TaskModule = 'pi' | 'shell' | 'briefing' | 'files' | 'git' | 'browser' | 'browser-for-pi' | 'canvas' | TaskPreviewModule | SubagentModule | ParentModule | McpAppsModule | PiHistoryModule | TerminalLink;
export const isSubagentModule = (value: unknown): value is SubagentModule => typeof value === 'string' && value.startsWith('subagent:') && isTerminalKey(value.slice(9));
export const isParentModule = (value: unknown): value is ParentModule => typeof value === 'string' && value.startsWith('parent:') && isPiSessionKey(value.slice(7));
export const isLeadPiModule = (value: TaskModule) => value === 'pi' || isParentModule(value);
export const isPiModule = (value: TaskModule) => isLeadPiModule(value) || isSubagentModule(value);
export type TaskLayout = PreviewLayout<TaskModule> & { seenSubagents: string[]; browserUrls: Record<string, string> };

function readBrowserUrls(tree: ZoneTree<TaskModule>, stored: unknown): Record<string, string> {
  const urls: Record<string, string> = {};
  if (!stored || typeof stored !== 'object') return urls;
  const entries = stored as Record<string, unknown>;
  function visit(node: ZoneTree<TaskModule>) {
    if (node.kind === 'split') { visit(node.first); visit(node.second); return; }
    for (const { id, value } of node.modules) {
      if (value !== 'browser' || isManualBrowserId(id) || !Object.hasOwn(entries, id)) continue;
      const url = browserUrl(entries[id]);
      if (url) urls[id] = url.href;
    }
  }
  visit(tree);
  return urls;
}

export function canvasDocument(state: unknown) {
  const file = state && typeof state === 'object' && 'file' in state ? state.file : undefined;
  return isCanvasFileName(file) ? file : undefined;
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
      if (tree) return { tree, browserUrls: readBrowserUrls(tree, browserUrls), filePreviews: readFilePreviews(tree, filePreviews),
        maximizedZone: findZone(tree, ({ id }) => id === maximizedZone)?.id,
        seenSubagents: Array.isArray(seenSubagents) ? seenSubagents.filter(isTerminalKey) : [] };
    }
  } catch { /* Unavailable or invalid storage falls back to a fresh layout. */ }
  return { seenSubagents: [], browserUrls: {}, filePreviews: {}, tree: createZone(crypto.randomUUID(),
    { id: (startWithPi ? firstPiKey : undefined) ?? crypto.randomUUID(), value: startWithPi ? 'pi' : 'briefing' }) };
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
  // Persist Pi-compatible Browser destinations, not live views, manual addresses, grants or Canvas paths.
  const saved = persistedZoneLayout(layout, (value) => !isMcpAppsModule(value) && !isTerminalLink(value) && value !== 'canvas-preview');
  localStorage.setItem(key, JSON.stringify({ ...saved, seenSubagents: layout.seenSubagents, browserUrls: readBrowserUrls(saved.tree, layout.browserUrls),
    filePreviews: readFilePreviews(saved.tree, layout.filePreviews) }));
}
