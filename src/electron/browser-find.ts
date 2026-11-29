import type { BrowserWindow, Event, Input, Result, WebContents } from 'electron';
import type { BrowserFindCommand, BrowserFindEvent } from '../shared/browser';

type FindOwner = Pick<BrowserWindow, 'isFocused'> & { webContents: Pick<WebContents, 'isFocused' | 'focus'> };
type FindContents = Pick<WebContents, 'isDestroyed' | 'isFocused' | 'focus' | 'findInPage' | 'stopFindInPage'> & {
  on(event: 'before-input-event', listener: (event: Event, input: Input) => void): unknown;
  on(event: 'found-in-page', listener: (event: Event, result: Result) => void): unknown;
};
type FindResult = Extract<BrowserFindEvent, { kind: 'result' }>;

// One Chromium find session per card. Neither the query nor the match geometry
// is included in Browser state, history, or the Pi Browser channel.
export function createBrowserFind(owner: FindOwner, contents: FindContents, id: string,
  available: () => boolean, publish: (event: BrowserFindEvent) => void) {
  let session: string | undefined;
  let text = '';
  let request: { id: number; token: string; result?: FindResult } | undefined;
  let pending: Extract<BrowserFindCommand, { action: 'find-query' }> | undefined;
  const focusedGuest = () => available() && owner.isFocused() && contents.isFocused();

  function stop() {
    const hadRequest = request !== undefined;
    request = undefined;
    pending = undefined;
    text = '';
    if (hadRequest && !contents.isDestroyed()) contents.stopFindInPage('clearSelection');
  }

  function reset() {
    if (!session) return;
    const previous = session;
    session = undefined;
    stop();
    publish({ id, kind: 'reset', session: previous });
  }

  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.isComposing || input.alt || input.shift || !focusedGuest()) return;
    const mac = process.platform === 'darwin';
    if (input.key.toLowerCase() === 'f' && (mac ? input.meta && !input.control : input.control && !input.meta)) {
      event.preventDefault();
      if (!input.isAutoRepeat) publish({ id, kind: 'shortcut' });
    } else if (session && input.key === 'Escape' && !input.meta && !input.control) {
      event.preventDefault();
      reset();
    }
  });

  function flushResult() {
    if (!request?.result || !available()) return;
    const result = request.result;
    delete request.result;
    publish(result);
  }

  contents.on('found-in-page', (_event, result) => {
    if (!session || pending || !result.finalUpdate || result.requestId !== request?.id) return;
    // A subframe can start loading before Chromium reports the final match.
    // Hold it until loading settles; navigation and hide discard it via reset.
    request.result = { id, kind: 'result', session, token: request.token, matches: Math.max(0, result.matches), active: Math.max(0, result.activeMatchOrdinal) };
    flushResult();
  });

  function query(next: Extract<BrowserFindCommand, { action: 'find-query' }>) {
    if (!next.text) { stop(); return; }
    if (!available()) {
      // A load or the address suggestions can temporarily block searching.
      // Keep only the latest query and never search an unplaced page.
      pending = next;
      return;
    }
    pending = undefined;
    text = next.text;
    request = { id: contents.findInPage(text, { findNext: true }), token: next.token };
  }

  return {
    reset,
    resume() {
      if (pending) query(pending);
      else flushResult();
    },
    command(command: BrowserFindCommand) {
      if (command.action === 'find-open') {
        if (command.fromGuest) {
          // Check again after the renderer handled the shortcut. Another card,
          // terminal or modal may have taken focus during that IPC round trip.
          if (!focusedGuest()) throw new Error('The Browser page no longer has focus.');
          owner.webContents.focus();
        }
        if (session !== command.session) stop();
        session = command.session;
        return;
      }
      if (command.session !== session) return;
      switch (command.action) {
        case 'find-close': {
          const restore = command.restorePageFocus && available() && owner.isFocused() && owner.webContents.isFocused();
          session = undefined;
          stop();
          if (restore) contents.focus();
          break;
        }
        case 'find-query':
          query(command);
          break;
        case 'find-step':
          if (!request || pending || !available()) return;
          request = { id: contents.findInPage(text, { findNext: false, forward: command.forward }), token: command.token };
          break;
      }
    },
  };
}
