import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from '../backend/server';
import { channels } from '../shared/desktop-api';
import type { TerminalSize, WorkspaceCatalog } from '../shared/desktop-api';
import { createLastWorkspaceStore } from './last-workspace';
import questionExtension from '../backend/terminal/pi-question-status.ts?asset';

const server = createServer(undefined, { profile: app.getPath('userData'), questionExtension });
const rendererFile = join(__dirname, '../renderer/index.html');
const devUrl = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined;
const rendererUrl = devUrl ? new URL(devUrl).href : pathToFileURL(rendererFile).href;
let window: BrowserWindow | null = null;
let activeRoot: string | undefined;
let choosing = false;
let restoring: Promise<WorkspaceCatalog | null> | undefined;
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
    ...(process.platform === 'darwin' ? {
      titleBarStyle: 'hiddenInset' as const,
      trafficLightPosition: { x: 14, y: 13 },
    } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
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
  const lastWorkspace = createLastWorkspaceStore(join(app.getPath('userData'), 'last-workspace.json'));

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
      const catalog = await server.listTasks(root);
      if (owner.isDestroyed()) return null;
      activeRoot = catalog.root;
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
      const catalog = await server.listTasks(choice.filePaths[0]);
      if (owner.isDestroyed()) return null;
      await lastWorkspace.save(catalog.root);
      if (owner.isDestroyed()) return null;
      if (activeRoot !== catalog.root) detachTerminalViews();
      activeRoot = catalog.root;
      return catalog;
    } finally {
      choosing = false;
    }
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
  ipcMain.handle(channels.agentActivity, (event, root: unknown) => {
    requireApplicationWindow(event);
    if (!activeRoot || activeRoot !== root) throw new Error('Invalid workspace selection.');
    return server.getAgentActivity(activeRoot);
  });
  server.onAgentActivityChanged((root) => {
    if (activeRoot === root && window && !window.isDestroyed() && window.webContents.getURL() === rendererUrl) {
      window.webContents.send(channels.agentActivityChanged);
    }
  });
  app.on('will-quit', () => {
    detachTerminalViews();
    server.terminal.stopObservers();
  });
  app.on('activate', () => {
    if (!window) void openWindow().catch(reportStartupError);
  });
  await openWindow();
}).catch(reportStartupError);

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
