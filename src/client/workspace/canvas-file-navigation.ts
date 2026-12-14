import { createContext } from 'react';
import { isCanvasPath } from '../../shared/canvas.mts';
import type { CanvasOpenRequest } from '../../shared/canvas-inspection';
import type { TaskSummary } from '../../shared/desktop-api';
import { isTaskId } from '../../shared/workspace-links';

// Files uses workspace-relative paths; Canvas needs the owning task and a task-relative path.
export function canvasFileTarget(path: string, tasks: ReadonlyMap<string, TaskSummary>): Pick<CanvasOpenRequest, 'taskId' | 'file'> | undefined {
  const parts = path.split('/');
  for (let i = 0; parts[i] === 'tasks' && i + 2 < parts.length; i += 2) {
    const taskId = parts[i + 1];
    if (!isTaskId(taskId)) return;
    const file = parts.slice(i + 2).join('/');
    if (!isCanvasPath(file)) continue;
    const task = tasks.get(taskId);
    if (task?.workspacePath === parts.slice(0, i + 2).join('/') && !task.archived && !task.error) return { taskId, file };
    return;
  }
}

export const CanvasFileNavigation = createContext<((path: string) => (() => void) | undefined) | null>(null);
