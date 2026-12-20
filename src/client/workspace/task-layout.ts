import { isCanvasPath, type CanvasFileName } from '../../shared/canvas.mts';
import { isPiSessionKey, isTerminalKey, type TaskPiStarted, type TaskSummary } from '../../shared/desktop-api';
import { isTaskId } from '../../shared/workspace-links';
import { readBrowserUrls, restoreBrowserLayout } from './browser-layout';
import { isTerminalLink, type TerminalLink } from '../../shared/workspace-links';
import { activateModule, addModule, createZone, findZone, setModuleState } from '../layout/zone-tree';
import { decodeZoneTree, persistedZoneLayout } from '../layout/zone-layout-storage';
import { isPreviewModule, readFilePreviews, type PreviewLayout } from './preview-history';
import { isMcpAppsModule, type McpAppsModule } from './mcp-apps';
import { decodePiHistoryState, isPiHistoryModule, type PiHistoryModule } from './pi-history-model';
import type { HtmlBrowserModule } from './html-browser';

export type SubagentModule = `subagent:${string}`;
export type ParentModule = `parent:${string}`;
export type TaskPreviewModule = 'pi-response' | 'image-preview' | 'canvas-preview';
export type TaskModule = 'pi' | 'shell' | 'briefing' | 'journal' | 'files' | 'git' | 'browser' | 'canvas' | TaskPreviewModule | SubagentModule | ParentModule | McpAppsModule | PiHistoryModule | TerminalLink | HtmlBrowserModule;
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

export type StartedPi = Pick<TaskPiStarted, 'terminalKey' | 'beside'> & { workingTaskId?: string };

export function piWorkingTask(state: unknown): string | undefined {
  const id = state && typeof state === 'object' && 'workingTaskId' in state ? state.workingTaskId : undefined;
  return typeof id === 'string' && isTaskId(id) ? id : undefined;
}

function startedPiModule({ terminalKey, workingTaskId }: StartedPi) {
  return { id: terminalKey, value: 'pi' as const, state: workingTaskId ? { workingTaskId } : undefined };
}

export function restoreTaskLayout(key: string, canRun: boolean, startWithPi = canRun, firstPi?: StartedPi): TaskLayout {
  try {
    const value = localStorage.getItem(key);
    if (value && value.length <= 256 * 1024) {
      const { tree: saved, maximizedZone, seenSubagents, browserUrls, filePreviews } = JSON.parse(value);
      const tree = decodeZoneTree(saved, isTerminalKey, (value): value is TaskModule => value === 'files' || value === 'briefing' || value === 'journal' || isPreviewModule(value)
        || (canRun && (value === 'pi' || value === 'shell' || value === 'git' || value === 'browser' || value === 'canvas' || isSubagentModule(value) || isParentModule(value) || isPiHistoryModule(value))), 'inbox', (module, state) => {
          const workingTaskId = module === 'pi' ? piWorkingTask(state) : undefined;
          if (workingTaskId) return { workingTaskId };
          const file = module === 'canvas' ? canvasDocument(state) : undefined;
          return file ? { file } : decodePiHistoryState(module, state);
        });
      if (tree) return { ...restoreBrowserLayout(tree, browserUrls), filePreviews: readFilePreviews(tree, filePreviews),
        maximizedZone: findZone(tree, ({ id }) => id === maximizedZone)?.id,
        seenSubagents: Array.isArray(seenSubagents) ? seenSubagents.filter(isTerminalKey) : [] };
    }
  } catch { /* Unavailable or invalid storage falls back to a fresh layout. */ }
  return { seenSubagents: [], browserUrls: {}, filePreviews: {}, tree: createZone(crypto.randomUUID(),
    startWithPi && firstPi ? startedPiModule(firstPi) : { id: crypto.randomUUID(), value: startWithPi ? 'pi' : 'briefing' }) };
}

// The process belongs to its working task; the saved layout owns its visual placement.
export function piHostTask(root: string, tasks: ReadonlyMap<string, TaskSummary>, taskId: string, terminalKey?: string): string {
  const path = tasks.get(taskId)?.workspacePath?.replaceAll('\\', '/');
  if (!terminalKey || !path) return taskId;
  for (const host of tasks.values()) {
    const hostPath = host.workspacePath?.replaceAll('\\', '/');
    if (!hostPath || host.archived || host.error || !path.startsWith(`${hostPath}/tasks/`)) continue;
    const { tree } = restoreTaskLayout(taskLayoutKey(root, host.id, false), true);
    if (findZone(tree, zone => zone.modules.some(module => module.id === terminalKey && module.value === 'pi'
      && piWorkingTask(module.state) === taskId))) return host.id;
  }
  return taskId;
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

export function addStartedPi(layout: TaskLayout, starts: readonly StartedPi[], select: boolean): TaskLayout {
  let { tree } = layout;
  for (const start of starts) {
    if (findZone(tree, entry => entry.modules.some(module => module.id === start.terminalKey))) continue;
    const anchor = start.beside?.terminalKey;
    const zone = (anchor && findZone(tree, entry => entry.modules.some(module => module.id === anchor)))
      || findZone(tree, entry => entry.id === layout.maximizedZone) || findZone(tree, () => true);
    if (zone) tree = addModule(tree, zone.id, startedPiModule(start), select && !start.beside);
  }
  return tree === layout.tree ? layout : { ...layout, tree };
}

export function saveTaskLayout(key: string, layout: TaskLayout) {
  // Persist Browser source destinations, not live views, popups, grants or Canvas paths.
  const saved = persistedZoneLayout(layout, (value) => !isMcpAppsModule(value) && !isTerminalLink(value) && value !== 'canvas-preview' && value !== 'html-browser');
  localStorage.setItem(key, JSON.stringify({ ...saved, seenSubagents: layout.seenSubagents, browserUrls: readBrowserUrls(saved.tree, layout.browserUrls),
    filePreviews: readFilePreviews(saved.tree, layout.filePreviews) }));
}
