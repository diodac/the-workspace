import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { isHtmlPreviewPath } from '../shared/html-preview';
import { previewAsset, previewRequestPath, readPreviewFile } from './html-preview-files';

test('local HTML preview names and asset URLs cannot reference arbitrary paths', () => {
  assert.equal(isHtmlPreviewPath('tasks/report/Wykresy #1.HTM'), true);
  assert.equal(previewRequestPath('/assets/Wykresy%20%231%25.svg'), 'assets/Wykresy #1%.svg');
  for (const path of ['file:///tmp/report.html', 'foo/../report.html', '/report.html', '.git/report.html',
    '.the-workspace/report.html', 'foo\\report.html', 'foo/CON.html', 'foo/report.html:stream', 'script.js']) {
    assert.equal(isHtmlPreviewPath(path), false, path);
  }
  for (const path of ['/../outside.png', '/%2E%2E/outside.png', '/assets%2Fimage.png', '/%5Cimage.png',
    '/.private/a.png', '/bad%00.png', '//network/asset.png', '/%ZZ.png']) assert.equal(previewRequestPath(path), undefined, path);
  assert.equal(previewAsset('assets/x.CSS')?.resource, 'stylesheet');
  assert.equal(previewAsset('assets/x.woff2')?.resource, 'font');
  for (const path of ['x.html', 'x.js', 'x.txt', 'x.json']) assert.equal(previewAsset(path), undefined);
});

test('local HTML and assets are read only as bounded, regular, unlinked files', async t => {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), 'html-preview-')));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const folder = join(scratch, 'report');
  await mkdir(join(folder, 'assets'), { recursive: true });
  await writeFile(join(folder, 'report.html'), '<h1>Preview</h1>');
  await writeFile(join(scratch, 'outside.css'), 'body {}');
  await symlink(scratch, join(folder, 'linked'));
  await symlink(join(scratch, 'outside.css'), join(folder, 'assets', 'linked.css'));
  assert.equal(new TextDecoder().decode(await readPreviewFile(folder, 'report.html', 100)), '<h1>Preview</h1>');
  await assert.rejects(readPreviewFile(folder, 'report.html', 5), /size limit/);
  await assert.rejects(readPreviewFile(folder, 'assets', 100), /regular file/);
  await assert.rejects(readPreviewFile(folder, '../outside.css', 100), /Invalid local preview path/);
  await assert.rejects(readPreviewFile(folder, 'linked/outside.css', 100), /Symbolic links/);
  await assert.rejects(readPreviewFile(folder, 'assets/linked.css', 100), /Symbolic links/);
});
