import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { createRepositorySync } from './repository-sync';

const execute = promisify(execFile);
async function git(cwd: string, ...args: string[]) {
  return (await execute('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', '-c', 'commit.gpgsign=false', ...args], { cwd })).stdout.trim();
}

test('repository sync updates clean references without fetching editable checkouts or changing dirty clones and worktrees', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workspace-repo-sync-'));
  const source = join(root, 'origin');
  const clean = join(root, 'repos', 'group', 'clean');
  const dirty = join(root, 'repos', 'dirty');
  const editable = join(root, 'repos', 'group', 'editable');
  const local = join(root, 'repos', 'offline');
  const task = join(root, 'tasks', 'example');
  const sync = createRepositorySync(root, () => {});
  try {
    await mkdir(join(root, 'repos', 'group'), { recursive: true });
    await mkdir(source);
    await git(source, 'init', '-b', 'main');
    await writeFile(join(source, 'data'), 'first');
    await git(source, 'add', 'data');
    await git(source, 'commit', '-m', 'First');
    await git(root, 'clone', source, clean);
    await git(root, 'clone', source, dirty);
    await git(root, 'clone', source, editable);
    await git(editable, 'config', '--local', 'workspace.editable', 'true');
    await git(clean, 'config', '--local', 'workspace.editable', 'false');
    await git(root, 'init', local);
    await git(clean, 'worktree', 'add', '-b', 'task', task);
    const first = await git(clean, 'rev-parse', 'HEAD');
    await writeFile(join(dirty, 'draft'), 'not committed');
    await writeFile(join(source, 'data'), 'second');
    await git(source, 'commit', '-am', 'Second');
    const second = await git(source, 'rev-parse', 'HEAD');
    await sync.refresh();
    const { entries, running, nextCheck } = sync.snapshot();
    assert.deepEqual(Object.fromEntries(entries.map(({ name, state }) => [name, state])), { dirty: 'blocked', 'group/clean': 'updated', 'group/editable': 'local', offline: 'local' });
    assert.equal(running, false);
    assert.ok(nextCheck && nextCheck > Date.now());
    assert.equal(await git(clean, 'rev-parse', 'HEAD'), second);
    assert.equal(await git(editable, 'rev-parse', 'HEAD'), first);
    assert.equal(await git(editable, 'rev-parse', 'origin/main'), first);
    assert.equal(await git(dirty, 'rev-parse', 'HEAD'), first);
    assert.equal(await git(dirty, 'rev-parse', 'origin/main'), second);
    assert.equal(await git(task, 'rev-parse', 'HEAD'), first);
    assert.equal(await readFile(join(dirty, 'draft'), 'utf8'), 'not committed');
  } finally { sync.close(); await rm(root, { force: true, recursive: true }); }
});
