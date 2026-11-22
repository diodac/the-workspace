import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import questionAsset from '../backend/terminal/pi-question-status.ts?asset';
import previewAsset from '../backend/terminal/pi-response-preview.ts?asset';

export async function installPiExtensions(profile: string) {
  const directory = join(profile, 'pi-extensions');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const questionExtension = join(directory, 'workspace-question-status.ts');
  const previewExtension = join(directory, 'workspace-response-preview.ts');

  // Pi keeps its original -e paths for /reload even while new app builds replace bundled assets.
  await Promise.all([install(questionAsset, questionExtension), install(previewAsset, previewExtension)]);
  return { questionExtension, previewExtension };
}

async function install(asset: string, path: string): Promise<void> {
  const source = await readFile(asset);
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
