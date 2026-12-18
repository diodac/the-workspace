import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkForkReleases } from './fork-releases';

test('fork monitoring is opt-in and compares stable releases to named fork branches', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'fork-monitor-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const signal = new AbortController().signal;
  const urls: string[] = [];
  const check = () => checkForkReleases(root, signal, async (input) => {
    const url = String(input);
    urls.push(url);
    if (url.endsWith('/releases/latest')) return Response.json({ tag_name: 'v1.2.3' });
    const status = url.match(/compare\/v1\.2\.3\.\.\.me:work\/(\w+)\?per_page=1$/)?.[1];
    return status === 'limited' ? new Response(null, { status: 403 }) : Response.json({ status });
  });
  assert.deepEqual(await check(), []);
  await mkdir(join(root, '.the-workspace'));
  const path = join(root, '.the-workspace', 'forks.json');
  await writeFile(path, '[{"upstream":"../invalid","owner":"me","branch":"main"}]');
  assert.equal((await check())[0].state, 'error');
  assert.deepEqual(urls, []);
  await writeFile(path, JSON.stringify(['ahead', 'limited', 'behind', 'diverged', 'identical'].map((status) => ({
    upstream: `org/project-${status}`, owner: 'me', branch: `work/${status}`,
  }))));
  const results = await check();
  assert.equal(urls[0], 'https://api.github.com/repos/org/project-ahead/releases/latest');
  assert.deepEqual(results.map((entry) => entry.state), ['current', 'error', 'update available', 'update available', 'current']);
  assert.equal(results[2].detail, 'org/project-behind v1.2.3');
});
