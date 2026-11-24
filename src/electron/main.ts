import { webUrl } from '../shared/web-url';
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, net, Notification, safeStorage, shell } from 'electron';
import type { IpcMainInvokeEvent, MenuItemConstructorOptions } from 'electron';
import { readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from '../backend/server';
import { channels, isPiTarget, isTerminalContext, isTerminalKey, isTerminalTarget, parsePiResponseLink } from '../shared/desktop-api';
import { isMcpAppId } from '../shared/mcp-app';
import type { OpenedWorkspace, TabMenuAction, TerminalSize, WorkspaceCatalog } from '../shared/desktop-api';
import { createOpenTabsStore } from './open-tabs';
import { samplePerformance } from './performance';
import { createLastWorkspaceStore } from './last-workspace';
import { installPiExtensions } from './pi-extensions';
import { startAppRestartEndpoint } from './app-restart';
import { readWindowState, saveWindowState } from './window-state';
import { createJiraCredentialStore } from './jira-credentials';
import { installApplicationMenu } from './application-menu';

const hiddenTestWindow = !app.isPackaged && process.argv.includes('--workspace-hidden-test-window');
if (hiddenTestWindow && process.platform === 'darwin') app.setActivationPolicy('prohibited');

let server: ReturnType<typeof createServer>;
const rendererFile = join(__dirname, '../renderer/index.html');
const devUrl = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined;
const rendererUrl = devUrl ? new URL(devUrl).href : pathToFileURL(rendererFile).href;
let window: BrowserWindow | null = null;
let activeRoot: string | undefined;
let rendererReady = false;
let settingsRequested = false;

function deliverSettingsRequest() {
  if (!settingsRequested || !rendererReady || !window || window.isDestroyed()) return;
  settingsRequested = false;
  window.webContents.send(channels.openSettings);
}

function requestSettings() {
  settingsRequested = true;
  if (!window) void openWindow().catch(reportStartupError);
  else {
    if (!hiddenTestWindow) { window.show(); window.focus(); }
    deliverSettingsRequest();
  }
}

function activateWorkspace(root: string) {
  if (activeRoot === root) return;
  detachTerminalViews();
  activeRoot = root;
  server.activateWorkspace(root);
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
  if (window) return;
  const stateFile = join(app.getPath('userData'), 'window-state.json');
  const saved = readWindowState(stateFile);
  const next = new BrowserWindow({
    title: 'The Workspace',
    ...(saved?.bounds ?? { width: 1100, height: 750 }),
    show: false,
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
  next.on('close', () => saveWindowState(stateFile, next));
  next.on('closed', () => {
    if (window !== next) return;
    detachTerminalViews();
    window = null;
    rendererReady = false;
  });
  next.webContents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
    // An embedded MCP App navigates its own frames without reloading Workspace.
    if (window !== next || !isMainFrame || isSameDocument) return;
    rendererReady = false;
    detachTerminalViews();
  });
  next.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  next.webContents.on('will-navigate', (event) => event.preventDefault());
  if (devUrl) await next.loadURL(rendererUrl);
  else await next.loadFile(rendererFile);
  if (next.isDestroyed() || hiddenTestWindow) return;
  if (saved?.mode === 'maximized') next.maximize();
  next.show();
  if (saved?.mode === 'fullscreen') next.setFullScreen(true);
}

function reportStartupError(error: unknown): void {
  console.error('The Workspace failed to start:', error);
  app.exit(1);
}

async function readTerminalProfileId(profile: string): Promise<string | undefined> {
  const file = join(profile, 'terminal-profile-id.json');
  try {
    const id: unknown = JSON.parse(await readFile(file, 'utf8'));
    if (typeof id !== 'string' || !isAbsolute(id) || id.includes('\0')) throw new Error('Invalid terminal profile identity.');
    return id;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error('Could not load the saved terminal identity:', error);
  }
}

app.whenReady().then(async () => {
  const profile = app.getPath('userData');
  const terminalProfileId = await readTerminalProfileId(profile);
  const piExtensions = await installPiExtensions(profile);
  const stopAppRestart = !devUrl ? await startAppRestartEndpoint(profile, async (reason) => {
    const current = window;
    if (!current || current.isDestroyed()) return false;
    const { response } = await dialog.showMessageBox(current, {
      type: 'question', title: 'The Workspace', message: 'Restart The Workspace?',
      detail: `${reason ? `${reason}\n\n` : ''}Pi and Shell sessions will keep running. The app will return to the selected tab.`,
      buttons: ['Cancel', 'Restart'], cancelId: 0, defaultId: 0,
    });
    return response === 1;
  }, () => { app.relaunch(); app.quit(); }).catch((error) => {
    console.error('Could not enable app_restart:', error);
    return undefined;
  }) : undefined;
  const jira = createJiraCredentialStore(profile, {
    available: async () => process.platform === 'darwin' && await safeStorage.isAsyncEncryptionAvailable(),
    encrypt: value => safeStorage.encryptStringAsync(value),
    decrypt: async value => (await safeStorage.decryptStringAsync(value)).result,
  });
  server = createServer(undefined, { profile, terminalProfileId, readJiraCredentials: jira.readCredentials,
    jiraRequest: (input, init) => net.fetch(input, init), ...piExtensions });
  const lastWorkspace = createLastWorkspaceStore(join(profile, 'last-workspace.json'));
  const tabs = createOpenTabsStore();
  let tabWrites = 0;

  async function withOpenTabs(catalog: WorkspaceCatalog): Promise<OpenedWorkspace> {
    try { return { ...catalog, ...await tabs.load(catalog.root) }; }
    catch (error) {
      console.error('Could not load workspace tabs:', error);
      return { ...catalog, openTabs: [], selectedTab: null, tabsWarning: 'Could not restore saved tabs.' };
    }
  }

  ipcMain.handle(channels.backendStatus, (event) => {
    requireApplicationWindow(event);
    // The renderer subscribes to menu events before requesting its initial status.
    rendererReady = true;
    deliverSettingsRequest();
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
  ipcMain.handle(channels.saveOpenTabs, async (event, root: unknown, entries: unknown, selectedTab: unknown) => {
    requireApplicationWindow(event);
    if (!activeRoot || root !== activeRoot) throw new Error('Invalid workspace selection.');
    tabWrites++;
    try { await tabs.save(activeRoot, entries, selectedTab); }
    finally { tabWrites--; }
  });
  ipcMain.handle(channels.tabMenu, (event, root: unknown, x: unknown, y: unknown, canDetach: unknown, attachment: unknown) => {
    const owner = requireApplicationWindow(event);
    if (!activeRoot || root !== activeRoot || typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)
      || typeof canDetach !== 'boolean' || (attachment !== undefined && !isTerminalKey(attachment))) {
      throw new Error('Invalid tab menu request.');
    }
    return new Promise<TabMenuAction | null>((resolve) => {
      const items: MenuItemConstructorOptions[] = [{
        label: 'Rename Tab…', icon: process.platform === 'darwin' ? nativeImage.createMenuSymbol('pencil') : undefined,
        click: () => resolve('rename'),
      }];
      const livePiReference = () => attachment && root === activeRoot ? server.terminal.livePiReference(root, attachment) : undefined;
      if (livePiReference()) items.push({
        label: 'Copy Pi Session Reference', icon: process.platform === 'darwin' ? nativeImage.createMenuSymbol('doc.on.doc') : undefined,
        click: () => {
          const ref = livePiReference();
          if (ref) clipboard.writeText(`Pi session: Herdr terminal ${ref.address} (core ID: ${ref.coreId})`);
          resolve(null);
        },
      });
      if (canDetach) items.push({ type: 'separator' }, {
        label: 'Detach Session', icon: process.platform === 'darwin' ? nativeImage.createMenuSymbol('powerplug') : undefined,
        click: () => resolve('detach'),
      });
      const menu = Menu.buildFromTemplate(items);
      const [width, height] = owner.getContentSize();
      const zoom = owner.webContents.getZoomFactor();
      menu.popup({ window: owner, x: Math.min(width - 1, Math.max(0, Math.round(x * zoom))),
        y: Math.min(height - 1, Math.max(0, Math.round(y * zoom))), callback: () => resolve(null) });
    });
  });
  ipcMain.handle(channels.listTasks, (event, root: unknown) => {
    requireApplicationWindow(event);
    if (!activeRoot || root !== activeRoot) throw new Error('Invalid workspace selection.');
    return server.listTasks(activeRoot);
  });
  server.onTasksChanged((change) => {
    if (activeRoot === change.root && window && !window.isDestroyed() && window.webContents.getURL() === rendererUrl) {
      window.webContents.send(channels.tasksChanged, change);
    }
  });
  ipcMain.handle(channels.listFiles, (event, root: unknown, taskId: unknown, path: unknown) => {
    requireApplicationWindow(event);
    if (!activeRoot || root !== activeRoot || (taskId !== null && typeof taskId !== 'string') || (path !== null && typeof path !== 'string')) {
      throw new Error('Invalid file browser request.');
    }
    return server.listFiles(activeRoot, taskId, path);
  });
  ipcMain.handle(channels.fileVersion, (event, root: unknown, path: unknown) => {
    requireApplicationWindow(event);
    if (!activeRoot || root !== activeRoot || typeof path !== 'string') throw new Error('Invalid file preview request.');
    return server.getFileVersion(activeRoot, path);
  });
  ipcMain.handle(channels.readFile, (event, root: unknown, path: unknown) => {
    requireApplicationWindow(event);
    if (!activeRoot || root !== activeRoot || typeof path !== 'string') throw new Error('Invalid file preview request.');
    return server.readFile(activeRoot, path);
  });
  ipcMain.handle(channels.updateTag, (event, root: unknown, id: unknown, action: unknown, tag: unknown) => {
    requireApplicationWindow(event);
    if (!activeRoot || root !== activeRoot || typeof id !== 'string' || (action !== 'add' && action !== 'remove') || typeof tag !== 'string' || !tag.trim()) throw new Error('Invalid tag update.');
    return server.updateTag(activeRoot, id, action, tag);
  });
  ipcMain.handle(channels.openWebLink, (event, href: unknown) => {
    requireApplicationWindow(event);
    const url = webUrl(href);
    if (!activeRoot || !url) throw new Error('Invalid web link.');
    return shell.openExternal(url.href);
  });
  ipcMain.handle(channels.jiraSettings, (event) => {
    requireApplicationWindow(event);
    return jira.readSettings();
  });
  ipcMain.handle(channels.jiraSaveSettings, async (event, credentials: unknown) => {
    requireApplicationWindow(event);
    const settings = await jira.save(credentials);
    server.restartJiraSync();
    return settings;
  });
  ipcMain.handle(channels.jiraRemoveSettings, async (event) => {
    requireApplicationWindow(event);
    await jira.remove();
    server.restartJiraSync();
  });
  ipcMain.handle(channels.jiraSyncStatus, (event, root: unknown) => {
    requireApplicationWindow(event);
    if (!activeRoot || root !== activeRoot) throw new Error('Invalid workspace selection.');
    return server.getJiraSyncStatus(activeRoot);
  });
  ipcMain.handle(channels.jiraRefresh, (event, root: unknown) => {
    requireApplicationWindow(event);
    if (!activeRoot || root !== activeRoot) throw new Error('Invalid workspace selection.');
    return server.refreshJiraSync(activeRoot);
  });
  server.onJiraSyncUpdate((update) => {
    if (activeRoot === update.root && window && !window.isDestroyed() && window.webContents.getURL() === rendererUrl) {
      window.webContents.send(channels.jiraSyncUpdate, update);
    }
  });
  ipcMain.handle(channels.readTask, (event, root: unknown, id: unknown) => {
    requireApplicationWindow(event);
    if (!activeRoot || root !== activeRoot || typeof id !== 'string') throw new Error('Invalid task or workspace selection.');
    return server.readTask(activeRoot, id);
  });
  ipcMain.handle(channels.subagents, (event, root: unknown, taskId: unknown) => {
    requireApplicationWindow(event);
    if (!activeRoot || root !== activeRoot || typeof taskId !== 'string') throw new Error('Invalid task or workspace selection.');
    return server.listSubagents(activeRoot, taskId);
  });
  ipcMain.handle(channels.attachTerminal, async (event, root: unknown, context: unknown, target: unknown, size: unknown) => {
    const owner = requireApplicationWindow(event);
    if (!activeRoot || root !== activeRoot || !isTerminalContext(context) || !isTerminalTarget(target)) {
      throw new Error('Invalid terminal request.');
    }
    const generation = terminalGeneration;
    const id = await server.terminal.attach({ root: activeRoot, context, target, size: terminalSize(size) });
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
  ipcMain.handle(channels.getPiViewState, (event, attachment: unknown) => {
    requireApplicationWindow(event);
    return server.getPiViewState(attachmentId(attachment));
  });
  ipcMain.handle(channels.closePiMcpApp, (event, attachment: unknown, id: unknown) => {
    requireApplicationWindow(event);
    if (!isMcpAppId(id)) throw new Error('Invalid MCP App.');
    return server.closePiMcpApp(attachmentId(attachment), id);
  });
  for (const [channel, deliver] of [[channels.insertPiDraft, server.insertPiDraft], [channels.appendPiDraft, server.appendPiDraft]] as const) {
    ipcMain.handle(channel, (event, root: unknown, taskId: unknown, text: unknown, target: unknown) => {
      requireApplicationWindow(event);
      if (!activeRoot || root !== activeRoot || typeof taskId !== 'string' || typeof text !== 'string' || text.length > 48 * 1024
        || (target !== undefined && !isPiTarget(target))) {
        throw new Error('Invalid Pi text request.');
      }
      return deliver(activeRoot, taskId, text, target);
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
    return samplePerformance(activeRoot ? server.getAgentProcesses(activeRoot) : []);
  });
  server.onWorkspaceSettingsChanged((root) => {
    if (activeRoot === root && window && !window.isDestroyed() && window.webContents.getURL() === rendererUrl) {
      window.webContents.send(channels.workspaceSettingsChanged);
    }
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
  server.onSubagentsChanged((root) => {
    if (activeRoot === root && window && !window.isDestroyed() && window.webContents.getURL() === rendererUrl) {
      window.webContents.send(channels.subagentsChanged);
    }
  });
  app.on('will-quit', (event) => {
    if (tabWrites > 0) {
      event.preventDefault();
      void tabs.flush().then(() => app.quit());
      return;
    }
    stopAppRestart?.();
    detachTerminalViews();
    server.deactivateWorkspace();
  });
  app.on('activate', () => {
    if (!window) void openWindow().catch(reportStartupError);
  });
  installApplicationMenu(requestSettings);
  await openWindow();
}).catch(reportStartupError);

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
