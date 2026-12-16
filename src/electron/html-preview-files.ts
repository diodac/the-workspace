import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { isPreviewPath } from '../shared/html-preview';

const assetTypes = new Map<string, { type: string; resource: 'stylesheet' | 'image' | 'font' }>([
  ['.css', { type: 'text/css; charset=utf-8', resource: 'stylesheet' }],
  ...Object.entries({ png: 'png', jpg: 'jpeg', jpeg: 'jpeg', gif: 'gif', webp: 'webp', avif: 'avif', svg: 'svg+xml', ico: 'x-icon' })
    .map(([ext, type]) => [`.${ext}`, { type: `image/${type}`, resource: 'image' }] as const),
  ['.woff', { type: 'font/woff', resource: 'font' }], ['.woff2', { type: 'font/woff2', resource: 'font' }],
]);

export function previewAsset(path: string) {
  return assetTypes.get(extname(path).toLowerCase());
}

export function previewRequestPath(pathname: string): string | undefined {
  if (!pathname.startsWith('/')) return;
  try {
    const parts = pathname.slice(1).split('/').map(decodeURIComponent);
    if (parts.some(part => part.includes('/'))) return;
    const path = parts.join('/');
    if (isPreviewPath(path)) return path;
  } catch { /* Invalid percent encoding. */ }
}

export async function readPreviewFile(directory: string, path: string, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  if (!isPreviewPath(path)) throw new Error('Invalid local preview path.');
  const target = join(directory, ...path.split('/'));
  const failLink = () => new Error('Symbolic links are not available in the local Browser preview.');
  if (await realpath(target) !== target) throw failLink();
  const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > limit) throw new Error('Local preview requires a regular file within the size limit.');
    const verify = async () => {
      if (await realpath(target) !== target) throw failLink();
      const same = await lstat(target);
      if (!same.isFile() || same.dev !== stat.dev || same.ino !== stat.ino) throw new Error('The local preview file changed.');
    };
    await verify();
    const content = new Uint8Array(stat.size + 1);
    let total = 0;
    while (total < content.length) {
      const { bytesRead } = await handle.read(content, total, content.length - total, total);
      if (!bytesRead) break;
      total += bytesRead;
    }
    if (total !== stat.size) throw new Error('The local preview file changed.');
    await verify();
    return content.subarray(0, total);
  } finally { await handle.close(); }
}
