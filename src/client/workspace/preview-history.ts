import type { ZoneLayoutState } from '../layout/use-zone-layout';
import type { ZoneTree } from '../layout/zone-tree';

export type ImagePreview = { kind: 'image-preview'; id: string; openedAt: number; width: number; height: number; blob: Blob };
export type ResponsePreview = { kind: 'pi-response'; href: string; markdown: string; subagentId?: string };
export type FilePreview = { kind: 'files'; path: string };
export type PreviewEntry = ImagePreview | ResponsePreview | FilePreview;
export type PreviewHistory = { recent: PreviewEntry[]; image?: ImagePreview; response?: ResponsePreview };

export const isPreviewModule = (value: unknown): value is ImagePreview['kind'] | ResponsePreview['kind'] => value === 'image-preview' || value === 'pi-response';
export const previewKey = (entry: PreviewEntry) => entry.kind === 'image-preview' ? entry.id : entry.kind === 'pi-response' ? entry.href : `file:${entry.path}`;

export type FilePreviews = Record<string, string>;
export type PreviewLayout<Module> = ZoneLayoutState<Module | PreviewEntry['kind']> & { filePreviews: FilePreviews };

export function readFilePreviews<Module>(tree: ZoneTree<Module>, stored: unknown): FilePreviews {
  if (!stored || typeof stored !== 'object') return {};
  const paths = stored as Record<string, unknown>;
  const files: FilePreviews = {};
  function visit(node: ZoneTree<Module>) {
    if (node.kind === 'split') { visit(node.first); visit(node.second); return; }
    for (const { id, value } of node.modules) {
      const path = value === 'files' && Object.hasOwn(paths, id) ? paths[id] : undefined;
      if (typeof path === 'string' && path.length <= 4096 && !path.includes('\0')
        && path.split('/').every((part) => part && part !== '.' && part !== '..' && part !== '.git')) files[id] = path;
    }
  }
  visit(tree);
  return files;
}

export function rememberPreview(history: PreviewHistory, entry: PreviewEntry): PreviewHistory {
  const image = entry.kind === 'image-preview' ? entry : history.image;
  const response = entry.kind === 'pi-response' ? entry : history.response;
  // Keep the current image and response even if unrelated opens push them out of the menu.
  let bytes = (image?.blob.size ?? 0) + (response?.markdown.length ?? 0) * 2;
  const recent: PreviewEntry[] = [];
  for (const item of [entry, ...history.recent.filter((item) => previewKey(item) !== previewKey(entry))]) {
    if (recent.length === 12) break;
    const extra = item.kind === 'image-preview' && item !== image ? item.blob.size
      : item.kind === 'pi-response' && item !== response ? item.markdown.length * 2 : 0;
    if (extra > 0 && bytes + extra > 64 * 1024 * 1024) continue;
    bytes += extra;
    recent.push(item);
  }
  return { recent, image, response };
}

let database: Promise<IDBDatabase> | undefined;
function openDatabase() {
  return database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('workspace-previews', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('screens');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function loadPreviewHistory(key: string): Promise<PreviewHistory> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = db.transaction('screens').objectStore('screens').get(key);
    request.onsuccess = () => resolve(request.result ?? { recent: [] });
    request.onerror = () => reject(request.error);
  });
}

export async function savePreview(key: string, entry: PreviewEntry): Promise<PreviewHistory> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('screens', 'readwrite', { durability: 'strict' });
    const store = transaction.objectStore('screens');
    const request = store.get(key);
    let updated: PreviewHistory;
    request.onsuccess = () => {
      updated = rememberPreview(request.result ?? { recent: [] }, entry);
      store.put(updated, key);
    };
    transaction.oncomplete = () => resolve(updated);
    transaction.onabort = () => reject(transaction.error);
  });
}

export async function forgetPreviewHistory(key: string) {
  const db = await openDatabase();
  db.transaction('screens', 'readwrite').objectStore('screens').delete(key);
}
