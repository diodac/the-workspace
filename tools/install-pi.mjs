#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { constants } from 'node:fs';
import { access, copyFile, lstat, mkdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const packages = [
  'npm:pi-web-access@0.48.0',
  'npm:@juicesharp/rpiv-ask-user-question@2.16.0',
  'npm:@juicesharp/rpiv-todo@2.16.0',
  'npm:pi-image-paste@1.0.0',
  'git:github.com/diodac/pi-mcp-adapter@workspace/mcp-apps',
];

async function findPi() {
  const override = process.env.WORKSPACE_PI_BIN;
  const folders = [...(process.env.PATH ?? '').split(delimiter).filter(Boolean), join(homedir(), '.local/bin'), join(homedir(), '.pi/agent/bin')];
  for (const file of override ? [override] : folders.map(dir => join(dir, 'pi'))) {
    try {
      if (!(await stat(file)).isFile()) continue;
      await access(file, constants.X_OK);
      return resolve(file);
    } catch { /* Try the next executable. */ }
  }
  throw new Error('Install Pi first or set WORKSPACE_PI_BIN to its executable.');
}

function agentDirectory() {
  const override = process.env.PI_CODING_AGENT_DIR;
  return override ? resolve(override === '~' ? homedir() : override.replace(/^~\//, `${homedir()}/`)) : join(homedir(), '.pi', 'agent');
}

function packageName(source) {
  if (source.startsWith('npm:')) return /^npm:((?:@[^/]+\/)?[^@]+)(?:@.+)?$/.exec(source)?.[1];
  // Strip the Git ref before taking the basename: a branch name may contain slashes.
  const isGit = /^(?:git:|https?:\/\/|ssh:\/\/|git@)/.test(source);
  const path = isGit ? source.replace(/^git:/, '')
    .replace(/^(?:\w+:\/\/[^/]+\/|[^/@]+@[^/:]+:)/, '').split(/[@#]/, 1)[0] : source;
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1)?.replace(/\.git$/, '');
}

async function configuredPackages(agentDir) {
  const content = await readFile(join(agentDir, 'settings.json'), 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return '{}';
  });
  const settings = JSON.parse(content);
  if (!settings || typeof settings !== 'object' || Array.isArray(settings) || (settings.packages !== undefined && !Array.isArray(settings.packages))) {
    throw new Error('Pi settings.json must contain an object with an optional packages array.');
  }
  return new Set((settings.packages ?? []).map(entry => typeof entry === 'string' ? entry : entry?.source)
    .filter(source => typeof source === 'string').map(packageName));
}

async function installQuote(agentDir) {
  const directory = join(agentDir, 'extensions');
  const destination = join(directory, 'quote-selection.ts');
  const source = join(import.meta.dirname, 'pi-extensions/quote-selection.ts');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  try {
    await copyFile(source, destination, constants.COPYFILE_EXCL);
    console.log(`Installed quote-selection at ${destination}.`);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const existing = await lstat(destination);
    const matches = existing.isFile() && (await readFile(destination)).equals(await readFile(source));
    console.log(matches ? 'quote-selection is already installed.' : `Kept the existing file at ${destination}.`);
  }
}

async function install({ 'quote-only': quoteOnly, 'with-mcp-adapter': withMcpAdapter }) {
  // The old --with-mcp-adapter flag remains valid; the fork is now included by default.
  if (quoteOnly && withMcpAdapter) throw new Error('Choose either --quote-only or --with-mcp-adapter.');
  const pi = await findPi();
  const agentDir = agentDirectory();
  const env = { ...process.env, PI_CODING_AGENT_DIR: agentDir };
  const reported = execFileSync(pi, ['--version'], { env, encoding: 'utf8', timeout: 5000 }).trim();
  const version = /^(?:pi\s+)?v?(\d+)\.(\d+)\.(\d+)(?:[-+]\S+)?$/.exec(reported);
  const [major, minor, patch] = version?.slice(1).map(Number) ?? [0, 0, 0];
  if (major < 1 || (major === 1 && (minor < 6 || (minor === 6 && patch < 1)))) {
    throw new Error('Pi 1.6.1 or newer is required.');
  }

  const selected = quoteOnly ? [] : packages;
  const configured = selected.length ? await configuredPackages(agentDir) : new Set();
  await installQuote(agentDir);
  for (const source of selected) {
    const name = packageName(source);
    if (configured.has(name)) {
      console.log(`Kept the configured ${name} package.`);
      continue;
    }
    execFileSync(pi, ['install', source, '--no-approve'], { env, stdio: 'inherit' });
  }
  console.log('Run /reload in Pi or start a new Pi session to load the extensions.');
}

try {
  const { values } = parseArgs({ options: {
    help: { type: 'boolean', short: 'h' }, 'quote-only': { type: 'boolean' }, 'with-mcp-adapter': { type: 'boolean' },
  } });
  if (values.help) {
    console.log('Usage: install-workspace-pi [--quote-only]\nInstall the global Pi extensions, including the Workspace MCP adapter fork.');
  } else await install(values);
} catch (error) {
  console.error(`Pi extension setup: ${error.message}`);
  process.exitCode = 1;
}
