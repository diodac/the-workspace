import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { watchActiveTasks } from './task-watcher';
import type { CanvasFileChange } from '../shared/canvas.mts';

async function until(predicate: () => boolean) {
  for (let attempt = 0; attempt < 150; attempt++) {
    if (predicate()) return;
    await delay(20);
  }
  assert.fail('Task watcher did not report the expected change.');
}

test('reports active task topology and atomic briefing edits, but ignores archive and worktree changes', { timeout: 15_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'workspace-tasks-watch-'));
  const tasks = join(root, 'tasks');
  const parent = join(tasks, 'parent');
  const child = join(parent, 'tasks/child');
  const worktree = join(child, 'tasks');
  const archive = join(root, '.the-workspace/archive/tasks/retired');
  const changes = new Set<string>();
  const errors: unknown[] = [];
  let notifications = 0;
  let stop: (() => void) | undefined;
  try {
    await Promise.all([join(worktree, 'noise'), join(child, 'repo/src'), archive].map((path) => mkdir(path, { recursive: true })));
    await writeFile(join(worktree, '.git'), 'gitdir: elsewhere\n');
    await writeFile(join(child, 'child.md'), '# Before');
    await symlink(archive, join(tasks, 'linked'));
    stop = watchActiveTasks(root, (ids) => { notifications++; for (const id of ids) changes.add(id); }, (error) => errors.push(error));
    await until(() => changes.has('parent') && changes.has('child'));
    assert.deepEqual([...changes].sort(), ['child', 'parent']);
    await delay(200);
    changes.clear();
    const beforeNoise = notifications;
    await writeFile(join(archive, 'retired.md'), '# Edit archive');
    await writeFile(join(worktree, 'noise/noise.md'), '# Not a task');
    await writeFile(join(child, 'repo/src/code.js'), '');
    await writeFile(join(child, 'AGENTS.md'), '# Not the briefing');
    await delay(300);
    assert.equal(notifications, beforeNoise);

    await writeFile(join(child, '.temp'), '# Atomic');
    await rename(join(child, '.temp'), join(child, 'child.md'));
    await until(() => changes.has('child'));
    assert.deepEqual([...changes], ['child']);
    changes.clear();
    await writeFile(join(child, 'child.md'), '# Saved again');
    await until(() => changes.has('child'));
    changes.clear();

    const added = join(parent, 'tasks/added');
    await mkdir(added);
    await until(() => changes.has('added'));
    changes.clear();
    await rename(added, join(parent, 'tasks/renamed'));
    await until(() => changes.has('added') && changes.has('renamed'));
    changes.clear();
    await rm(tasks, { recursive: true });
    await until(() => changes.has('parent') && changes.has('child') && changes.has('renamed'));
    changes.clear();
    await mkdir(join(tasks, 'new'), { recursive: true });
    await until(() => changes.has('new'));
    stop();
    const beforeStop = notifications;
    await writeFile(join(tasks, 'new/new.md'), '# Closed');
    await delay(300);
    assert.equal(notifications, beforeStop);
    assert.deepEqual(errors, []);
  } finally {
    stop?.();
    await rm(root, { force: true, recursive: true });
  }
});

test('canvas events isolate named documents and ignore lock/temp files without refreshing the catalog', { timeout: 15_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'workspace-canvas-watch-'));
  const task = join(root, 'tasks/parent/tasks/child');
  const name = 'primary.canvas.json';
  const second = 'secondary.canvas.json';
  const file = join(task, name);
  const temporary = `${file}.tmp`;
  const changes: CanvasFileChange[] = [];
  const errors: unknown[] = [];
  let catalog = 0;
  let stop: (() => void) | undefined;
  try {
    await mkdir(task, { recursive: true });
    await writeFile(file, 'original');
    stop = watchActiveTasks(root, () => { catalog++; }, error => errors.push(error), files => changes.push(...files));
    await until(() => changes.some(({ taskId, file }) => taskId === 'child' && file === null));
    const initialCatalog = catalog;
    changes.length = 0;
    await writeFile(`${file}.lock`, 'busy');
    await writeFile(temporary, 'replacement');
    await delay(250);
    assert.deepEqual(changes, []);
    const expect = async (file: string) => {
      await until(() => changes.length > 0);
      assert.deepEqual(changes.splice(0), [{ taskId: 'child', file }]);
    };
    await rename(temporary, file);
    await expect(name);
    await writeFile(join(task, second), 'other');
    await expect(second);
    await rm(file);
    await expect(name);
    await writeFile(file, 'recreated');
    await expect(name);
    assert.equal(catalog, initialCatalog);
    stop();
    await writeFile(file, 'after stop');
    await delay(250);
    assert.deepEqual(changes, []);
    assert.deepEqual(errors, []);
  } finally {
    stop?.();
    await rm(root, { force: true, recursive: true });
  }
});
