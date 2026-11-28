import { app, Menu } from 'electron';
import type { MenuItemConstructorOptions } from 'electron';
import { appThemes, type ApplicationMenuCommand, type ApplicationMenuState } from '../shared/desktop-api';

const displayName = 'The Workspace';
const themeLabels = { system: 'System', light: 'Light', dark: 'Dark' };
const themeId = (theme: string) => `theme-${theme}`;

export function updateApplicationMenu(state?: ApplicationMenuState) {
  const menu = Menu.getApplicationMenu();
  if (!menu) return;
  const open = menu.getMenuItemById('open-workspace');
  if (open) open.enabled = state?.canOpenWorkspace ?? false;
  const performance = menu.getMenuItemById('show-performance');
  if (performance) {
    performance.enabled = state !== undefined;
    if (state) performance.checked = state.showPerformance;
  }
  for (const theme of appThemes) {
    const item = menu.getMenuItemById(themeId(theme));
    if (!item) continue;
    item.enabled = state !== undefined;
    if (state?.theme === theme) item.checked = true;
  }
}

export function installApplicationMenu(openSettings: () => void, clearBrowserData: () => void, run: (command: ApplicationMenuCommand) => void) {
  const mac = process.platform === 'darwin';
  const settings: MenuItemConstructorOptions = {
    id: 'open-settings', label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: openSettings,
  };
  const file: MenuItemConstructorOptions = { label: 'File', submenu: [
    { id: 'open-workspace', label: 'Open Workspace…', accelerator: 'CmdOrCtrl+O', enabled: false,
      click: () => run({ kind: 'open-workspace' }) },
    { type: 'separator' },
    ...(mac ? [{ role: 'close' }] as const : [settings, { type: 'separator' }, { role: 'quit' }] as const),
  ] };
  const view: MenuItemConstructorOptions = { label: 'View', submenu: [
    { label: 'Theme', submenu: appThemes.map((theme) => ({
      id: themeId(theme), label: themeLabels[theme], type: 'radio', checked: theme === 'system', enabled: false,
      click: () => run({ kind: 'theme', theme }),
    })) },
    { id: 'show-performance', label: 'Show Performance', type: 'checkbox', checked: true, enabled: false,
      click: () => run({ kind: 'toggle-performance' }) },
    { type: 'separator' },
    { role: 'reload' }, { role: 'forceReload' }, { role: 'toggleDevTools' },
    { type: 'separator' },
    { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
    { type: 'separator' },
    { role: 'togglefullscreen' },
  ] };
  const template: MenuItemConstructorOptions[] = [file, { role: 'editMenu' }, view, {
    label: 'Browser', submenu: [{ id: 'clear-browser-data', label: 'Clear browsing data…', click: clearBrowserData }],
  }, { role: 'windowMenu' }];
  if (mac) {
    app.setAboutPanelOptions({ applicationName: displayName });
    template.unshift({ role: 'appMenu', label: displayName, submenu: [
      { role: 'about', label: `About ${displayName}` },
      { type: 'separator' },
      settings,
      { type: 'separator' },
      { role: 'services' },
      { type: 'separator' },
      { role: 'hide', label: `Hide ${displayName}` }, { role: 'hideOthers' }, { role: 'unhide' },
      { type: 'separator' },
      { role: 'quit', label: `Quit ${displayName}` },
    ] });
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
