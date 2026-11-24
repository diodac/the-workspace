import type { BrowserWindow, Rectangle } from 'electron';
import { screen } from 'electron';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';

type WindowState = { bounds: Rectangle; mode: 'normal' | 'maximized' | 'fullscreen' };

export function readWindowState(file: string): WindowState | undefined {
  try {
    const { bounds, mode } = JSON.parse(readFileSync(file, 'utf8')) as WindowState;
    if (!bounds || ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isSafeInteger)
      || bounds.width <= 0 || bounds.height <= 0 || !['normal', 'maximized', 'fullscreen'].includes(mode)) return;
    const { workArea } = screen.getDisplayMatching(bounds);
    const width = Math.min(bounds.width, workArea.width);
    const height = Math.min(bounds.height, workArea.height);
    return { mode, bounds: {
      x: Math.max(workArea.x, Math.min(bounds.x, workArea.x + workArea.width - width)),
      y: Math.max(workArea.y, Math.min(bounds.y, workArea.y + workArea.height - height)),
      width, height,
    } };
  } catch { return undefined; }
}

export function saveWindowState(file: string, window: BrowserWindow): void {
  const state: WindowState = {
    bounds: window.getNormalBounds(),
    mode: window.isFullScreen() ? 'fullscreen' : window.isMaximized() ? 'maximized' : 'normal',
  };
  try {
    writeFileSync(`${file}.tmp`, JSON.stringify(state));
    renameSync(`${file}.tmp`, file);
  } catch (error) { console.error('Could not save the window state:', error); }
}
