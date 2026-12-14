import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TaskSummary } from '../../shared/desktop-api';
import { canvasFileTarget } from './canvas-file-navigation';

const task = (id: string, workspacePath: string, state?: Partial<TaskSummary>): TaskSummary => ({
  id, workspacePath, title: id, tags: [], error: null, archived: false, ...state,
});
const tasks = new Map([
  task('parent', 'tasks/parent'),
  task('child', 'tasks/parent/tasks/child'),
  task('archived', 'tasks/archived', { archived: true }),
  task('invalid', 'tasks/invalid', { error: 'Invalid task' }),
].map(item => [item.id, item]));

test('Files routes root and artifact Canvas documents to their exact owning task', () => {
  assert.deepEqual(canvasFileTarget('tasks/parent/model.canvas.json', tasks), { taskId: 'parent', file: 'model.canvas.json' });
  assert.deepEqual(canvasFileTarget('tasks/parent/tasks/child/artefacts/ris3/model.canvas.json', tasks), {
    taskId: 'child', file: 'artefacts/ris3/model.canvas.json',
  });
});

test('Files does not offer a Canvas module for unrelated, misplaced, or unavailable files', () => {
  for (const path of ['model.canvas.json', 'tasks/parent/model.md', 'tasks/parent/repo/model.canvas.json',
    'tasks/archived/model.canvas.json', 'tasks/invalid/model.canvas.json', 'tasks/unknown/model.canvas.json',
    'tasks/child/model.canvas.json', 'tasks/other/tasks/child/model.canvas.json',
    'tasks/parent/artefacts/../model.canvas.json']) assert.equal(canvasFileTarget(path, tasks), undefined, path);
});
