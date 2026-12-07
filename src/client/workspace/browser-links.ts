import { useCallback, useLayoutEffect, useRef } from 'react';
import { browserUrl, sameBrowserContext, type BrowserContext, type BrowserLinkIntent, type BrowserPlacementRequest } from '../../shared/browser';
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
  const waitingForTerminal = useRef(new Map<string, { request: BrowserPlacementRequest; confirming?: true }>());
  const screen = useRef({ context, active, terminals, openCard });
  const flushPlacement = useCallback(() => {
    const waiting = waitingForTerminal.current;
    const { context, active, terminals } = screen.current;
    for (const [id, queued] of waiting) {
      const { request } = queued;
      if (!active || !sameBrowserContext(context, request) || request.deadline <= Date.now()) {
        waiting.delete(id);
        continue;
      }
      if (queued.confirming) continue;
      const source = terminals.find(({ attachment }) => request.attachments.includes(attachment));
      if (!source) continue;
      queued.confirming = true;
      // A socket or session can cancel while the renderer waits for its reply.
      void window.workspace.confirmBrowserPlacement({ ...context, id }, source.attachment).catch(() => false).then(live => {
        if (waiting.get(id) !== queued) return;
        waiting.delete(id);
        const current = screen.current;
        if (live && current.active && sameBrowserContext(current.context, request) && request.deadline > Date.now()
          && current.terminals.some(item => item.moduleId === source.moduleId && item.attachment === source.attachment)) {
          current.openCard(source.moduleId, id);
        }
      });
    }
  }, []);
  useLayoutEffect(() => {
    screen.current = { context, active, terminals, openCard };
    flushPlacement();
  }, [context, active, terminals, openCard, flushPlacement]);
  const seed = useCallback((source: string, id: string, intent: BrowserLinkIntent) => {
    const now = performance.now();
    for (const [key, link] of pending.current) if (link.expires <= now) pending.current.delete(key);
    pending.current.set(id, { expires: now + 5000, intent });
    screen.current.openCard(source, id);
  }, []);
  useLayoutEffect(() => {
    const waiting = waitingForTerminal.current;
    const unsubscribe = window.workspace.onBrowserOpenRequest(request => {
      const { context, active, terminals, openCard } = screen.current;
      if (!active || !sameBrowserContext(context, request)) return;
      if ('link' in request) {
        seed(request.link.sourceId, request.id, { url: request.link.url,
          attachments: request.link.share ? browserLinkAttachments(terminals) : [] });
      } else if (request.deadline === undefined || request.deadline > Date.now()) {
        // Vite can refresh this renderer while an older Electron main is still running.
        const source = terminals.find(({ attachment }) => request.attachments.includes(attachment));
        if (source) openCard(source.moduleId, request.id);
        else if (request.deadline !== undefined && typeof window.workspace.confirmBrowserPlacement === 'function') {
          // The socket may accept an open before the renderer records attachment.
          waiting.set(request.id, { request });
          flushPlacement();
        }
      }
    });
    return () => { unsubscribe(); waiting.clear(); };
  }, [flushPlacement, seed]);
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