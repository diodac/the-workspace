import type { IpcMainEvent, WebContents } from 'electron';
import { browserUrl } from '../shared/browser';

const enabled = 'workspace:browser-guest-link-enabled';
const click = 'workspace:browser-guest-link';
const maxDownMs = 3000;
const maxReplyMs = 750;

type SourceDocument = { token: string; url: string };
type Sample = SourceDocument & { x: number; y: number; at: number };

// The native samples corroborate the isolated DOM click; they do not supply a
// destination or authorize a new-window request. No listener is on ipcMain.
export function installBrowserGuestLinks(contents: WebContents, sourceDocument: () => SourceDocument | undefined, open: (url: string) => void) {
  let down: Sample | undefined;
  let gesture: { down: Sample; up: Sample } | undefined;
  function fromMainFrame(event: IpcMainEvent) {
    return !contents.isDestroyed() && event.sender === contents && Boolean(event.senderFrame) && event.senderFrame === contents.mainFrame;
  }
  contents.on('dom-ready', () => contents.send(enabled));
  contents.on('blur', () => { down = gesture = undefined; });
  contents.on('before-mouse-event', (event, mouse) => {
    if (mouse.type !== 'mouseDown' && mouse.type !== 'mouseUp') return;
    gesture = undefined;
    const pressed = down;
    down = undefined;
    const document = mouse.button === 'left' && !event.defaultPrevented && sourceDocument();
    if (!document || !Number.isFinite(mouse.x) || !Number.isFinite(mouse.y)) return;
    const sample: Sample = { ...document, x: mouse.x, y: mouse.y, at: performance.now() };
    if (mouse.type === 'mouseDown') down = sample;
    else if (pressed?.token === sample.token && sample.at - pressed.at <= maxDownMs) {
      gesture = { down: pressed, up: sample };
    }
  });
  contents.ipc.on(click, (event, raw: unknown) => {
    if (!fromMainFrame(event)) return;
    const pressed = gesture;
    gesture = undefined; // One shot, including a rejected report.
    const document = pressed && sourceDocument();
    if (!pressed || !document || document.token !== pressed.up.token || performance.now() - pressed.up.at > maxReplyMs
      || !raw || typeof raw !== 'object') return;
    const { page, url, key, downX, downY, x, y } = raw as Record<string, unknown>;
    const target = browserUrl(url);
    // Electron's before-mouse-event does not reliably include modifiers.
    // The isolated preload attests them on both trusted DOM events.
    if (!target || page !== document.url || !(key === 'control' || key === 'meta' && process.platform === 'darwin')) return;
    const zoom = contents.getZoomFactor();
    const matches = (coordinate: unknown, dip: number) => typeof coordinate === 'number' && Math.abs(coordinate * zoom - dip) <= 2;
    if (matches(downX, pressed.down.x) && matches(downY, pressed.down.y) && matches(x, pressed.up.x) && matches(y, pressed.up.y)) open(target.href);
  });
}
