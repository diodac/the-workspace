import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { RepositoryEntry } from '../shared/runtime-status';

// Public GitHub repositories only. Never send local credentials or contact a configured host.
export async function checkForkReleases(root: string, signal: AbortSignal, request = fetch): Promise<RepositoryEntry[]> {
  let forks: unknown;
  try {
    forks = JSON.parse(await readFile(join(root, '.the-workspace', 'forks.json'), 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
  }
  const invalid: RepositoryEntry = { name: 'Fork monitoring', state: 'error', lastFetched: null, detail: 'Check .the-workspace/forks.json.' };
  if (!Array.isArray(forks) || forks.length > 10) return [invalid];
  const results: RepositoryEntry[] = [];
  const get = async (path: string) => {
    const response = await request(`https://api.github.com/repos/${path}`, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]), redirect: 'error',
      headers: { 'User-Agent': 'The-Workspace' },
    });
    if (!response.ok) throw new Error('GitHub request failed');
    return response.json();
  };
  for (const fork of forks) {
    signal.throwIfAborted();
    const { upstream, owner, branch } = fork ?? {};
    if (typeof upstream !== 'string' || !/^[\w-]+\/[\w-][\w.-]*$/.test(upstream)
      || typeof owner !== 'string' || !/^[\w-]+$/.test(owner)
      || typeof branch !== 'string' || !/^[\w-][\w./-]*$/.test(branch) || branch.includes('..')) return [invalid];
    const name = `${owner}/${upstream.split('/')[1]} · ${branch}`;
    try {
      const { tag_name: tag } = await get(`${upstream}/releases/latest`);
      if (typeof tag !== 'string' || !/^[\w-][\w.+-]*$/.test(tag)) throw new Error('Invalid release');
      // Compare ancestry, not package versions: a fork normally has its own commits.
      const { status } = await get(`${upstream}/compare/${encodeURIComponent(tag)}...${owner}:${branch}?per_page=1`);
      if (!['ahead', 'identical', 'behind', 'diverged'].includes(status)) throw new Error('Invalid comparison');
      const missing = status === 'behind' || status === 'diverged';
      results.push({ name, state: missing ? 'update available' : 'current', lastFetched: null,
        detail: `${upstream} ${tag}` });
    } catch {
      signal.throwIfAborted();
      results.push({ name, state: 'error', lastFetched: null, detail: `Could not compare with the latest release of ${upstream}. Check GitHub access and rate limits.` });
    }
  }
  return results;
}
