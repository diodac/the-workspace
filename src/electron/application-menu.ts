import { Menu } from 'electron';
import type { MenuItemConstructorOptions } from 'electron';

export function installApplicationMenu(openSettings: () => void) {
  const mac = process.platform === 'darwin';
  const settings: MenuItemConstructorOptions = {
    id: 'open-settings', label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: openSettings,
  };
  const file: MenuItemConstructorOptions = mac
    ? { role: 'fileMenu' }
    : { label: 'File', submenu: [settings, { type: 'separator' }, { role: 'quit' }] };
  const template: MenuItemConstructorOptions[] = [file, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' }];
  if (mac) template.unshift({ role: 'appMenu', submenu: [
    { role: 'about' },
    { type: 'separator' },
    settings,
    { type: 'separator' },
    { role: 'services' },
    { type: 'separator' },
    { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' },
    { type: 'separator' },
    { role: 'quit' },
  ] });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
