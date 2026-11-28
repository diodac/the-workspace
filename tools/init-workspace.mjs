#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { chmod, lstat, mkdir, mkdtemp, readdir, realpath, rename, rm } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { cli, copyWorkspaceFiles } from './workspace-files.mjs';

const source = await realpath(resolve(import.meta.dirname, '..'));
const usage = 'Usage: create-the-workspace <directory> (from the app checkout: npm run workspace:init -- <directory>)';

async function checkDestination(destination) {
  const info = await lstat(destination).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (info && (!info.isDirectory() || (await readdir(destination)).length)) {
    throw new Error('Choose a new or empty directory (not a symbolic link).');
  }
  return info;
}

async function initialize(target) {
  const requested = resolve(target);
  const parent = await realpath(dirname(requested)).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    throw new Error('The destination’s parent directory must already exist.');
  });
  const destination = join(parent, basename(requested));
  const fromSource = relative(source, destination);
  if (!isAbsolute(fromSource) && fromSource !== '..' && !fromSource.startsWith(`..${sep}`)) {
    throw new Error('Choose a directory outside the application checkout or installer package.');
  }
  const original = await checkDestination(destination);
  const staging = await mkdtemp(join(parent, '.workspace-init-'));
  try {
    await copyWorkspaceFiles(source, staging);
    await Promise.all(['tasks', 'repos'].map(dir => mkdir(join(staging, dir))));
    const install = spawnSync('bash', [join(staging, 'tools/run-with-node.sh'), 'npm', 'ci',
      '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund'], { cwd: join(staging, cli), stdio: 'inherit' });
    if (install.error) throw install.error;
    if (install.status !== 0) throw new Error(`Could not install task CLI dependencies (${install.signal ?? install.status}).`);

    // Publish only after installation. A non-empty destination is never replaced by rename.
    if (original) await chmod(staging, original.mode & 0o777);
    const current = await checkDestination(destination);
    if (Boolean(current) !== Boolean(original) || (current && (current.ino !== original.ino || current.dev !== original.dev))) {
      throw new Error('The destination changed during setup; choose it again.');
    }
    await rename(staging, destination);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  console.log(`Workspace created at ${destination}\nOpen it in The Workspace with File → Open Workspace….`);
}

const args = process.argv.slice(2);
if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
  console.log(usage);
} else {
  try {
    if (args.length !== 1 || !args[0].trim()) throw new Error(usage);
    await initialize(args[0]);
  } catch (error) {
    console.error(`Workspace setup: ${error.message}`);
    process.exitCode = 1;
  }
}
