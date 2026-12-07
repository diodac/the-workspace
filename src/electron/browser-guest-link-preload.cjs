// Raw sandbox preload asset. Do not expose ipcRenderer, DOM hooks or any
// object to the site. Install capture listeners before page scripts run.
const { ipcRenderer } = require('electron');

if (process.isMainFrame) {
  const mac = process.platform === 'darwin';
  let enabled = false;
  let down;
  const clear = () => { down = undefined; };
  const modifier = (event) => {
    if (!event.isTrusted || !(event instanceof PointerEvent) || event.pointerType !== 'mouse'
      || event.button !== 0 || event.altKey || event.shiftKey) return;
    if (event.ctrlKey && !event.metaKey) return 'control';
    if (mac && event.metaKey && !event.ctrlKey) return 'meta';
  };
  function link(event) {
    const anchor = event.composedPath().find(node => node instanceof HTMLAnchorElement);
    if (!anchor?.isConnected || anchor.ownerDocument !== document || !anchor.hasAttribute('href') || anchor.hasAttribute('download')) return;
    // Do not accept a captured pointer retargeted to a link it no longer hits.
    const hit = document.elementFromPoint(event.clientX, event.clientY);
    if (!hit || !anchor.contains(hit)) return;
    const href = anchor.href;
    if (href.length > 2048) return;
    try {
      const url = new URL(href);
      if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) return { anchor, url: url.href };
    } catch { /* Leave invalid destinations to Chromium. */ }
  }
  addEventListener('pointerdown', event => {
    if (!event.isTrusted) return;
    clear();
    const key = modifier(event);
    // Chromium marks pointerdown primary, but not the synthesized DOM click.
    const target = enabled && event.isPrimary && key && link(event);
    if (target) down = { ...target, key, pointer: event.pointerId, page: location.href, x: event.clientX, y: event.clientY };
  }, true);
  addEventListener('click', event => {
    if (!event.isTrusted) return;
    const pressed = down;
    clear();
    if (!pressed || event.detail < 1 || modifier(event) !== pressed.key || pressed.pointer !== event.pointerId) return;
    // Consume a matched shortcut even if the page address or link changed
    // mid-click. A stale gesture must not open a native popup or send IPC.
    event.preventDefault();
    event.stopImmediatePropagation();
    if (pressed.page !== location.href) return;
    const target = link(event);
    if (!target || target.anchor !== pressed.anchor || target.url !== pressed.url) return;
    ipcRenderer.send('workspace:browser-guest-link', { page: pressed.page, url: pressed.url, key: pressed.key,
      downX: pressed.x, downY: pressed.y, x: event.clientX, y: event.clientY });
  }, true);
  for (const type of ['pointercancel', 'dragstart', 'blur', 'pagehide']) {
    addEventListener(type, event => { if (event.isTrusted) clear(); }, true);
  }
  // Only hosts that install a per-WebContents handler can enable capture.
  // In particular, never intercept a popup if it inherits this preload.
  ipcRenderer.once('workspace:browser-guest-link-enabled', () => { enabled = true; });
}
