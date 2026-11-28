import { packager } from '@electron/packager';
import { execFileSync } from 'node:child_process';
import { copyFile, cp, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

if (process.platform !== 'darwin') {
  console.error('Build the macOS app on a Mac.');
  process.exit(1);
}

const source = resolve(import.meta.dirname, '..');
const require = createRequire(import.meta.url);
const { version: electronVersion } = require('electron/package.json');
const scratch = await mkdtemp(join(tmpdir(), 'package-workspace-'));
try {
  execFileSync('npm', ['run', 'build'], { cwd: source, stdio: 'inherit' });
  // Stage only generated application files and locked runtime dependencies, never the checkout.
  for (const file of ['package.json', 'package-lock.json']) {
    await copyFile(join(source, file), join(scratch, file));
  }
  execFileSync('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: scratch, stdio: 'inherit' });
  await mkdir(join(scratch, 'out'));
  for (const dir of ['main', 'preload', 'renderer', 'git-viewer']) {
    await cp(join(source, 'out', dir), join(scratch, 'out', dir), { recursive: true });
  }
  const { name, version, main } = JSON.parse(await readFile(join(scratch, 'package.json'), 'utf8'));
  // Keep Electron's internal name so the packaged app still uses the existing userData directory.
  const [output] = await packager({
    dir: scratch,
    name: 'The Workspace',
    appBundleId: 'io.github.diodac.the-workspace',
    appVersion: version,
    electronVersion,
    platform: 'darwin',
    arch: process.arch,
    out: join(source, 'out', 'macos'),
    overwrite: true,
    prune: false,
    asar: true,
    osxSign: {
      identity: '-', identityValidation: false, continueOnError: false,
      // A local ad-hoc build has no Team ID for hardened runtime's library validation.
      optionsForFile: () => ({ hardenedRuntime: false, timestamp: 'none' }),
    },
    ignore: [/^\/package-lock\.json$/, /^\/node_modules\/\.package-lock\.json$/],
    sanitizePackageJson: [() => ({ name, version, main })],
  });
  const bundle = join(output, 'The Workspace.app');
  execFileSync('codesign', ['--verify', '--deep', '--strict', bundle], { stdio: 'inherit' });
  console.log(`Open ${bundle}`);
} finally {
  await rm(scratch, { recursive: true, force: true });
}
