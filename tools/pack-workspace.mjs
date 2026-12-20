import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { copyRegularFile, copyWorkspaceFiles } from './workspace-files.mjs';

const source = resolve(import.meta.dirname, '..');
const destination = resolve(process.argv[2] ?? join(source, 'out/workspace-installer'));
const staging = await mkdtemp(join(tmpdir(), 'workspace-installer-'));
try {
  await copyWorkspaceFiles(source, staging, { keepTemplatePaths: true });
  for (const file of ['tools/init-workspace.mjs', 'tools/workspace-files.mjs', 'tools/install-pi.mjs', 'tools/pi-recommendations.mjs', 'tools/pi-extensions/quote-selection.ts']) {
    await copyRegularFile(join(source, file), join(staging, file));
  }
  for (const bin of ['tools/init-workspace.mjs', 'tools/install-pi.mjs']) await chmod(join(staging, bin), 0o755);
  for (const file of ['package.json', 'README.md']) {
    await copyRegularFile(join(source, 'tools/workspace-package', file), join(staging, file));
  }
  await mkdir(destination, { recursive: true });
  const pack = spawnSync('npm', ['pack', '--ignore-scripts', '--pack-destination', destination], { cwd: staging, stdio: 'inherit' });
  if (pack.error) throw pack.error;
  if (pack.status !== 0) throw new Error(`Could not pack the installer (${pack.signal ?? pack.status}).`);
  console.log(`Installer archive written to ${destination}`);
} finally {
  await rm(staging, { recursive: true, force: true });
}
