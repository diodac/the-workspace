import { watch, type FSWatcher, type Stats } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { isTaskId } from '../shared/workspace-links';
import { isCanvasFileName, type CanvasFileChange } from '../shared/canvas.mts';

async function statIfPresent(path: string) {
  try { return await lstat(path); }
  catch (error) {
    if (!isMissing(error)) throw error;
  }
}

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

// Watch directories so saves by rename do not orphan a briefing's watch.
export function watchActiveTasks(root: string, changed: (taskIds: string[]) => void, onError: (error: unknown) => void,
  canvasChanged?: (files: CanvasFileChange[]) => void): () => void {
  const tasksDir = join(root, 'tasks');
  const handles = new Map<string, { identity: string; watcher: FSWatcher }>();
  let previous = new Map<string, { id: string; identity: string }>();
  const pending = new Set<string>();
  const canvases = new Map<string, Set<CanvasFileChange['file']>>();
  let notifyCatalog = false;
  let debounce: ReturnType<typeof setTimeout> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let scanning = false;
  let scanAgain = false;
  let closed = false;
  let needsSnapshot = true;

  function markCanvas(taskId: string, file: CanvasFileChange['file']) {
    if (!canvasChanged) return;
    const names = canvases.get(taskId);
    if (file === null || !names) canvases.set(taskId, new Set([file]));
    else if (!names.has(null)) names.add(file);
  }

  function notify() {
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      if (closed) return;
      const ids = [...pending];
      const files = [...canvases].flatMap(([taskId, names]) => [...names].map(file => ({ taskId, file })));
      const catalog = notifyCatalog;
      pending.clear();
      canvases.clear();
      notifyCatalog = false;
      if (catalog) changed(ids);
      if (!closed && files.length) canvasChanged?.(files);
    }, 120);
  }

  function retryScan(error: unknown) {
    if (closed) return;
    if (!isMissing(error)) onError(error);
    needsSnapshot = true;
    clearTimeout(retry);
    retry = setTimeout(() => void reconcile(), 1000);
  }

  function attach(path: string, stat: Stats, listener: (name: string | null) => void) {
    const identity = `${stat.dev}:${stat.ino}`;
    const current = handles.get(path);
    if (current?.identity !== identity) {
      current?.watcher.close();
      handles.delete(path);
      const watcher = watch(path, { persistent: false }, (_event, name) => {
        if (!closed && handles.get(path)?.watcher === watcher) listener(name);
      });
      handles.set(path, { identity, watcher });
      watcher.on('error', (error) => {
        if (handles.get(path)?.watcher !== watcher) return;
        watcher.close();
        handles.delete(path);
        retryScan(error);
      });
    }
    return identity;
  }

  async function reconcile() {
    if (closed) return;
    if (scanning) { scanAgain = true; return; }
    clearTimeout(retry);
    scanning = true;
    try {
      const keep = new Set([root]);
      const found = new Map<string, { id: string; identity: string }>();
      const rootStat = await lstat(root);
      if (closed) return;
      attach(root, rootStat, (name) => { if (name === null || name === 'tasks') void reconcile(); });
      const containers = [tasksDir];
      while (containers.length && !closed) {
        const dir = containers.pop()!;
        const stat = await statIfPresent(dir);
        if (closed) return;
        if (!stat?.isDirectory() || (dir !== tasksDir && await statIfPresent(join(dir, '.git')))) continue;
        if (closed) return;
        attach(dir, stat, (name) => {
          if (name === null || name === '.git' || isTaskId(name)) void reconcile();
        });
        keep.add(dir);
        const entries = await readdir(dir, { withFileTypes: true });
        for (const entry of entries) {
          if (!entry.isDirectory() || !isTaskId(entry.name)) continue;
          const id = entry.name;
          const task = join(dir, id);
          const taskStat = await statIfPresent(task);
          if (closed) return;
          if (!taskStat?.isDirectory()) continue;
          const identity = attach(task, taskStat, (name) => {
            if (name === null || name === `${id}.md`) { pending.add(id); notifyCatalog = true; notify(); }
            if (canvasChanged && (name === null || isCanvasFileName(name))) { markCanvas(id, name); notify(); }
            if (name === null || name === 'tasks') void reconcile();
          });
          keep.add(task);
          found.set(task, { id, identity });
          containers.push(join(task, 'tasks'));
        }
      }
      if (closed) return;
      for (const [path, { watcher }] of handles) {
        if (keep.has(path)) continue;
        watcher.close();
        handles.delete(path);
      }
      for (const [path, { id, identity }] of found) {
        if (needsSnapshot || previous.get(path)?.identity !== identity) {
          pending.add(id);
          markCanvas(id, null);
        }
      }
      for (const [path, { id }] of previous) {
        if (!found.has(path)) {
          pending.add(id);
          markCanvas(id, null);
        }
      }
      previous = found;
      if (needsSnapshot || pending.size) notifyCatalog = true;
      if (notifyCatalog || canvases.size) notify();
      needsSnapshot = false;
    } catch (error) { retryScan(error); }
    finally {
      scanning = false;
      if (scanAgain) { scanAgain = false; void reconcile(); }
    }
  }

  void reconcile();
  return () => {
    closed = true;
    clearTimeout(retry);
    clearTimeout(debounce);
    for (const { watcher } of handles.values()) watcher.close();
    handles.clear();
  };
}
