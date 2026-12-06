import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef } from 'react';
import { browserUrl, sameBrowserContext, type BrowserContext, type BrowserLinkIntent, type BrowserOpenRequest } from '../../shared/browser';
import type { BrowserPiChoice } from './browser-view';

type ModifiedClick = Pick<MouseEvent, 'isTrusted' | 'button' | 'detail' | 'altKey' | 'shiftKey' | 'ctrlKey' | 'metaKey'>;
export function browserLinkTarget(event: ModifiedClick, href: string, mac: boolean) {
  if (!event.isTrusted || event.button !== 0 || event.detail < 1 || event.altKey || event.shiftKey
    || !(event.ctrlKey && !event.metaKey || mac && event.metaKey && !event.ctrlKey)) return;
  return browserUrl(href)?.href;
}

export function browserLinkAttachments(terminals: readonly BrowserPiChoice[], source?: { moduleId: string; attachment: string }) {
  if (source) return terminals.some(item => item.moduleId === source.moduleId && item.attachment === source.attachment) ? [source.attachment] : [];
  return [...new Set(terminals.map(({ attachment }) => attachment))];
}

export function useBrowserLinks(context: BrowserContext, active: boolean, terminals: readonly BrowserPiChoice[], openCard: (source: string, id: string) => void) {
  const pending = useRef(new Map<string, { expires: number; intent: BrowserLinkIntent }>());
  const screen = useRef({ active, terminals, openCard });
  useLayoutEffect(() => { screen.current = { active, terminals, openCard }; }, [active, terminals, openCard]);
  const seed = useCallback((source: string, id: string, intent: BrowserLinkIntent) => {
    const now = performance.now();
    for (const [key, link] of pending.current) if (link.expires <= now) pending.current.delete(key);
    pending.current.set(id, { expires: now + 5000, intent });
    screen.current.openCard(source, id);
  }, []);
  const onRequest = useEffectEvent((request: BrowserOpenRequest) => {
    if (!active || !sameBrowserContext(context, request)) return;
    if ('link' in request) {
      seed(request.link.sourceId, request.id, { url: request.link.url,
        attachments: request.link.share ? browserLinkAttachments(terminals) : [] });
    } else {
      const source = terminals.find(({ attachment }) => request.attachments.includes(attachment));
      if (source) openCard(source.moduleId, request.id);
    }
  });
  useEffect(() => window.workspace.onBrowserOpenRequest(request => onRequest(request)), []);
  const take = useCallback((id: string) => {
    const link = pending.current.get(id);
    pending.current.delete(id);
    return link && link.expires > performance.now() ? link.intent : undefined;
  }, []);

  const follow = useCallback((event: MouseEvent, element: Element, href: string, attachment?: string) => {
    const { active, terminals } = screen.current;
    if (!active || !element.isConnected) return false;
    const url = browserLinkTarget(event, href, navigator.platform.startsWith('Mac'));
    const panel = element.closest<HTMLElement>('[data-workspace-module-id]');
    const moduleId = panel?.dataset.workspaceModuleId;
    if (!url || !moduleId || panel?.hidden) return false;
    seed(moduleId, crypto.randomUUID(), { url, attachments: browserLinkAttachments(terminals, attachment ? { moduleId, attachment } : undefined) });
    return true;
  }, [seed]);
  return { follow, take };
}