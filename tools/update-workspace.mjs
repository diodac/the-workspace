import { hash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { cli, digest, managedGroups, receipt, serializeReceipt } from './workspace-files.mjs';

const source = await realpath(resolve(import.meta.dirname, '..'));
const usage = 'Usage: npm run workspace:update -- <workspace-directory> [--dry-run]';

// Inspect every component before reading: a skill directory can itself be a link.
async function inspect(root, file) {
  let path = root;
  for (const part of file.split('/')) {
    path = join(path, part);
    const info = await lstat(path).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (!info) return null;
    if (path === join(root, file)) return info.isFile() ? digest(path) : 'unsafe';
    if (!info.isDirectory()) return 'unsafe';
  }
}

async function replace(root, file, previous, content, mode) {
  const target = join(root, file);
  const temporary = `${target}.${randomUUID()}.tmp`;
  await mkdir(dirname(target), { recursive: true });
  try {
    await writeFile(temporary, content, { flag: 'wx', mode });
    if (await inspect(root, file) !== previous) throw new Error(`Changed during update: ${file}`);
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function update(directory, dryRun) {
  const root = resolve(directory);
  if (!(await lstat(root)).isDirectory() || await realpath(root) === source) throw new Error('Choose a workspace directory, not a link or the app checkout.');
  for (const folder of ['tasks', 'repos', '.agents', '.agents/skills']) {
    if (!(await lstat(join(root, folder))).isDirectory()) throw new Error(`Expected workspace directory: ${folder}`);
  }
  const baseline = await inspect(root, receipt);
  if (baseline === 'unsafe') throw new Error(`Unsafe path: ${receipt}`);
  const state = baseline ? JSON.parse(await readFile(join(root, receipt), 'utf8')) : { version: 1, files: {} };
  if (state?.version !== 1 || !state.files || typeof state.files !== 'object' || Array.isArray(state.files) ||
      Object.values(state.files).some(hash => typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash))) {
    throw new Error(`Invalid update record: ${receipt}`);
  }
  const actions = [];
  const files = { ...state.files };
  for (const [group, paths] of Object.entries(managedGroups())) {
    const changes = [];
    const hashes = {};
    const conflicts = [];
    for (const file of paths) {
      const next = await inspect(source, file);
      if (!next || next === 'unsafe') throw new Error(`Missing or unsafe source: ${file}`);
      hashes[file] = next;
      const current = await inspect(root, file);
      if (current === next) continue;
      if (current !== (state.files[file] ?? null)) conflicts.push(file);
      else changes.push({ file, current, next });
    }
    if (conflicts.length) {
      console.error(`Skipped ${group}: local changes, deletions or unsafe paths: ${conflicts.join(', ')}`);
      process.exitCode = 2;
      continue;
    }
    Object.assign(files, hashes);
    actions.push(...changes);
  }
  for (const { file, current, next } of actions) {
    console.log(`${current ? 'Update' : 'Add'} ${file}`);
    if (dryRun) continue;
    const path = join(source, file);
    const content = await readFile(path);
    if (hash('sha256', content) !== next) throw new Error(`Source changed: ${file}`);
    await replace(root, file, current, content, (await lstat(path)).mode & 0o777);
  }
  const record = serializeReceipt(files);
  if (!baseline || record !== serializeReceipt(state.files)) {
    console.log(`Record ${receipt}`);
    if (!dryRun) await replace(root, receipt, baseline, record, 0o600);
  }
  if (actions.some(({ file }) => file === `${cli}/package-lock.json` || file === `${cli}/package.json`)) {
    console.log(`After updating, run from the workspace: bash tools/run-with-node.sh npm --prefix ${cli} ci --ignore-scripts --omit=dev`);
  }
  console.log(`${dryRun ? 'Preview' : 'Update'}: ${actions.length} managed file(s).`);
}

const args = process.argv.slice(2);
const paths = args.filter(arg => arg !== '--dry-run');
try {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) console.log(usage);
  else if (paths.length !== 1 || !paths[0].trim() || paths[0].startsWith('-')) throw new Error(usage);
  else await update(paths[0], args.includes('--dry-run'));
} catch (error) {
  console.error(`Workspace update: ${error.message}`);
  process.exitCode = 1;
}
