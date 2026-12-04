import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { manualBrowserId } from '../../shared/browser';
import { addModule, createZone, findZone, setModuleState, splitZone } from '../layout/zone-tree';
import { canvasDocument, restoreTaskLayout, saveTaskLayout, type TaskLayout, type TaskModule } from './task-layout';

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

test('manual tab placement survives restart but its URL does not; a legacy Browser URL still restores', t => {
  const disk = useMemoryStorage(t);
  const manual = manualBrowserId(randomUUID());
  const legacy = randomUUID();
  const tree = createZone(randomUUID(), { id: legacy, value: 'browser' } as const);
  tree.modules.push({ id: manual, value: 'browser' });
  tree.activeId = manual;
  const oldUrl = 'https://legacy.example/restore?old=1';
  const privateUrl = 'https://manual.example/path?secret=1#private';
  const layout: TaskLayout = { tree, seenSubagents: [], browserUrls: { [legacy]: oldUrl, [manual]: privateUrl }, filePreviews: {} };
  saveTaskLayout('layout', layout);
  const saved = disk.get('layout')!;
  assert.ok(!saved.includes('manual.example'));
  assert.deepEqual(JSON.parse(saved).browserUrls, { [legacy]: oldUrl });

  // Even a stale or externally modified stored address must not be used.
  disk.set('layout', JSON.stringify({ ...JSON.parse(saved), browserUrls: layout.browserUrls }));
  const restored = restoreTaskLayout('layout', true);
  assert.deepEqual(restored.tree, tree);
  assert.deepEqual(restored.browserUrls, { [legacy]: oldUrl });
});

test('two side-by-side Canvas modules restore independently and reject invalid stored filenames', t => {
  const disk = useMemoryStorage(t);
  const left = randomUUID(), right = randomUUID(), first = randomUUID(), second = randomUUID();
  const split = splitZone(createZone<TaskModule>(left, { id: first, value: 'canvas' }), left, 'side-by-side', right);
  let tree = addModule<TaskModule>(split, right, { id: second, value: 'canvas' });
  tree = setModuleState(tree, first, { file: 'architecture.canvas.json' });
  tree = setModuleState(tree, second, { file: 'dependencies.canvas.json' });
  saveTaskLayout('canvas', { tree, seenSubagents: [], browserUrls: {}, filePreviews: {}, maximizedZone: undefined });
  assert.deepEqual(restoreTaskLayout('canvas', true).tree, tree);

  const invalid = disk.get('canvas')!.replace('architecture.canvas.json', '../outside.canvas.json');
  disk.set('canvas', invalid);
  const restored = restoreTaskLayout('canvas', true).tree;
  const selectedFile = (id: string) => canvasDocument(findZone(restored, zone => zone.id === id)?.modules[0].state);
  assert.equal(selectedFile(left), undefined);
  assert.equal(selectedFile(right), 'dependencies.canvas.json');
});
