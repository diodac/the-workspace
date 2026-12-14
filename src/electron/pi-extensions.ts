import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import questionAsset from '../backend/terminal/pi-question-status.ts?asset';
import restartAsset from '../backend/terminal/pi-app-restart.ts?asset';
import previewAsset from '../backend/terminal/pi-response-preview.ts?asset';
import draftFilesAsset from '../backend/terminal/pi-draft-files.ts?asset';
import delegationAsset from '../backend/terminal/pi-delegation.ts?asset';
import delegationPresetsAsset from '../backend/terminal/agent-delegation-presets.ts?asset';
import browserAsset from '../backend/terminal/pi-browser.ts?asset';
import notifyAsset from '../backend/terminal/pi-notify.ts?asset';
import hostRequestAsset from '../backend/terminal/pi-host-request.ts?asset';
import canvasToolAsset from '../backend/terminal/pi-canvas-tool.ts?asset';
import inboxStateAsset from '../backend/terminal/pi-inbox-state.ts?asset';
import launchAsset from '../backend/terminal/pi-launch.ts?asset';
import workspaceLinksAsset from '../shared/workspace-links.ts?asset';
import { piProfileFile, type PiExtensionSpec, type PiLaunchProfile } from '../backend/terminal/pi-launch';

// One registry for installation and both launch roles. Use leadOnly for a lead-only extension.
const registry: (PiExtensionSpec & { asset: string })[] = [
  { file: 'workspace-question-status.ts', asset: questionAsset },
  { file: 'workspace-response-preview.ts', asset: previewAsset, feature: 'preview' },
  // Both sides need the report protocol. The extension only exposes its tool to leads.
  { file: 'workspace-delegation.ts', asset: delegationAsset, feature: 'delegation' },
  { file: 'workspace-browser.ts', asset: browserAsset, feature: 'browser' },
  { file: 'workspace-notify.ts', asset: notifyAsset, feature: 'notify' },
];

export async function installPiExtensions(profile: string): Promise<PiLaunchProfile> {
  const directory = join(profile, 'pi-extensions');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  // Pi keeps its original -e paths for /reload even while new app builds replace bundled assets.
  await Promise.all([
    installAsset(restartAsset, join(directory, 'pi-app-restart.ts')),
    installAsset(hostRequestAsset, join(directory, 'pi-host-request.ts')),
    installAsset(draftFilesAsset, join(directory, 'pi-draft-files.ts')),
    installAsset(canvasToolAsset, join(directory, 'pi-canvas-tool.ts')),
    installAsset(inboxStateAsset, join(directory, 'pi-inbox-state.ts')),
    installAsset(launchAsset, join(directory, 'pi-launch.ts')),
    installAsset(workspaceLinksAsset, join(directory, 'pi-workspace-links.ts')),
    installAsset(delegationPresetsAsset, join(directory, 'agent-delegation-presets.ts')),
  ]);
  await Promise.all(registry.map(({ file, asset }) => installAsset(asset, join(directory, file))));
  const extensions = registry.map(({ asset: _asset, ...spec }) => spec);
  await installContents(Buffer.from(JSON.stringify(extensions)), join(directory, piProfileFile));
  return { directory, extensions };
}

async function installAsset(asset: string, path: string): Promise<void> {
  await installContents(await readFile(asset), path);
}

async function installContents(source: Buffer, path: string): Promise<void> {
  const existing = await readFile(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (existing?.equals(source)) return;
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, source, { flag: 'wx', mode: 0o600 });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}
