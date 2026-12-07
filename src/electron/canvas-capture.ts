import { BrowserWindow } from 'electron';
import type { CanvasFileName, CanvasSnapshot } from '../shared/canvas.mts';

export function createCanvasCapture(rendererUrl: string) {
  const url = new URL(rendererUrl);
  url.hash = 'canvas-capture';
  let busy = false;
  return async (input: { root: string; taskId: string; file: CanvasFileName; snapshot: CanvasSnapshot }, signal: AbortSignal) => {
    signal.throwIfAborted();
    if (busy) throw new Error('Another Canvas screenshot is in progress.');
    busy = true;
    const operation = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
    let view: BrowserWindow | undefined;
    const dispose = () => { if (view && !view.isDestroyed()) view.destroy(); };
    try {
      view = new BrowserWindow({ show: false, focusable: false, skipTaskbar: true, useContentSize: true, width: 1600, height: 1100,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
      operation.addEventListener('abort', dispose, { once: true });
      const contents = view.webContents;
      contents.setWindowOpenHandler(() => ({ action: 'deny' }));
      contents.on('will-frame-navigate', event => event.preventDefault());
      await view.loadURL(url.href);
      operation.throwIfAborted();
      // Pass only the validated graph snapshot. This renderer has no Workspace preload or write API.
      const json = JSON.stringify(JSON.stringify(input));
      await contents.executeJavaScript(`window.renderCanvasCapture(JSON.parse(${json}))`);
      operation.throwIfAborted();
      const image = await contents.capturePage(undefined, { stayHidden: true });
      operation.throwIfAborted();
      if (image.isEmpty()) throw new Error('Empty screenshot.');
      const png = image.toPNG({ scaleFactor: 1 });
      if (png.length > 1_500_000) throw new Error('Canvas screenshot is too large.');
      return png.toString('base64');
    } catch (error) {
      if (operation.aborted) throw new Error(signal.aborted ? 'Canvas screenshot cancelled.' : 'Canvas screenshot timed out.');
      if (error instanceof Error && error.message === 'Canvas screenshot is too large.') throw error;
      throw new Error('Could not render the Canvas screenshot.');
    } finally {
      operation.removeEventListener('abort', dispose);
      dispose();
      busy = false;
    }
  };
}
