import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { filterAndRewriteLaunchConfig } from '../lib/launch.js';

test('rewrites compounds that use the task worktrees without depending on their names', t => {
  const root = mkdtempSync(join(tmpdir(), 'workspace-launch-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const input = join(root, 'source.json');
  const output = join(root, 'task/launch.json');
  const external = { folder: 'Tools', name: 'Proxy' };
  writeFileSync(input, JSON.stringify({
    configurations: [
      { name: 'Catalog', cwd: '${workspaceFolder}/repos/example/catalog-api' },
      { name: 'Cache', cwd: '${workspaceFolder}/repos/example/cache' },
    ],
    compounds: [
      { name: 'Debug sample stack', configurations: ['Catalog', 'Cache', external], stopAll: false },
      { name: 'Start only the cache', configurations: ['Cache'] },
    ],
  }));
  assert.equal(filterAndRewriteLaunchConfig(input, ['example/catalog-api'], output, false, { taskFolderName: 'my-task' }), 1);
  assert.deepEqual(JSON.parse(readFileSync(output, 'utf8')), {
    version: '0.2.0',
    configurations: [{ name: 'Catalog', cwd: '${workspaceFolder}/catalog-api' }],
    compounds: [{ name: 'Debug sample stack', configurations: [
      { folder: 'my-task', name: 'Catalog' }, { folder: 'the-workspace', name: 'Cache' }, external,
    ], stopAll: false }],
  });

  const launchOptions = { compounds: ['Start only the cache'], stopAll: true };
  filterAndRewriteLaunchConfig(input, ['example/catalog-api'], output, false, { taskFolderName: 'my-task', launchOptions });
  assert.deepEqual(JSON.parse(readFileSync(output, 'utf8')).compounds, [{
    name: 'Start only the cache', configurations: [{ folder: 'the-workspace', name: 'Cache' }], stopAll: true,
  }]);
});
