import { browserUrl, isLegacyManualBrowserId } from '../../shared/browser';
import type { ZoneTree } from '../layout/zone-tree';

export function readBrowserUrls<Module>(tree: ZoneTree<Module>, stored: unknown): Record<string, string> {
  const urls: Record<string, string> = {};
  if (!stored || typeof stored !== 'object') return urls;
  const entries = stored as Record<string, unknown>;
  function visit(node: ZoneTree<Module>) {
    if (node.kind === 'split') { visit(node.first); visit(node.second); return; }
    for (const { id, value } of node.modules) {
      if (value !== 'browser' || isLegacyManualBrowserId(id) || !Object.hasOwn(entries, id)) continue;
      const url = browserUrl(entries[id]);
      if (url) urls[id] = url.href;
    }
  }
  visit(tree);
  return urls;
}

export function restoreBrowserLayout<Module>(tree: ZoneTree<Module>, stored: unknown) {
  // Read only addresses belonging to old ordinary cards, before assigning any
  // new IDs. A former manual card becomes ordinary but starts with no address.
  const browserUrls = readBrowserUrls(tree, stored);
  function migrate(node: ZoneTree<Module>): ZoneTree<Module> {
    if (node.kind === 'split') {
      const first = migrate(node.first), second = migrate(node.second);
      return first === node.first && second === node.second ? node : { ...node, first, second };
    }
    let { activeId } = node;
    const modules = node.modules.map(module => {
      if (module.value !== 'browser' || !isLegacyManualBrowserId(module.id)) return module;
      const id = crypto.randomUUID();
      if (activeId === module.id) activeId = id;
      return { ...module, id };
    });
    return modules.every((module, index) => module === node.modules[index]) ? node : { ...node, modules, activeId };
  }
  return { tree: migrate(tree), browserUrls };
}
