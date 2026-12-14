// Installed with the Workspace Pi extension. Keep this independent of app-only modules.
import { randomBytes } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { basename, isAbsolute } from 'node:path';

const imageLimit = 8 * 1024 * 1024;
const totalLimit = 16 * 1024 * 1024;
const attachmentLimit = 4;
const marker = /\[Workspace image [a-f0-9]{12}: [^\]\n]+\]/g;
const versionOf = (info: BigIntStats) => `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;

type ImageBlock = { type: 'image'; mimeType: string; data: string };
type PreparedFile = { kind: 'reference'; label: string } | { kind: 'image'; name: string; image: ImageBlock; bytes: number };
export type DraftFileKind = PreparedFile['kind'];

export class DraftFileError extends Error {}

function imageType(bytes: Buffer) {
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png';
  if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg';
  if (['GIF87a', 'GIF89a'].includes(bytes.toString('latin1', 0, 6))) return 'image/gif';
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
}

export async function prepareDraftFile(path: unknown, version: unknown): Promise<PreparedFile> {
  if (typeof path !== 'string' || path.length > 4096 || /[\p{Cc}\p{Cf}]/u.test(path) || !isAbsolute(path)
    || typeof version !== 'string' || !/^\d+:\d+:\d+:-?\d+:-?\d+$/.test(version)) throw new DraftFileError('Invalid draft attachment.');
  try {
    if (await realpath(path) !== path) throw new DraftFileError('The selected file is no longer available.');
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat({ bigint: true });
      if (!info.isFile() || versionOf(info) !== version) throw new DraftFileError('The selected file changed. Choose it again.');
      const header = Buffer.alloc(12);
      const { bytesRead } = await file.read(header, 0, header.length, 0);
      const mimeType = imageType(header.subarray(0, bytesRead));
      if (!mimeType) return { kind: 'reference', label: `Local file: ${JSON.stringify(path)}` };
      if (info.size > imageLimit) throw new DraftFileError('Images must be at most 8 MiB to attach.');
      const bytes = Buffer.alloc(Number(info.size));
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      if (offset !== bytes.length || versionOf(await file.stat({ bigint: true })) !== version) throw new DraftFileError('The selected image changed. Choose it again.');
      return { kind: 'image', name: basename(path).replace(/[\[\]]/g, '_'), image: { type: 'image', mimeType, data: bytes.toString('base64') }, bytes: bytes.length };
    } finally { await file.close(); }
  } catch (error) {
    if (error instanceof DraftFileError) throw error;
    throw new DraftFileError('Could not read the selected workspace file.');
  }
}

export function createDraftImages() {
  const known = new Map<string, Extract<PreparedFile, { kind: 'image' }>>();
  return {
    stage(file: PreparedFile, draft: string) {
      if (/^[!/]/.test(draft.trimStart())) throw new DraftFileError('Finish or clear the current Pi command before attaching a file.');
      if (file.kind === 'reference') return { label: file.label, commit() {} };
      // A deleted marker does not send its image. Reclaim those snapshots when adding another image.
      for (const token of known.keys()) if (!draft.includes(token)) known.delete(token);
      if (known.size >= attachmentLimit || [...known.values()].reduce((sum, item) => sum + item.bytes, file.bytes) > totalLimit) {
        throw new DraftFileError('Use at most 4 images and 16 MiB per draft.');
      }
      const label = `[Workspace image ${randomBytes(6).toString('hex')}: ${file.name}]`;
      return { label, commit() { known.set(label, file); } };
    },
    submitted(text: string, images?: unknown[]) {
      const seen = new Set<string>();
      const added: ImageBlock[] = [];
      let unavailable = false;
      const expanded = text.replace(marker, token => {
        const file = known.get(token);
        if (!file) { unavailable = true; return token; }
        if (!seen.has(token)) { seen.add(token); added.push(file.image); }
        return `Image: ${JSON.stringify(file.name)}`;
      });
      if (unavailable) return { unavailable: true } as const;
      if (added.length) return { transform: { action: 'transform' as const, text: expanded, images: [...(images ?? []), ...added] } };
    },
    clear() { known.clear(); },
  };
}
