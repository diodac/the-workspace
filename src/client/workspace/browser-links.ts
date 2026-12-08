import { useCallback, useLayoutEffect, useRef } from 'react';
import { browserUrl, sameBrowserContext, type BrowserContext, type BrowserLinkIntent, type BrowserPlacementRequest } from '../../shared/browser';
import type { BrowserPiChoice } from './browser-view';

type ModifiedClick = Pick<MouseEvent, 'isTrusted' | 'button' | 'detail' | 'altKey' | 'shiftKey' | 'ctrlKey' | 'metaKey'>;
export function browserLinkTarget(event: ModifiedClick, href: string, mac: boolean) {
  if (!event.isTrusted || event.button !== 0 || event.detail < 1 || event.altKey || event.shiftKey
    || !(event.ctrlKey && !event.metaKey || mac && event.metaKey && !event.ctrlKey)) return;
  return browserUrl(href)?.href;
}

type BrowserLinkRecipient = Pick<BrowserPiChoice, 'moduleId' | 'attachment'>;

export function browserLinkAttachments(terminals: readonly BrowserLinkRecipient[], source?: BrowserLinkRecipient) {
  if (source) return terminals.some(item => item.moduleId === source.moduleId && item.attachment === source.attachment) ? [source.attachment] : [];
  return [...new Set(terminals.map(({ attachment }) => attachment))];
}

export function useBrowserLinks(context: BrowserContext, active: boolean, terminals: readonly BrowserLinkRecipient[], openCard: (source: string, id: string) => void) {
  const pending = useRef(new Map<string, { expires: number; intent: BrowserLinkIntent }>());
  const screen = useRef({ context, active, terminals, openCard });
  useLayoutEffect(() => {
    screen.current = { context, active, terminals, openCard };
  }, [context, active, terminals, openCard]);
  const seed = useCallback((source: string, id: string, intent: BrowserLinkIntent) => {
    const now = performance.now();
    for (const [key, link] of pending.current) if (link.expires <= now) pending.current.delete(key);
    pending.current.set(id, { expires: now + 5000, intent });
    screen.current.openCard(source, id);
  }, []);
  useLayoutEffect(() => window.workspace.onBrowserOpenRequest(request => {
    const { context, active, terminals } = screen.current;
    if (!active || !('link' in request) || !sameBrowserContext(context, request)) return;
    seed(request.link.sourceId, request.id, { url: request.link.url,
      attachments: request.link.share ? browserLinkAttachments(terminals) : [] });
  }), [seed]);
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
  const openUnshared = useCallback((source: string, href: string) => {
    const url = browserUrl(href)?.href;
    if (!screen.current.active || !url) return false;
    seed(source, crypto.randomUUID(), { url, attachments: [] });
    return true;
  }, [seed]);
  return { follow, openUnshared, take };
}

export function useAgentBrowserRequests(requests: readonly BrowserPlacementRequest[] | undefined,
  addCard: (request: BrowserPlacementRequest) => void, handled: ((id: string) => void) | undefined) {
  const submitted = useRef(new Set<string>());
  useLayoutEffect(() => {
    const current = new Set(requests?.map(({ id }) => id));
    for (const id of submitted.current) if (!current.has(id)) submitted.current.delete(id);
    for (const request of requests ?? []) {
      if (submitted.current.has(request.id)) continue;
      submitted.current.add(request.id);
      if (request.deadline > Date.now()) addCard(request);
      else handled?.(request.id);
    }
  }, [requests, addCard, handled]);
}