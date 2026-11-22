import { app, BrowserWindow, dialog, ipcMain, Notification } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import { unwatchFile, watchFile } from 'node:fs';
import { workspaceSettingsPath } from '../backend/workspace-settings';
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from '../backend/server';
import { channels, parsePiResponseLink } from '../shared/desktop-api';
import type { OpenedWorkspace, TerminalSize, WorkspaceCatalog } from '../shared/desktop-api';
import { createOpenTabsStore } from './open-tabs';
import { samplePerformance } from './performance';
import { createLastWorkspaceStore } from './last-workspace';
import { installPiExtensions } from './pi-extensions';

const hiddenTestWindow = !app.isPackaged && process.argv.includes('--workspace-hidden-test-window');
if (hiddenTestWindow && process.platform === 'darwin') app.setActivationPolicy('prohibited');

let server: ReturnType<typeof createServer>;
const rendererFile = join(__dirname, '../renderer/index.html');
const devUrl = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined;
const rendererUrl = devUrl ? new URL(devUrl).href : pathToFileURL(rendererFile).href;
let window: BrowserWindow | null = null;
let activeRoot: string | undefined;
let stopWatchingSettings: (() => void) | undefined;

function activateWorkspace(root: string) {
  if (activeRoot === root) return;
  detachTerminalViews();
  stopWatchingSettings?.();
  activeRoot = root;
  server.repositories.start(root);
  const file = workspaceSettingsPath(root);
  const changed = () => {
    if (activeRoot === root && window && !window.isDestroyed() && window.webContents.getURL() === rendererUrl) {
      window.webContents.send(channels.workspaceSettingsChanged);
    }
  };
  watchFile(file, { persistent: false, interval: 1000 }, changed);
  stopWatchingSettings = () => unwatchFile(file, changed);
}
let choosing = false;
let restoring: Promise<OpenedWorkspace | null> | undefined;
let terminalGeneration = 0;

function detachTerminalViews(): void {
  terminalGeneration++;
  server.terminal.detachAll();
}

function terminalSize(input: unknown): TerminalSize {
  const { cols, rows } = (input ?? {}) as Partial<TerminalSize>;
  if (typeof cols !== 'number' || typeof rows !== 'number' || !Number.isInteger(cols) || !Number.isInteger(rows) || cols < 2 || rows < 2 || cols > 1000 || rows > 1000) {
    throw new Error('Invalid terminal dimensions.');
  }
  return { cols, rows };
}

function attachmentId(input: unknown): string {
  if (typeof input !== 'string' || input.length !== 36) throw new Error('Invalid terminal attachment.');
  return input;
}

function requireApplicationWindow(event: IpcMainInvokeEvent): BrowserWindow {
  if (!window || event.sender !== window.webContents || event.senderFrame !== event.sender.mainFrame || event.senderFrame?.url !== rendererUrl) {
    throw new Error('Request is not from the application window.');
  }
  return window;
}

async function openWindow(): Promise<void> {
  const next = new BrowserWindow({
    title: 'The Workspace',
    width: 1100,
    height: 750,
    show: !hiddenTestWindow,
    ...(process.platform === 'darwin' ? {
      titleBarStyle: 'hiddenInset' as const,
      trafficLightPosition: { x: 14, y: 13 },
    } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: !hiddenTestWindow,
    },
  });
  window = next;
  next.on('closed', () => {
    if (window !== next) return;
    detachTerminalViews();
    window = null;
  });
  next.webContents.on('did-start-loading', () => { if (window === next) detachTerminalViews(); });
  next.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  next.webContents.on('will-navigate', (event) => event.preventDefault());
  if (devUrl) await next.loadURL(rendererUrl);
  else await next.loadFile(rendererFile);
}

function reportStartupError(error: unknown): void {
  console.error('The Workspace failed to start:', error);
  app.exit(1);
}

app.whenReady().then(async () => {
  const profile = app.getPath('userData');
  server = createServer(undefined, { profile, ...await installPiExtensions(profile) });
  const lastWorkspace = createLastWorkspaceStore(join(profile, 'last-workspace.json'));
  const tabs = createOpenTabsStore();
  let tabWrites = 0;

  async function withOpenTabs(catalog: WorkspaceCatalog): Promise<OpenedWorkspace> {
    try { return { ...catalog, openTabs: await tabs.load(catalog.root) }; }
    catch (error) {
      console.error('Could not load workspace tabs:', error);
      return { ...catalog, openTabs: [], tabsWarning: 'Could not restore saved task tabs.' };
    }
  }

  ipcMain.handle(channels.backendStatus, (event) => {
    requireApplicationWindow(event);
    return server.getBackendStatus();
  });
  ipcMain.handle(channels.restoreWorkspace, (event) => {
    const owner = requireApplicationWindow(event);
    if (choosing) return null;
    return restoring ??= (async () => {
      const root = await lastWorkspace.read();
      if (!root) return null;
      const currentPath = await realpath(root).catch(() => null);
      if (currentPath !== root) throw new Error('The saved location is no longer available. Choose a workspace to continue.');
      const catalog = await withOpenTabs(await server.listTasks(root));
      if (owner.isDestroyed()) return null;
      activateWorkspace(catalog.root);
      return catalog;
    })().finally(() => { restoring = undefined; });
  });
  ipcMain.handle(channels.chooseWorkspace, async (event) => {
    const owner = requireApplicationWindow(event);
    if (choosing || restoring) return null;
    choosing = true;
    try {
      const choice = await dialog.showOpenDialog(owner, {
        title: 'Open a trusted workspace',
        message: 'The Workspace runs the task tooling from the selected folder. Choose a folder you trust.',
        buttonLabel: 'Open Workspace',
        defaultPath: activeRoot,
        properties: ['openDirectory'],
      });
      if (choice.canceled || !choice.filePaths[0] || owner.isDestroyed()) return null;
      const catalog = await withOpenTabs(await server.listTasks(choice.filePaths[0]));
      if (owner.isDestroyed()) return null;
      await lastWorkspace.save(catalog.root);
      if (owner.isDestroyed()) return null;
      activateWorkspace(catalog.root);
      return catalog;
    } finally {
      choosing = false;
    }
  });
  ipcMain.handle(channels.saveOpenTabs, async (event, root: unknown, ids: unknown) => {
    requireApplicationWindow(event);
    if (!activeRoot || root !== activeRoot) throw new Error('Invalid workspace selection.');
    tabWrites++;
    try { await tabs.save(activeRoot, ids); }
    finally { tabWrites--; }
  });
  ipcMain.handle(channels.listFiles, (event, root: unknown, taskId: unknown, path: unknown) => {
    requireApplicationWindow(event);
    if (!activeRoot || root !== activeRoot || typeof taskId !== 'string' || (path !== null && typeof path !== 'string')) {
      throw new Error('Invalid file browser request.');
    }
    return server.listFiles(activeRoot, taskId, path);
  });
  ipcMain.handle(channels.readFile, (event, root: unknown, path: unknown) => {
    requireApplicationWindow(event);
    if (!activeRoot || root !== activeRoot || typeof path !== 'string') throw new Error('Invalid file preview request.');
    return server.readFile(activeRoot, path);
  });
  ipcMain.handle(channels.readTask, (event, root: unknown, id: unknown) => {
    requireApplicationWindow(event);
    if (!activeRoot || root !== activeRoot || typeof id !== 'string') throw new Error('Invalid task or workspace selection.');
    return server.readTask(activeRoot, id);
  });
  ipcMain.handle(channels.attachTerminal, async (event, root: unknown, taskId: unknown, program: unknown, size: unknown) => {
    const owner = requireApplicationWindow(event);
    if (!activeRoot || root !== activeRoot || typeof taskId !== 'string' || (program !== 'pi' && program !== 'shell')) {
      throw new Error('Invalid terminal request.');
    }
    const generation = terminalGeneration;
    const id = await server.terminal.attach({ root: activeRoot, taskId, program, size: terminalSize(size) });
    if (owner.isDestroyed() || generation !== terminalGeneration) {
      server.terminal.detach(id);
      throw new Error('The terminal view was closed.');
    }
    return id;
  });
  ipcMain.handle(channels.readTerminal, (event, id: unknown) => {
    requireApplicationWindow(event);
    return server.terminal.read(attachmentId(id));
  });
  ipcMain.handle(channels.previewPiResponse, (event, id: unknown, href: unknown) => {
    requireApplicationWindow(event);
    const ref = typeof href === 'string' && parsePiResponseLink(href);
    if (!ref) throw new Error('Invalid Pi response link.');
    return server.previewPiResponse(attachmentId(id), ref);
  });
  for (const [channel, deliver] of [[channels.insertPiDraft, server.insertPiDraft], [channels.appendPiDraft, server.appendPiDraft]] as const) {
    ipcMain.handle(channel, (event, root: unknown, taskId: unknown, text: unknown) => {
      requireApplicationWindow(event);
      if (!activeRoot || root !== activeRoot || typeof taskId !== 'string' || typeof text !== 'string' || text.length > 48 * 1024) {
        throw new Error('Invalid Pi text request.');
      }
      return deliver(activeRoot, taskId, text);
    });
  }
  ipcMain.handle(channels.writeTerminal, (event, id: unknown, text: unknown) => {
    requireApplicationWindow(event);
    if (typeof text !== 'string' || text.length > 65_536) throw new Error('Invalid terminal input.');
    server.terminal.write(attachmentId(id), text);
  });
  ipcMain.handle(channels.resizeTerminal, (event, id: unknown, size: unknown) => {
    requireApplicationWindow(event);
    server.terminal.resize(attachmentId(id), terminalSize(size));
  });
  ipcMain.handle(channels.detachTerminal, (event, id: unknown) => {
    requireApplicationWindow(event);
    server.terminal.detach(attachmentId(id));
  });
  ipcMain.handle(channels.endTerminal, (event, id: unknown) => {
    requireApplicationWindow(event);
    return server.terminal.end(attachmentId(id));
  });
  ipcMain.handle(channels.repositoryStatus, (event, root: unknown) => {
    requireApplicationWindow(event);
    if (!activeRoot || root !== activeRoot) throw new Error('Invalid workspace selection.');
    return server.repositories.status(activeRoot);
  });
  ipcMain.handle(channels.repositoryRefresh, (event, root: unknown) => {
    requireApplicationWindow(event);
    if (!activeRoot || root !== activeRoot) throw new Error('Invalid workspace selection.');
    return server.repositories.refresh(activeRoot);
  });
  server.repositories.onChanged((status) => {
    if (activeRoot === status.root && window && !window.isDestroyed() && window.webContents.getURL() === rendererUrl) {
      window.webContents.send(channels.repositoryChanged, status);
    }
  });
  ipcMain.handle(channels.performanceSample, (event) => {
    requireApplicationWindow(event);
    return samplePerformance(activeRoot ? server.getAgentPids(activeRoot) : []);
  });
  ipcMain.handle(channels.workspaceSettings, (event, root: unknown) => {
    requireApplicationWindow(event);
    if (!activeRoot || root !== activeRoot) throw new Error('Invalid workspace selection.');
    return server.getWorkspaceSettings(activeRoot);
  });
  ipcMain.handle(channels.agentActivity, (event, root: unknown) => {
    requireApplicationWindow(event);
    if (!activeRoot || activeRoot !== root) throw new Error('Invalid workspace selection.');
    return server.getAgentActivity(activeRoot);
  });
  const notifications = new Set<Notification>();
  server.onTurnCompleted(({ root, taskId }) => {
    if (activeRoot !== root || !Notification.isSupported()) return;
    const notification = new Notification({ title: 'Pi finished its turn', body: taskId, silent: false, ...(process.platform === 'darwin' ? { sound: 'Glass' } : {}) });
    notifications.add(notification);
    notification.on('click', () => {
      if (window && !window.isDestroyed()) { window.show(); window.focus(); }
      else void openWindow().catch(reportStartupError);
      notifications.delete(notification);
    });
    notification.on('close', () => { notifications.delete(notification); });
    notification.on('failed', () => { notifications.delete(notification); });
    notification.show();
  });
  server.onAgentActivityChanged((root) => {
    if (activeRoot === root && window && !window.isDestroyed() && window.webContents.getURL() === rendererUrl) {
      window.webContents.send(channels.agentActivityChanged);
    }
  });
  app.on('will-quit', (event) => {
    if (tabWrites > 0) {
      event.preventDefault();
      void tabs.flush().then(() => app.quit());
      return;
    }
    detachTerminalViews();
    server.terminal.stopObservers();
    stopWatchingSettings?.();
    server.repositories.stop();
  });
  app.on('activate', () => {
    if (!window) void openWindow().catch(reportStartupError);
  });
  await openWindow();
}).catch(reportStartupError);

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
