import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { isLegacyManualBrowserId } from '../../shared/browser';
import { addModule, createZone, findZone, setModuleState, splitZone } from '../layout/zone-tree';
import { canvasDocument, restoreTaskLayout, saveTaskLayout, type TaskModule } from './task-layout';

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
