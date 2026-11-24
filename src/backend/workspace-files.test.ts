import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createWorkspaceFiles } from './workspace-files';

test('browser starts in the task, reads UTF-8, and rejects outside, linked, and large files', async () => {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), 'workspace-files-')));
  try {
    const root = join(scratch, 'workspace');
    const directory = join(root, 'tasks', 'example');
    await mkdir(join(directory, 'repo'), { recursive: true });
    await writeFile(join(directory, 'README.md'), '# Preview');
    await writeFile(join(directory, 'large.txt'), Buffer.alloc(512 * 1024 + 1, 32));
    await writeFile(join(directory, 'binary'), Buffer.from([0, 255]));
    await writeFile(join(scratch, 'outside.txt'), 'Do not read');
    await symlink(scratch, join(directory, 'outside'));
    const browser = createWorkspaceFiles({
      listTasks: async () => ({ root, tasks: [] }),
      readTask: async () => ({ directory, id: 'example', title: 'Example', archived: false, tags: [], error: null, markdown: '' }),
    });
    const listing = await browser.list(root, 'example', null);
    assert.equal(listing.path, 'tasks/example');
    assert.equal(listing.entries[0].name, 'repo');
    assert.equal(listing.entries.some(({ name }) => name === 'outside'), false);
    assert.deepEqual(await browser.read(root, 'tasks/example/README.md'), { path: 'tasks/example/README.md', text: '# Preview' });
    assert.deepEqual((await browser.list(root, 'example', '')).entries.map(({ name }) => name), ['tasks']);
    await assert.rejects(browser.read(root, '../outside.txt'), /outside the workspace/);
    await assert.rejects(browser.read(root, 'tasks/example/outside/outside.txt'), /Symbolic links/);
    await assert.rejects(browser.read(root, 'tasks/example/binary'), /not UTF-8/);
    await assert.rejects(browser.read(root, 'tasks/example/large.txt'), /512 KiB/);

    const relativeFile = 'tasks/example/README.md';
    const version = await browser.version(root, relativeFile);
    assert.ok(version);
    assert.equal(await browser.version(root, relativeFile), version);
    await writeFile(join(directory, 'replacement'), '# Changed');
    await rename(join(directory, 'replacement'), join(root, relativeFile));
    assert.notEqual(await browser.version(root, relativeFile), version);
    await rm(join(root, relativeFile));
    await assert.rejects(browser.version(root, relativeFile), { code: 'ENOENT' });
    await assert.rejects(browser.version(root, '../outside.txt'), /outside the workspace/);
    await assert.rejects(browser.version(root, 'tasks/example/outside/outside.txt'), /Symbolic links/);
    assert.equal(await browser.version(root, '.the-workspace/archive/tasks/retired/retired.md'), null);
  } finally { await rm(scratch, { force: true, recursive: true }); }
});
