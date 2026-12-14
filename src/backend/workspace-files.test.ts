import assert from 'node:assert/strict';
import { readdirSync, statSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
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

test('Pi file links resolve from the launching directory and stay inside the workspace', async t => {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), 'workspace-file-links-')));
  t.after(() => rm(scratch, { force: true, recursive: true }));
  const root = join(scratch, 'workspace');
  const cwd = join(root, 'tasks', 'parent', 'tasks', 'child', 'repo');
  await mkdir(cwd, { recursive: true });
  await writeFile(join(cwd, 'model.md'), '# Model');
  await writeFile(join(cwd, '..', 'Próby #1.md'), '# Tests');
  await writeFile(join(scratch, 'outside.md'), 'Do not read');
  await symlink(scratch, join(cwd, 'outside'));
  const browser = createWorkspaceFiles({ listTasks: async () => ({ root, tasks: [] }), readTask: async () => { throw new Error('Unexpected task lookup'); } });
  const link = (href: string) => browser.resolveRelativeLink(root, cwd, href);

  assert.equal(await link('model.md'), 'tasks/parent/tasks/child/repo/model.md');
  assert.equal(await link('./model.md'), 'tasks/parent/tasks/child/repo/model.md');
  assert.equal(await link('../Pr%C3%B3by%20%231.md#check'), 'tasks/parent/tasks/child/Próby #1.md');
  for (const href of ['', '#model', 'https://example.test/model.md', 'workspace://task/child', 'file:///etc/hosts',
    '//example.test/model.md', '/etc/hosts', '%2Fetc%2Fhosts', 'model%00.md', 'model%FF.md']) assert.equal(await link(href), undefined, href);
  await assert.rejects(link('missing.md'), { code: 'ENOENT' });
  await assert.rejects(link('.'), /not point to a regular file/);
  await assert.rejects(link(`${'../'.repeat(6)}outside.md`), /outside the workspace/);
  await assert.rejects(link('outside/outside.md'), /Symbolic links/);
  await assert.rejects(link('%2eGit/config'), /metadata/);
  await assert.rejects(link('.the-workspace/state'), /metadata/);
  await assert.rejects(browser.resolveRelativeLink(root, scratch, '../outside.md'), /Pi directory is outside the workspace/);
});

async function dropFixture(t: TestContext) {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), 'workspace-file-drop-')));
  t.after(() => rm(scratch, { force: true, recursive: true }));
  const root = join(scratch, 'workspace');
  const path = 'tasks/sample/assets';
  const destination = join(root, path);
  const external = join(scratch, 'external');
  await Promise.all([destination, external].map(folder => mkdir(folder, { recursive: true })));
  const browser = createWorkspaceFiles({ listTasks: async () => ({ root, tasks: [] }), readTask: async () => { throw new Error('Unexpected task lookup'); } });
  const copy = (sources: unknown, checkScope = () => {}) => browser.copyDroppedFiles(root, path, sources, checkScope);
  return { scratch, root, path, destination, external, browser, copy };
}

test('native drop copies binary and text files, keeps originals and skips occupied names and non-files', async t => {
  const { destination, external, copy } = await dropFixture(t);
  const files = ['Hello world.txt', 'scan.bin', 'duplicate.txt', 'linked.txt', 'folder', '.git'].map(name => join(external, name));
  const bytes = Buffer.alloc(640 * 1024, 0xab);
  await Promise.all([writeFile(files[0], 'Notes'), writeFile(files[1], bytes), writeFile(files[2], 'New'),
    writeFile(join(destination, 'duplicate.txt'), 'Keep'), symlink(files[0], files[3]), mkdir(files[4]), writeFile(files[5], 'Metadata')]);
  assert.deepEqual(await copy(files), { copied: ['Hello world.txt', 'scan.bin'], skipped: [
    { name: 'duplicate.txt', reason: 'exists' }, { name: 'linked.txt', reason: 'not-file' }, { name: 'folder', reason: 'not-file' }, { name: '.git', reason: 'reserved' },
  ] });
  assert.equal(await readFile(files[0], 'utf8'), 'Notes');
  assert.deepEqual(await readFile(files[1]), bytes);
  assert.deepEqual(await readFile(join(destination, 'scan.bin')), bytes);
  assert.equal(await readFile(join(destination, 'Hello world.txt'), 'utf8'), 'Notes');
  assert.equal(await readFile(join(destination, 'duplicate.txt'), 'utf8'), 'Keep');
  await symlink(join(external, 'missing-target.bin'), join(destination, 'linked-output.bin'));
  const next = join(external, 'linked-output.bin');
  await writeFile(next, 'Must not follow the destination link');
  assert.deepEqual((await copy([next])).skipped, [{ name: 'linked-output.bin', reason: 'exists' }]);
  await assert.rejects(readFile(join(external, 'missing-target.bin')), { code: 'ENOENT' });
  assert.deepEqual((await readdir(destination)).sort(), ['Hello world.txt', 'duplicate.txt', 'linked-output.bin', 'scan.bin']);
});

test('file drops cannot write outside the workspace or to links or metadata', async t => {
  const { root, browser, copy, external, destination } = await dropFixture(t);
  const file = join(external, 'source.txt');
  await writeFile(file, 'fixture');
  await mkdir(join(root, '.the-workspace'));
  await mkdir(join(root, '.Git'));
  await symlink(external, join(root, 'outside'));
  await assert.rejects(browser.copyDroppedFiles(root, '../external', [file], () => {}), /outside the workspace/);
  await assert.rejects(browser.copyDroppedFiles(root, 'outside', [file], () => {}), /regular workspace directory/);
  await assert.rejects(browser.copyDroppedFiles(root, '.the-workspace', [file], () => {}), /metadata/);
  await assert.rejects(browser.copyDroppedFiles(root, '.Git', [file], () => {}), /metadata/);
  for (const sources of [['relative.txt'], [''], 'not an array', Array(65).fill(file)]) await assert.rejects(copy(sources), /Invalid dropped files/);
  assert.deepEqual(await readdir(destination), []);
  assert.deepEqual(await readdir(external), ['source.txt']);
});

test('failed commit leaves no visible partial file and does not replace a competing copy', async t => {
  const { copy, destination, external } = await dropFixture(t);
  const source = join(external, 'scan.bin');
  const bytes = Buffer.alloc(128 * 1024, 0xab);
  await writeFile(source, bytes);
  const published = join(destination, 'scan.bin');
  const fullyStaged = () => readdirSync(destination).some(name => name.startsWith('.workspace-drop-') && statSync(join(destination, name)).size === bytes.length);
  await assert.rejects(copy([source], () => {
    if (fullyStaged()) throw new Error('Workspace changed mid-copy.');
  }), /Workspace changed mid-copy/);
  assert.deepEqual(await readdir(destination), []);
  let competingWrite = false;
  const result = await copy([source], () => {
    if (!competingWrite && fullyStaged()) {
      competingWrite = true;
      writeFileSync(published, 'Already here');
    }
  });
  assert.ok(competingWrite);
  assert.deepEqual(result, { copied: [], skipped: [{ name: 'scan.bin', reason: 'exists' }] });
  assert.equal(await readFile(published, 'utf8'), 'Already here');
  assert.deepEqual(await readdir(destination), ['scan.bin']);
});
