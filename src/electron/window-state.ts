import type { BrowserWindow, Point, Rectangle } from 'electron';
import { screen } from 'electron';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';

type WindowState = { bounds: Rectangle; mode: 'normal' | 'maximized' | 'fullscreen' };
type SavedWindowState = WindowState & { display?: { id: number; offset: Point } };

function isDisplayId(id: number): boolean {
  // Electron reserves -1 for an unknown display and -10 for a unified virtual display.
  return Number.isSafeInteger(id) && id !== -1 && id !== -10;
}

export function readWindowState(file: string): WindowState | undefined {
  try {
    const { bounds, mode, display } = JSON.parse(readFileSync(file, 'utf8')) as SavedWindowState;
    if (!bounds || ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isSafeInteger)
      || bounds.width <= 0 || bounds.height <= 0 || !['normal', 'maximized', 'fullscreen'].includes(mode)) return;
    const preferred = display?.offset && isDisplayId(display.id)
      && [display.offset.x, display.offset.y].every(Number.isSafeInteger)
      ? screen.getAllDisplays().find(({ id }) => id === display.id) : undefined;
    const { workArea } = preferred ?? screen.getDisplayMatching(bounds);
    const { x, y } = preferred && display ? {
      x: workArea.x + display.offset.x,
      y: workArea.y + display.offset.y,
    } : bounds;
    const width = Math.min(bounds.width, workArea.width);
    const height = Math.min(bounds.height, workArea.height);
    return { mode, bounds: {
      x: Math.max(workArea.x, Math.min(x, workArea.x + workArea.width - width)),
      y: Math.max(workArea.y, Math.min(y, workArea.y + workArea.height - height)),
      width, height,
    } };
  } catch { return undefined; }
}

export function saveWindowState(file: string, window: BrowserWindow): void {
  try {
    const bounds = window.getNormalBounds();
    const mode = window.isFullScreen() ? 'fullscreen' : window.isMaximized() ? 'maximized' : 'normal';
    const normalDisplay = screen.getDisplayMatching(bounds);
    // A fullscreen or maximized window can be on a different display than its normal bounds.
    const activeDisplay = mode === 'normal' || window.isMinimized() ? normalDisplay : screen.getDisplayMatching(window.getBounds());
    const state: SavedWindowState = { bounds, mode };
    if (isDisplayId(activeDisplay.id)) state.display = {
      id: activeDisplay.id,
      offset: { x: bounds.x - normalDisplay.workArea.x, y: bounds.y - normalDisplay.workArea.y },
    };
    writeFileSync(`${file}.tmp`, JSON.stringify(state));
    renameSync(`${file}.tmp`, file);
  } catch (error) { console.error('Could not save the window state:', error); }
}
