import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { isLegacyManualBrowserId } from '../../shared/browser';
import { addModule, colorModule, createZone, findZone, setModuleState, splitZone } from '../layout/zone-tree';
import { addStartedPi, canvasDocument, piHostTask, restoreTaskLayout, saveTaskLayout, taskLayoutKey, type TaskModule } from './task-layout';
import type { TaskSummary } from '../../shared/desktop-api';

import { childValue, discoverSubagentTabs, isParentOf } from './subagent-tabs-model';

test('nested subagents discovered out of order link to their immediate parent without taking focus', () => {
  const root = { id: randomUUID(), value: 'pi' } as const;
  const activity = { state: 'unknown', question: false } as const;
  const child = { id: randomUUID(), name: 'Coordinator', address: 't2', parent: 't1', parentTerminalKey: root.id, activity };
  const leaf = { id: randomUUID(), name: 'Review', address: 't3', parent: 't2', parentSubagentId: child.id, activity };
  const layout = discoverSubagentTabs({ tree: createZone<TaskModule>('zone', root), seenSubagents: [] }, [leaf, child]);
  assert.equal(layout.tree.kind, 'zone');
  assert.equal(layout.tree.activeId, root.id);
  assert.deepEqual(layout.tree.modules.map(module => module.value), ['pi', childValue(child.id), childValue(leaf.id)]);
  assert.equal(isParentOf(root, leaf), false);
  assert.equal(isParentOf({ id: randomUUID(), value: childValue(child.id) }, leaf), true);
  assert.equal(discoverSubagentTabs(layout, [child, leaf]), layout);
});

function useMemoryStorage(t: TestContext) {
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const disk = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => disk.get(key) ?? null,
    setItem: (key: string, value: string) => disk.set(key, value),
  } });
  t.after(() => {
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  return disk;
}

test('a nested-task Pi joins the caller’s zone without selecting it and restores in the host tab', t => {
  useMemoryStorage(t);
  const root = '/workspace', host = 'parent', child = 'nested';
  const key = taskLayoutKey(root, host, false);
  const tasks = new Map<string, TaskSummary>([host, child].map(id => [id, {
    id, title: id, archived: false, error: null, tags: [], workspacePath: id === host ? 'tasks/parent' : 'tasks/parent/tasks/nested',
  }]));
  const callerKey = randomUUID(), peerKey = randomUUID(), left = randomUUID(), right = randomUUID();
  const split = splitZone(createZone<TaskModule>(left, { id: randomUUID(), value: 'files' }), left, 'side-by-side', right);
  const layout = { ...restoreTaskLayout(key, true), tree: addModule<TaskModule>(split, right, { id: callerKey, value: 'pi' }) };
  const start = { terminalKey: peerKey, workingTaskId: child, beside: { taskId: host, terminalKey: callerKey } };
  const next = addStartedPi(layout, [start, start], true);
  const zone = findZone(next.tree, zone => zone.id === right);
  assert.equal(zone?.activeId, callerKey);
  assert.deepEqual(zone?.modules, [{ id: callerKey, value: 'pi' }, { id: peerKey, value: 'pi', state: { workingTaskId: child } }]);
  assert.equal(piHostTask(root, tasks, child, peerKey), child);
  saveTaskLayout(key, next);
  assert.deepEqual(restoreTaskLayout(key, true).tree, next.tree);
  assert.equal(piHostTask(root, tasks, child, peerKey), host);
});

test('module colors persist independently, reset and reject unknown palette entries', t => {
  const disk = useMemoryStorage(t);
  const id = randomUUID();
  const tree = createZone<TaskModule>(randomUUID(), { id, value: 'pi', title: 'Review' });
  tree.modules.push({ id: randomUUID(), value: 'pi' });
  const layout = restoreTaskLayout('layout', true);
  saveTaskLayout('layout', { ...layout, tree: colorModule(tree, id, 'indigo') });
  const restored = restoreTaskLayout('layout', true);
  assert.equal(restored.tree.kind, 'zone');
  assert.deepEqual(restored.tree.modules, [{ ...tree.modules[0], color: 'indigo' }, tree.modules[1]]);
  const saved = disk.get('layout')!;
  saveTaskLayout('layout', { ...restored, tree: colorModule(restored.tree, id) });
  assert.deepEqual(restoreTaskLayout('layout', true).tree, tree);
  disk.set('layout', saved.replace('indigo', 'invalid'));
  assert.deepEqual(restoreTaskLayout('layout', true).tree, tree);
});

test('legacy manual tabs keep their placement but start blank and become normal Browser tabs', t => {
  const disk = useMemoryStorage(t);
  const manual = '41d63bda-66b1-8c76-b97d-ddafeeec35f5';
  const ordinary = randomUUID();
  const tree = createZone(randomUUID(), { id: ordinary, value: 'browser' } as const);
  tree.modules.push({ id: manual, value: 'browser', title: 'Saved tab' });
  tree.activeId = manual;
  const oldUrl = 'https://legacy.example/restore?old=1';
  const privateUrl = 'https://manual.example/path?secret=1#private';
  // Even a stale or externally modified stored address must not be used.
  disk.set('layout', JSON.stringify({ tree, browserUrls: { [ordinary]: oldUrl, [manual]: privateUrl } }));
  const restored = restoreTaskLayout('layout', true);
  assert.equal(restored.tree.kind, 'zone');
  const id = restored.tree.activeId!;
  assert.notEqual(id, manual);
  assert.equal(isLegacyManualBrowserId(id), false);
  assert.deepEqual(restored.tree, { ...tree, activeId: id, modules: [tree.modules[0], { ...tree.modules[1], id }] });
  assert.deepEqual(restored.browserUrls, { [ordinary]: oldUrl });
  saveTaskLayout('layout', restored);
  assert.ok(!disk.get('layout')!.includes('manual.example'));

  const destination = 'https://normal.example/now-saved';
  restored.browserUrls[id] = destination;
  saveTaskLayout('layout', restored);
  assert.deepEqual(restoreTaskLayout('layout', true), restored);
});

test('Canvas modules restore root and artifact paths with the same basename independently', t => {
  const disk = useMemoryStorage(t);
  const left = randomUUID(), right = randomUUID(), first = randomUUID(), second = randomUUID();
  const split = splitZone(createZone<TaskModule>(left, { id: first, value: 'canvas' }), left, 'side-by-side', right);
  let tree = addModule<TaskModule>(split, right, { id: second, value: 'canvas' });
  tree = setModuleState(tree, first, { file: 'architecture.canvas.json' });
  tree = setModuleState(tree, second, { file: 'artefacts/design/architecture.canvas.json' });
  saveTaskLayout('canvas', { tree, seenSubagents: [], browserUrls: {}, filePreviews: {}, maximizedZone: undefined });
  assert.deepEqual(restoreTaskLayout('canvas', true).tree, tree);

  const invalid = disk.get('canvas')!.replace('"architecture.canvas.json"', '"artefacts/../outside.canvas.json"');
  disk.set('canvas', invalid);
  const restored = restoreTaskLayout('canvas', true).tree;
  const selectedFile = (id: string) => canvasDocument(findZone(restored, zone => zone.id === id)?.modules[0].state);
  assert.equal(selectedFile(left), undefined);
  assert.equal(selectedFile(right), 'artefacts/design/architecture.canvas.json');
});
