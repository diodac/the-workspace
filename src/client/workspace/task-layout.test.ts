import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { manualBrowserId } from '../../shared/browser';
import { createZone } from '../layout/zone-tree';
import { restoreTaskLayout, saveTaskLayout, type TaskLayout } from './task-layout';

test('manual tab placement survives restart but its URL does not; a legacy Browser URL still restores', t => {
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
