const assert = require('node:assert/strict');
const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const electron = require('electron');
const { _electron } = require('playwright');

const appDir = path.resolve(__dirname, '../..');

async function runDesktop(profile, check) {
  const desktop = await _electron.launch({ executablePath: electron,
    args: [appDir, `--user-data-dir=${profile}`, '--workspace-hidden-test-window'] });
  try {
    await desktop.firstWindow();
    return await check(desktop);
  } finally { await desktop.close(); }
}

const getBounds = (desktop) => desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getNormalBounds());

test('restores on the saved display after its origin changes, with a fallback if it is gone', { timeout: 30_000 }, async () => {
  const profile = await mkdtemp(path.join(tmpdir(), 'workspace-display-'));
  const file = path.join(profile, 'window-state.json');
  try {
    const { bounds, displayId, primary, displayIds } = await runDesktop(profile, (desktop) => desktop.evaluate(({ BrowserWindow, screen }) => {
      const primary = screen.getPrimaryDisplay();
      const displays = screen.getAllDisplays();
      const target = displays.find(({ id, workArea }) => id >= 0 && id !== primary.id
        && (workArea.x !== primary.workArea.x || workArea.y !== primary.workArea.y)) ?? primary;
      const { x, y, width, height } = target.workArea;
      const window = BrowserWindow.getAllWindows()[0];
      window.setBounds({ x: x + 24, y: y + 32, width: Math.min(width - 48, 560), height: Math.min(height - 64, 420) });
      const bounds = window.getNormalBounds();
      if (screen.getDisplayMatching(bounds).id !== target.id) throw new Error('Could not place the test window on the target display.');
      return { bounds, displayId: target.id, primary: primary.workArea, displayIds: displays.map(({ id }) => id) };
    }));
    const saved = JSON.parse(await readFile(file, 'utf8'));
    assert.deepEqual(saved, { mode: 'normal', bounds, display: { id: displayId, offset: { x: 24, y: 32 } } });

    // Simulate the monitor having moved within the desktop since the last run.
    const oldOriginX = bounds.x === primary.x + 24 && bounds.y === primary.y + 32 ? primary.x + primary.width + 10_000 : primary.x;
    await writeFile(file, JSON.stringify({ ...saved, bounds: { ...bounds, x: oldOriginX + 24, y: primary.y + 32 } }));
    assert.deepEqual(await runDesktop(profile, getBounds), bounds);

    let missingId = 0;
    while (displayIds.includes(missingId)) missingId++;
    const fallback = { width: Math.min(bounds.width, primary.width - 48), height: Math.min(bounds.height, primary.height - 64), y: primary.y + 32 };
    const lastVisibleX = primary.x + primary.width - fallback.width;
    const fallbackBounds = { ...fallback, x: lastVisibleX + 16 };
    await writeFile(file, JSON.stringify({ ...saved, bounds: fallbackBounds, display: { ...saved.display, id: missingId } }));
    assert.deepEqual(await runDesktop(profile, getBounds), { ...fallbackBounds, x: lastVisibleX });

    // Older profiles only contain absolute bounds and should still reopen visibly.
    await writeFile(file, JSON.stringify({ mode: 'normal', bounds: fallbackBounds }));
    assert.deepEqual(await runDesktop(profile, getBounds), { ...fallbackBounds, x: lastVisibleX });
  } finally { await rm(profile, { recursive: true, force: true }); }
});
