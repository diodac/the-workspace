import type { BrowserWindow, WebFrameMain } from 'electron';

const gestureLifetime = 750;
type Point = { x: number; y: number };
type Gesture = ({ point: Point } | { host: WebFrameMain }) & { until: number };

// The widget reports the modifier, but only one native gesture in the same
// widget authorizes an open. Never enable iframe popups for this path.
export function installMcpAppLinkGestures(owner: BrowserWindow) {
  const contents = owner.webContents;
  let gesture: Gesture | undefined;
  let down: (Point & { at: number }) | undefined;

  function focusedHost() {
    const main = contents.mainFrame;
    let host = contents.focusedFrame?.parent;
    while (host && host.parent !== main) host = host.parent;
    return host ?? undefined;
  }
  function reset() { down = gesture = undefined; }
  contents.on('blur', reset);
  contents.on('before-input-event', (event, input) => {
    if (event.defaultPrevented || input.isAutoRepeat || input.alt || input.shift || input.control || input.meta) return;
    if (input.type === 'keyDown' && input.key === 'Enter' || input.type === 'keyUp' && input.key === ' ') {
      const host = focusedHost();
      gesture = host && { host, until: performance.now() + gestureLifetime };
    }
  });
  contents.on('before-mouse-event', (event, mouse) => {
    if (mouse.type !== 'mouseDown' && mouse.type !== 'mouseUp') return;
    const pressed = down;
    reset();
    const { globalX: x, globalY: y } = mouse;
    if (mouse.button !== 'left' || event.defaultPrevented || typeof x !== 'number' || typeof y !== 'number') return;
    if (mouse.type === 'mouseDown') down = { x, y, at: performance.now() };
    else if (pressed && performance.now() - pressed.at <= 3000 && Math.hypot(x - pressed.x, y - pressed.y) <= 6) {
      // Chromium can report the focus change after mouse-up when entering a cross-origin frame.
      gesture = { point: { x, y }, until: performance.now() + gestureLifetime };
    }
  });
  contents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) reset();
  });
  return (source: unknown, bounds: unknown, modified: boolean) => {
    const sample = gesture;
    const host = focusedHost();
    if (!sample || !host || source !== host.url || performance.now() > sample.until) return;
    if ('point' in sample) {
      // Subframe-local mouse coordinates cannot be compared to the root's iframe rectangle.
      if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isFinite)) return;
      const [left, top, right, bottom] = bounds;
      const content = owner.getContentBounds();
      const zoom = contents.getZoomFactor();
      const x = (sample.point.x - content.x) / zoom;
      const y = (sample.point.y - content.y) / zoom;
      if (x < left || x >= right || y < top || y >= bottom) return;
    } else if (sample.host !== host) return;
    gesture = undefined;
    return modified && 'point' in sample ? 'browser' : 'external';
  };
}
