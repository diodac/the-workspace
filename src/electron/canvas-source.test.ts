import assert from 'node:assert/strict';
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { parseCanvasLink } from '../shared/canvas-preview';
import { compileCanvas, readCanvasSource } from './canvas-source';

const path = '/Users/demo/.cursor/projects/synthetic/canvases/Fixture report.canvas.tsx';
const encoded = path.replaceAll(' ', '%20');

test('terminal Canvas links accept exact local path forms, not ordinary links', () => {
  for (const href of [path, encoded, `file://${encoded}`, `file://localhost${encoded}`, `vscode://file${encoded}`, `cursor://file${encoded}`]) {
    assert.deepEqual(parseCanvasLink(href), { path, project: 'synthetic', name: 'Fixture report.canvas.tsx' }, href);
  }
  for (const href of [`https://example.test${encoded}`, `file://server${encoded}`, `file://${encoded}?source=editor`,
    'workspace://pi/response/session/entry', 'workspace://task/task', 'file:///tmp/normal.tsx',
    '/Users/demo/.cursor/projects/synthetic/canvases/task.canvas.json', '/Users/demo/.cursor/projects/synthetic/canvases/../outside.canvas.tsx',
    encoded.replace('/canvases/', '/canvases/%2f'), encoded.replace('/canvases/', '/canvases/%2e%2e/canvases/'), `${encoded}%0a`]) {
    assert.equal(parseCanvasLink(href), undefined, href);
  }
});

test('only bounded direct files in the local managed Canvas directory are read', async t => {
  const scratch = await mkdtemp(join(tmpdir(), 'canvas-read-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const canvases = join(scratch, '.cursor/projects/synthetic/canvases');
  const source = join(canvases, 'Fixture report.canvas.tsx');
  const ordinary = join(scratch, 'outside.tsx');
  const linked = join(canvases, 'link.canvas.tsx');
  await mkdir(canvases, { recursive: true });
  await writeFile(source, 'export default function Sample() { return <div /> }');
  await writeFile(ordinary, 'fixture outside managed directory');
  await symlink(ordinary, linked);
  assert.match(await readCanvasSource(scratch, pathToFileURL(source).href), /^export default/);
  await assert.rejects(readCanvasSource(scratch, ordinary), /outside the local/);
  await assert.rejects(readCanvasSource(scratch, linked), /non-linked/);
  const hardlinked = join(canvases, 'hardlink.canvas.tsx');
  await link(ordinary, hardlinked);
  await assert.rejects(readCanvasSource(scratch, hardlinked), /non-linked/);
  await symlink(canvases, join(scratch, '.cursor/projects/link'));
  await assert.rejects(readCanvasSource(scratch, join(scratch, '.cursor/projects/link/canvases/Fixture report.canvas.tsx')), /Could not read/);
  await writeFile(source, Buffer.alloc(1024 * 1024 + 1));
  await assert.rejects(readCanvasSource(scratch, source), /at most 1 MiB/);
});

test('TSX compilation binds the selected Cursor kit without executing artifact code or loading dependencies', async () => {
  const output = await compileCanvas(`import { H1 as Heading } from 'cursor/canvas';
    throw new Error('Artifact execution is not compilation');
    export default function Report() { return <Heading>Fixture</Heading>; }`);
  assert.equal(output.kit, 'cursor/canvas');
  assert.match(output.module, /const Heading = globalThis\["H1"\]/);
  assert.match(output.module, /React\.createElement/);
  await assert.rejects(compileCanvas(`import { readFile } from 'node:fs'; export default () => readFile;`), /single TSX module/);
  await assert.rejects(compileCanvas(`export { default } from './file';`), /single TSX module/);
});
