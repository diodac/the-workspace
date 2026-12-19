import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { cli, copyWorkspaceFiles, digest, receipt } from './workspace-files.mjs';

const source = join(import.meta.dirname, '..');
const canvas = '.agents/skills/workspace-canvas';
const orchestration = '.agents/skills/multi-agent-orchestration';
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'workspace-update-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await copyWorkspaceFiles(source, root);
  for (const dir of ['tasks', 'repos']) await mkdir(join(root, dir));
  return root;
}
function run(root, status, ...args) {
  const result = spawnSync(process.execPath, [join(import.meta.dirname, 'update-workspace.mjs'), root, ...args], { encoding: 'utf8' });
  assert.equal(result.status, status, result.stderr);
  return result;
}

test('packaging excludes local configuration and unlisted CLI modules', async t => {
  const root = await fixture(t);
  const staging = join(root, 'staging');
  await writeFile(join(root, cli, 'task.config.json'), JSON.stringify({ launch: { compounds: ['local'] } }));
  await writeFile(join(root, cli, 'lib/local.js'), 'local');
  // Use the installer layout for the template-only inputs.
  await cp(join(source, 'tools/workspace-template'), join(root, 'tools/workspace-template'), { recursive: true });
  await copyWorkspaceFiles(root, staging, { keepTemplatePaths: true });
  assert.deepEqual(JSON.parse(await readFile(join(staging, cli, 'task.config.json'), 'utf8')), { artifacts: { link: [], copy: [] } });
  assert.equal(existsSync(join(staging, cli, 'lib/local.js')), false);
});

test('preview, upgrade from a known previous version and repeat without writes', async t => {
  const root = await fixture(t);
  const file = `${canvas}/canvas.sh`;
  const target = join(root, file);
  const record = join(root, receipt);
  const state = JSON.parse(await readFile(record, 'utf8'));
  await writeFile(target, 'previous version');
  state.files[file] = await digest(target);
  await writeFile(record, JSON.stringify(state));
  const before = await digest(record);
  assert.match(run(root, 0, '--dry-run').stdout, /Update .*canvas.sh/);
  assert.equal(await digest(record), before);
  assert.equal(await digest(target), state.files[file]);
  run(root, 0);
  assert.equal(await digest(target), await digest(join(source, file)));
  assert.equal(run(root, 0).stdout, 'Update: 0 managed file(s).\n');
});

test('legacy workspace adopts matching files, adds missing skills and protects local files and links', async t => {
  const root = await fixture(t);
  await rm(join(root, receipt));
  for (const dir of [canvas, orchestration]) await rm(join(root, dir), { recursive: true });
  await symlink(join(root, 'tasks'), join(root, canvas));
  const local = ['AGENTS.md', '.the-workspace/settings.json', `${cli}/task.config.json`, '.agents/skills/the-workspace-app/SKILL.md', '.agents/skills/private/SKILL.md'];
  await mkdir(join(root, '.agents/skills/private'));
  for (const file of local) await writeFile(join(root, file), 'local');
  assert.match(run(root, 2).stderr, /Skipped workspace-canvas/);
  for (const file of local) assert.equal(await readFile(join(root, file), 'utf8'), 'local');
  assert.equal(existsSync(join(root, 'tasks/canvas.sh')), false);
  assert.ok(existsSync(join(root, orchestration, 'templates/assignment.md')));
  const { files } = JSON.parse(await readFile(join(root, receipt), 'utf8'));
  assert.ok(files[`${cli}/task.mjs`]);
  assert.equal(files[local[3]], undefined);
});

test('local edits and deletions block the entire group, invalid receipts stop before writing', async t => {
  const root = await fixture(t);
  const file = join(root, canvas, 'canvas.sh');
  await rm(file);
  await writeFile(join(root, canvas, 'SKILL.md'), 'custom');
  assert.match(run(root, 2).stderr, /SKILL.md.*canvas.sh/);
  assert.equal(existsSync(file), false);
  await writeFile(join(root, receipt), '{}');
  assert.match(run(root, 1).stderr, /Invalid update record/);
  assert.equal(existsSync(file), false);
});
