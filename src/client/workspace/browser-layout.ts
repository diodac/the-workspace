import { browserUrl, isManualBrowserId } from '../../shared/browser';
import type { ZoneTree } from '../layout/zone-tree';

export function readBrowserUrls<Module>(tree: ZoneTree<Module>, stored: unknown): Record<string, string> {
  const urls: Record<string, string> = {};
  if (!stored || typeof stored !== 'object') return urls;
  const entries = stored as Record<string, unknown>;
  function visit(node: ZoneTree<Module>) {
    if (node.kind === 'split') { visit(node.first); visit(node.second); return; }
    for (const { id, value } of node.modules) {
      if (value !== 'browser' || isManualBrowserId(id) || !Object.hasOwn(entries, id)) continue;
      const url = browserUrl(entries[id]);
      if (url) urls[id] = url.href;
    }
  }
  visit(tree);
  return urls;
}
