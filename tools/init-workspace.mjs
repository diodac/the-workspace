#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { chmod, copyFile, lstat, mkdir, mkdtemp, readdir, realpath, rename, rm } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const checkout = await realpath(resolve(import.meta.dirname, '..'));
const skill = '.agents/skills/the-workspace';
const cli = `${skill}/scripts`;
const files = [
  ['.nvmrc', '.nvmrc'],
  ['tools/run-with-node.sh', 'tools/run-with-node.sh'],
  ['tools/workspace-template/AGENTS.md', 'AGENTS.md'],
  ['tools/workspace-template/README.md', 'README.md'],
  ['tools/workspace-template/gitignore', '.gitignore'],
  ['tools/workspace-template/the-workspace.code-workspace', 'the-workspace.code-workspace'],
  ['.agents/skills/the-workspace-app/SKILL.md', '.agents/skills/the-workspace-app/SKILL.md'],
  ...['SKILL.md', 'references/agents-patterns.md', 'references/close-task.md', 'references/commands.md',
    'references/setup.md', 'references/task-briefing.md', 'scripts/task.mjs', 'scripts/package.json',
    'scripts/package-lock.json', 'scripts/task.config.json'].map(file => [`${skill}/${file}`, `${skill}/${file}`]),
];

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

async function copy(source, destination) {
  const from = join(checkout, source);
  if (!(await lstat(from)).isFile()) throw new Error(`Expected a regular template file: ${source}`);
  await mkdir(dirname(destination), { recursive: true });
  await copyFile(from, destination);
}

async function initialize(target) {
  const requested = resolve(target);
  const parent = await realpath(dirname(requested)).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    throw new Error('The destination’s parent directory must already exist.');
  });
  const destination = join(parent, basename(requested));
  const fromCheckout = relative(checkout, destination);
  if (!isAbsolute(fromCheckout) && fromCheckout !== '..' && !fromCheckout.startsWith(`..${sep}`)) {
    throw new Error('Choose a directory outside the application checkout.');
  }
  const original = await checkDestination(destination);
  const staging = await mkdtemp(join(parent, '.workspace-init-'));
  try {
    for (const [source, name] of files) await copy(source, join(staging, name));
    for (const entry of await readdir(join(checkout, cli, 'lib'), { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.js')) continue;
      const file = join(cli, 'lib', entry.name);
      await copy(file, join(staging, file));
    }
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
  console.log('Usage: npm run workspace:init -- <directory>');
} else {
  try {
    if (args.length !== 1 || !args[0].trim()) throw new Error('Usage: npm run workspace:init -- <directory>');
    await initialize(args[0]);
  } catch (error) {
    console.error(`Workspace setup: ${error.message}`);
    process.exitCode = 1;
  }
}
