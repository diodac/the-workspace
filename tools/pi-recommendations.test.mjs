import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { piRecommendations } from './pi-recommendations.mjs';

test('personal declarations suppress duplicate installs without exposing private sources', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'pi-recommendations-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const empty = await piRecommendations(dir);
  assert.ok(empty.every(item => item.status === 'missing' && /^[a-zA-Z0-9:@._/-]+$/.test(item.source)));
  assert.equal(new Set(empty.map(item => item.name)).size, empty.length);
  const file = join(dir, 'settings.json');
  await writeFile(file, JSON.stringify({ packages: [
    'git:git@github.com:diodac/pi-mcp-adapter.git@workspace/mcp-apps',
    { source: 'npm:@juicesharp/rpiv-todo@2.16.0', extensions: [] },
    '/private/example/pi-tidy', 'npm:pi-web-access',
  ] }));
  const items = await piRecommendations(dir);
  assert.ok(!JSON.stringify(items).includes('/private/example'));
  const status = name => items.find(item => item.name === name).status;
  assert.equal(status('pi-mcp-adapter'), 'configured');
  assert.equal(status('@juicesharp/rpiv-todo'), 'configured');
  assert.equal(status('pi-tidy'), 'alternative');
  assert.equal(status('pi-web-access'), 'alternative');
  await writeFile(file, '{"packages":[{}]}');
  await assert.rejects(() => piRecommendations(dir), /Invalid Pi package/);
});
