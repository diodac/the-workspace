import { installGitViewer, viewerOrigin } from './git-viewer';
import { webUrl } from '../shared/web-url';
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, net, Notification, powerMonitor, safeStorage, shell, WebContentsView } from 'electron';
import type { IpcMainInvokeEvent, MenuItemConstructorOptions } from 'electron';
import { rmSync } from 'node:fs';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkHerdrInstallation, createServer } from '../backend/server';
import { channels, isAppTheme, isPiTarget, isTerminalContext, isTerminalKey, isTerminalTarget } from '../shared/desktop-api';
import { isPiLinkId, isTaskId, livePiLink, parsePiNavigationLink, parsePiResponseLink } from '../shared/workspace-links';
import { isMcpAppId } from '../shared/mcp-app';
import { canvasPathError, isCanvasPath } from '../shared/canvas.mts';
import { alertPresentation, type PiAlertsUpdate } from '../shared/pi-alerts';
import type { ApplicationMenuCommand, ApplicationMenuState, OpenedWorkspace, TabMenuAction, TerminalColors, TerminalSize, WorkspaceCatalog } from '../shared/desktop-api';
import { createOpenTabsStore } from './open-tabs';
import { samplePerformance } from './performance';
import { createLastWorkspaceStore } from './last-workspace';
import { installPiExtensions } from './pi-extensions';
import { hasDevRestartSupervisor, requestDevRestart, startAppRestartEndpoint } from './app-restart';
import { readWindowState, saveWindowState } from './window-state';
import { createJiraCredentialStore } from './jira-credentials';
import { piRecommendations } from '../../tools/pi-recommendations.mjs';
import { installApplicationMenu, updateApplicationMenu } from './application-menu';
import { createBrowserViews, readBrowserRequest } from './browser-views';
import browserGuestLinkPreload from './browser-guest-link-preload.cjs?asset';
import { createBrowserHistoryStore, readBrowserHistoryRoot } from './browser-history';
import { browserProfile } from './browser-profile';
import { createCriticalSoundPlayer, macCriticalSound, macTurnCompletionSound, playTurnCompletionSound } from './alert-sound';
import { createTurnCompletionPreferences } from './turn-completion-preferences';
import { createCanvasViews } from './canvas-views';
import { createHtmlPreviewViews } from './html-preview-views';
import { createCanvasCapture } from './canvas-capture';
import { installMcpAppLinkGestures } from './mcp-app-links';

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
const browserHistory = createBrowserHistoryStore(join(app.getPath('userData'), 'browser-history'));
const canvas = createCanvasViews();
const htmlPreview = createHtmlPreviewViews();
const browser = createBrowserViews({
  View: WebContentsView,
  profile: browserProfile,
  // Recheck the guest input, isolated-world and frame ordering on upgrade.
  guestLinkPreload: process.versions.electron === '45.4.1' ? browserGuestLinkPreload : undefined,
  // Re-audit the native child creation and navigation order before bumping this version.
  nativePopups: process.versions.electron === '45.4.1',
  openExternal: (url) => shell.openExternal(url),
  offerLink: (owner, openUnshared) => Menu.buildFromTemplate([
    { label: 'Open link in Browser (unshared)', click: openUnshared },
  ]).popup({ window: owner }),
  history: browserHistory,
  historyChanged(root) {
    if (root === activeRoot && window && !window.isDestroyed()) window.webContents.send(channels.browserHistoryChanged, root);
  },
  resolvePi: (scope, attachment) => server.terminal.browserChannelForAttachment(scope, attachment),
  validatePi: (identity, coreMismatch) => server.terminal.isBrowserLaunchLive(identity, coreMismatch),
  watchPiEnd: (endpoint, ended) => server.terminal.watchBrowserTerminalEnd(endpoint, ended),
  publish(owner, state) {
    if (window === owner && !owner.isDestroyed()) owner.webContents.send(channels.browserChanged, state);
  },
  publishFind(owner, event) {
    if (window === owner && !owner.isDestroyed() && rendererReady) owner.webContents.send(channels.browserFind, event);
  },
  requestOpen(owner, request) {
    if (window !== owner || owner.isDestroyed() || !rendererReady || activeRoot !== request.root) throw new Error('Workspace is not ready.');
    owner.webContents.send(channels.browserOpenRequest, request);
  },
  async approveOrigin(owner, origin, signal) {
    const { response } = await dialog.showMessageBox(owner, {
      type: 'question', title: 'Workspace Browser', message: `Allow Pi to use ${origin}?`,
      detail: 'Pi can read and interact with pages on this origin in this Browser card. You can stop sharing at any time.',
      buttons: ['Cancel', 'Allow'], cancelId: 0, defaultId: 0, signal,
    });
    return response === 1;
  },
});

function registerBrowserLaunches(owner: BrowserWindow, root: string) {
  if (!rendererReady || window !== owner || activeRoot !== root || owner.isDestroyed() || owner.webContents.getURL() !== rendererUrl) return;
  for (const { context, endpoint } of server.terminal.browserLaunches(root)) browser.registerPi(owner, context, endpoint);
}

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

function runMenuCommand(command: ApplicationMenuCommand) {
  if (rendererReady && window && !window.isDestroyed()) window.webContents.send(channels.applicationMenuCommand, command);
}

let browserResetRequested = false;
async function requestBrowserReset() {
  const owner = window;
  const root = activeRoot;
  if (!owner || owner.isDestroyed() || browserResetRequested) return;
  if (!root) {
    await dialog.showMessageBox(owner, { message: 'Open a workspace before clearing browsing data.' });
    return;
  }
  const generation = terminalGeneration;
  browserResetRequested = true;
  try {
    const { response } = await dialog.showMessageBox(owner, {
      type: 'warning', title: 'Workspace Browser', message: 'Clear browsing data for this workspace?',
      detail: 'This clears Browser history, cookies and site data, signs you out, and revokes Pi access. Browser tabs and their saved addresses stay in place.',
      buttons: ['Cancel', 'Clear data'], cancelId: 0, defaultId: 0,
    });
    if (response !== 1 || owner.isDestroyed() || window !== owner || activeRoot !== root || terminalGeneration !== generation) return;
    await browser.clearData(root);
  } catch (error) {
    console.error('Could not clear browser data:', error);
    if (!owner.isDestroyed()) await dialog.showMessageBox(owner, { type: 'error', message: 'Could not clear browsing data.' });
  } finally { browserResetRequested = false; }
}

function activateWorkspace(root: string) {
  if (activeRoot === root) return;
  resetWindowViews();
  activeRoot = root;
  server.activateWorkspace(root);
}
let choosing = false;
let restoring: Promise<OpenedWorkspace | null> | undefined;
let terminalGeneration = 0;
const historyExports = new Set<string>();

function resetWindowViews(): void {
  terminalGeneration++;
  browser.resetViews();
  canvas.reset();
  htmlPreview.reset();
  server.terminal.detachAll();
}

function terminalSize(input: unknown): TerminalSize {
  const { cols, rows } = (input ?? {}) as Partial<TerminalSize>;
  if (typeof cols !== 'number' || typeof rows !== 'number' || !Number.isInteger(cols) || !Number.isInteger(rows) || cols < 2 || rows < 2 || cols > 1000 || rows > 1000) {
    throw new Error('Invalid terminal dimensions.');
  }
  return { cols, rows };
}

function terminalColors(input: unknown): TerminalColors {
  const { foreground, background, cursor } = (input ?? {}) as Partial<TerminalColors>;
  const isColor = (value: unknown): value is string => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
  if (!isColor(foreground) || !isColor(background) || !isColor(cursor)) throw new Error('Invalid terminal colors.');
  return { foreground, background, cursor };
}

function attachmentId(input: unknown): string {
  if (typeof input !== 'string' || input.length !== 36) throw new Error('Invalid terminal attachment.');
  return input;
}

function historyRef(input: unknown) {
  const { attachment, sessionId } = (input ?? {}) as { attachment?: unknown; sessionId?: unknown };
  if (!isPiLinkId(sessionId)) throw new Error('Invalid Pi session ID.');
  return { attachment: attachmentId(attachment), sessionId };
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
  next.on('close', () => {
    browser.suspendPopups(next, true);
    saveWindowState(stateFile, next);
  });
  next.on('blur', () => browser.suspendPopups(next, false));
  const hideSurfaces = () => { canvas.hide(next); htmlPreview.hide(next); browser.suspendPopups(next, true); };
  next.on('hide', hideSurfaces);
  next.on('minimize', hideSurfaces);
  next.on('resize', () => browser.resizePopupSurfaces(next));
  next.on('show', () => browser.suspendPopups(next, true));
  next.on('restore', () => browser.suspendPopups(next, true));
  next.on('closed', () => {
    if (window !== next) return;
    resetWindowViews();
    browser.forgetOwner(next);
    window = null;
    rendererReady = false;
    updateApplicationMenu();
  });
  const retireRenderer = () => {
    if (window !== next) return;
    rendererReady = false;
    updateApplicationMenu();
    resetWindowViews();
  };
  // The old document still places native views during a provisional load, and
  // stays active if it is cancelled. Only a main-frame document commit replaces it.
  next.webContents.on('did-navigate', retireRenderer);
  next.webContents.on('render-process-gone', retireRenderer);
  next.webContents.on('will-frame-navigate', event => {
    if (event.frame?.url.startsWith(viewerOrigin + '/')) event.preventDefault();
  });
  const consumeMcpAppLinkGesture = installMcpAppLinkGestures(next);
  next.webContents.ipc.handle(channels.openMcpAppLink, async (event, source: unknown, href: unknown, modified: unknown, bounds: unknown) => {
    requireApplicationWindow(event);
    const url = webUrl(href);
    if (!rendererReady || !activeRoot || !url || typeof modified !== 'boolean') return false;
    const target = consumeMcpAppLinkGesture(source, bounds, modified);
    if (target === 'browser') return 'browser';
    if (target !== 'external') return false;
    await shell.openExternal(url.href);
    return 'external';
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

const herdrInstallGuide = 'https://github.com/herdrdev/herdr-core#install';

async function requireHerdr(): Promise<boolean> {
  // UI fixtures that do not exercise terminals intentionally have no Herdr installation.
  if (hiddenTestWindow && !process.argv.includes('--workspace-test-check-herdr')) return true;
  for (;;) {
    const installation = await checkHerdrInstallation();
    if (installation === 'ready') return true;
    const { response } = await dialog.showMessageBox({
      type: 'warning', title: 'The Workspace', message: 'The Workspace requires Herdr Core',
      detail: `${installation === 'missing' ? 'The Herdr Core command (hc) was not found.' : 'The command found for hc could not report a Herdr Core version.'}\n\nInstall or update Herdr Core, then choose Check Again. For a custom install, relaunch The Workspace with WORKSPACE_HC_BIN set to the full path to hc.`,
      buttons: ['Installation Guide', 'Check Again', 'Quit'], defaultId: 1, cancelId: 2,
    });
    if (response === 2) return false;
    if (response === 0) await shell.openExternal(herdrInstallGuide).catch(error => console.error('Could not open the Herdr Core installation guide:', error));
  }
}

app.whenReady().then(async () => {
  if (!await requireHerdr()) { app.quit(); return; }
  installGitViewer();
  const profile = app.getPath('userData');
  const terminalProfileId = await readTerminalProfileId(profile);
  const piExtensions = await installPiExtensions(profile);
  const stopAppRestart = !devUrl || hasDevRestartSupervisor() ? await startAppRestartEndpoint(profile, async (reason) => {
    const current = window;
    if (!current || current.isDestroyed()) return false;
    const { response } = await dialog.showMessageBox(current, {
      type: 'question', title: 'The Workspace', message: 'Restart The Workspace?',
      detail: `${reason ? `${reason}\n\n` : ''}Pi and Shell sessions will keep running. The app will return to the selected tab.`,
      buttons: ['Cancel', 'Restart'], cancelId: 0, defaultId: 0,
    });
    return response === 1;
  }, async () => {
    if (devUrl) await requestDevRestart();
    else app.relaunch();
    app.quit();
  }).catch((error) => {
    console.error('Could not enable app_restart:', error);
    return undefined;
  }) : undefined;
  const jira = createJiraCredentialStore(profile, {
    available: async () => process.platform === 'darwin' && await safeStorage.isAsyncEncryptionAvailable(),
    encrypt: value => safeStorage.encryptStringAsync(value),
    decrypt: async value => (await safeStorage.decryptStringAsync(value)).result,
  });
  server = createServer(undefined, { profile, terminalProfileId, readJiraCredentials: jira.readCredentials,
    jiraRequest: (input, init) => net.fetch(input, init), piExtensions, ...createCanvasCapture(rendererUrl),
    openCanvas(request) {
      if (activeRoot !== request.root || !rendererReady || !window || window.isDestroyed() || window.webContents.getURL() !== rendererUrl) {
        throw new Error('The Workspace Canvas view is unavailable.');
      }
      window.webContents.send(channels.canvasOpenRequested, request);
    },
    onBrowserTaskScope(root, taskId, directory) {
      browser.invalidateTaskScope(root, taskId, directory);
      if (window) registerBrowserLaunches(window, root);
    },
    isWindowAttentive: () => rendererReady && !!window && !window.isDestroyed() && window.isVisible() && !window.isMinimized() && window.isFocused(),
  });
  const alertEndpoint = await server.startNotifyEndpoint().catch((error: unknown) => {
    console.error('Could not enable workspace_notify:', error);
    return undefined;
  });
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
    if (activeRoot && window) registerBrowserLaunches(window, activeRoot);
    deliverSettingsRequest();
    return server.getBackendStatus();
  });
  ipcMain.handle(channels.applicationMenuState, (event, input: unknown) => {
    requireApplicationWindow(event);
    if (!input || typeof input !== 'object') throw new Error('Invalid application menu state.');
    const { theme, showPerformance, canOpenWorkspace } = input as Partial<ApplicationMenuState>;
    if (!isAppTheme(theme) || typeof showPerformance !== 'boolean' || typeof canOpenWorkspace !== 'boolean') {
      throw new Error('Invalid application menu state.');
    }
    updateApplicationMenu({ theme, showPerformance, canOpenWorkspace });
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
  ipcMain.handle(channels.saveOpenTabs, async (event, root: unknown, entries: unknown, selectedTab: unknown, colors?: unknown) => {
    requireApplicationWindow(event);
    if (!activeRoot || root !== activeRoot) throw new Error('Invalid workspace selection.');
    tabWrites++;
    try { await tabs.save(activeRoot, entries, selectedTab, colors); }
    finally { tabWrites--; }
  });
  ipcMain.handle(channels.tabMenu, async (event, root: unknown, x: unknown, y: unknown, canDetach: unknown, attachment: unknown, canvasFiles?: unknown, screenKind?: unknown): Promise<TabMenuAction | null> => {
    const owner = requireApplicationWindow(event);
    if (!activeRoot || root !== activeRoot || typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)
      || typeof canDetach !== 'boolean' || (attachment !== undefined && !isTerminalKey(attachment))) {
      throw new Error('Invalid tab menu request.');
    }
    if (canvasFiles !== undefined && !(Array.isArray(canvasFiles) && canvasFiles.every(isCanvasPath))) throw new Error('Invalid canvas menu.');
    if (screenKind !== undefined && ((screenKind !== 'dashboard' && screenKind !== 'task' && screenKind !== 'general')
      || canDetach || attachment !== undefined || canvasFiles !== undefined)) throw new Error('Invalid screen tab menu.');
    const livePiReference = () => attachment && root === activeRoot ? server.terminal.livePiReference(root, attachment) : undefined;
    const action = await new Promise<TabMenuAction | 'open-pi-history' | null>((resolve) => {
      const items: MenuItemConstructorOptions[] = [];
      if (!screenKind || screenKind === 'general') items.push({
        label: 'Rename Tab…', icon: process.platform === 'darwin' ? nativeImage.createMenuSymbol('pencil') : undefined,
        click: () => resolve('rename'),
      });
      items.push({
        label: 'Set Tab Color…', icon: process.platform === 'darwin' ? nativeImage.createMenuSymbol('paintpalette') : undefined,
        click: () => resolve('set-color'),
      });
      if (Array.isArray(canvasFiles)) items.unshift({
        label: 'Choose Canvas', enabled: canvasFiles.length > 0,
        submenu: canvasFiles.map(file => ({ label: file, click: () => resolve({ kind: 'choose-canvas', file }) })),
      }, { label: 'New Canvas…', click: () => resolve('new-canvas') }, { type: 'separator' });
      if (livePiReference()) items.push({
        label: 'Open Conversation History', icon: process.platform === 'darwin' ? nativeImage.createMenuSymbol('clock.arrow.circlepath') : undefined,
        click: () => resolve('open-pi-history'),
      }, {
        label: 'Copy Pi Session Reference', icon: process.platform === 'darwin' ? nativeImage.createMenuSymbol('doc.on.doc') : undefined,
        click: () => {
          const ref = livePiReference();
          if (ref) clipboard.writeText(livePiLink(ref));
          resolve(null);
        },
      });
      if (canDetach) {
        items.push({ type: 'separator' });
        if (typeof attachment === 'string' && server.terminal.canRestartPi(root, attachment)) items.push({
          label: 'Restart Pi…', icon: process.platform === 'darwin' ? nativeImage.createMenuSymbol('arrow.clockwise') : undefined,
          click: () => resolve('restart-pi'),
        });
        items.push({
          label: 'Detach Session', icon: process.platform === 'darwin' ? nativeImage.createMenuSymbol('powerplug') : undefined,
          click: () => resolve('detach'),
        });
      }
      const menu = Menu.buildFromTemplate(items);
      const [width, height] = owner.getContentSize();
      const zoom = owner.webContents.getZoomFactor();
      menu.popup({ window: owner, x: Math.min(width - 1, Math.max(0, Math.round(x * zoom))),
        y: Math.min(height - 1, Math.max(0, Math.round(y * zoom))), callback: () => resolve(null) });
    });
    if (action === 'restart-pi') {
      if (typeof attachment !== 'string' || root !== activeRoot || owner.isDestroyed()) return null;
      try {
        const restarted = await server.terminal.restartPi(activeRoot, attachment, async (legacyTermination) => {
          if (root !== activeRoot || owner.isDestroyed()) return false;
          const { response } = await dialog.showMessageBox(owner, {
            type: legacyTermination ? 'warning' : 'question',
            message: legacyTermination ? 'Restart Pi using its saved conversation?' : 'Restart Pi?',
            detail: legacyTermination
              ? 'The saved conversation was verified, but this older integration cannot check the editor or close Pi normally. Restart Anyway stops this process. Any unsent draft will be lost.'
              : 'Start a new Pi process in this tab using the installed version and the same saved conversation. Terminal scrollback and active Browser sharing do not carry over.',
            buttons: ['Cancel', legacyTermination ? 'Restart Anyway' : 'Restart Pi'], defaultId: 0, cancelId: 0,
          });
          return response === 1 && root === activeRoot && !owner.isDestroyed();
        });
        return restarted ? 'restart-pi' : null;
      } catch (error) {
        if (!owner.isDestroyed() && root === activeRoot) await dialog.showMessageBox(owner, {
          type: 'warning', message: 'Could not restart Pi',
          detail: error instanceof Error ? error.message : 'Check the Pi terminal before retrying.',
        });
        return null;
      }
    }
    if (action !== 'open-pi-history') return action;
    if (!attachment || !livePiReference()) return null;
    const view = await server.getPiViewState(attachment).catch(() => undefined);
    if (!livePiReference() || owner.isDestroyed()) return null;
    if (view?.sessionId) return { kind: 'open-pi-history', ref: { attachment, sessionId: view.sessionId } };
    await dialog.showMessageBox(owner, {
      message: 'Conversation history is unavailable in this Pi session.',
      detail: 'Run /reload in the Pi terminal and try again.',
    });
    return null;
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
  server.onCanvasChanged((change) => {
    if (activeRoot === change.root && window && !window.isDestroyed() && window.webContents.getURL() === rendererUrl) {
      window.webContents.send(channels.canvasChanged, change);
    }
  });
  ipcMain.handle(channels.gitChanges, (event, root, task) => {
    requireApplicationWindow(event);
    if (!activeRoot || activeRoot !== root || typeof task !== 'string') throw new Error('Invalid Git scope.');
    return server.gitChanges(activeRoot, task);
  });
  ipcMain.handle(channels.gitPatch, (event, root, task, request) => {
    requireApplicationWindow(event);
    if (!activeRoot || activeRoot !== root || typeof task !== 'string' || typeof request?.repo !== 'string' || typeof request.path !== 'string' || !['working', 'index'].includes(request.side)) throw new Error('Invalid Git patch request.');
    return server.gitPatch(activeRoot, task, request);
  });
  ipcMain.handle(channels.listFiles, (event, root: unknown, taskId: unknown, path: unknown) => {
    requireApplicationWindow(event);
    if (!activeRoot || root !== activeRoot || (taskId !== null && typeof taskId !== 'string') || (path !== null && typeof path !== 'string')) {
      throw new Error('Invalid file browser request.');
    }
    return server.listFiles(activeRoot, taskId, path);
  });
  ipcMain.handle(channels.openWorkspaceFile, async (event, root: unknown, path: unknown) => {
    requireApplicationWindow(event);
    if (!activeRoot || root !== activeRoot || typeof path !== 'string') throw new Error('Invalid file open request.');
    const file = await server.resolveDefaultAppFile(activeRoot, path);
    requireApplicationWindow(event);
    if (root !== activeRoot) throw new Error('The active workspace changed.');
    const error = await shell.openPath(file);
    if (error) throw new Error(`Could not open the file in the default app: ${error}`);
  });
  let fileCopyInProgress = false;
  ipcMain.handle(channels.copyDroppedFiles, async (event, root: unknown, path: unknown, sources: unknown) => {
    const checkWindow = () => { requireApplicationWindow(event); };
    checkWindow();
    if (!activeRoot || root !== activeRoot || typeof path !== 'string') throw new Error('Invalid file drop request.');
    if (fileCopyInProgress) throw new Error('Another file copy is in progress.');
    fileCopyInProgress = true;
    try { return await server.copyDroppedFiles(activeRoot, path, sources, checkWindow); }
    finally { fileCopyInProgress = false; }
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
  function canvasTask(event: IpcMainInvokeEvent, root: unknown, id: unknown) {
    requireApplicationWindow(event);
    if (!activeRoot || root !== activeRoot || typeof id !== 'string' || !isTaskId(id)) throw new Error('Invalid canvas scope.');
    return { root: activeRoot, id };
  }
  ipcMain.handle(channels.listCanvases, (event, root: unknown, id: unknown) => {
    const task = canvasTask(event, root, id);
    return server.listCanvases(task.root, task.id);
  });
  ipcMain.handle(channels.readCanvas, (event, root: unknown, id: unknown, file: unknown) => {
    const task = canvasTask(event, root, id);
    if (!isCanvasPath(file)) throw new Error(canvasPathError);
    return server.readCanvas(task.root, task.id, file);
  });
  ipcMain.handle(channels.createCanvas, (event, root: unknown, id: unknown, file: unknown, example: unknown) => {
    const task = canvasTask(event, root, id);
    if (!isCanvasPath(file)) throw new Error(canvasPathError);
    if (typeof example !== 'boolean') throw new Error('Invalid canvas template.');
    return server.createCanvas(task.root, task.id, file, example);
  });
  ipcMain.handle(channels.editCanvasItem, (event, root: unknown, id: unknown, file: unknown, revision: unknown, change: unknown) => {
    const task = canvasTask(event, root, id);
    if (!isCanvasPath(file)) throw new Error(canvasPathError);
    if (typeof revision !== 'string' || !/^"[0-9a-f]{64}"$/.test(revision)) throw new Error('Invalid canvas revision.');
    return server.editCanvasItem(task.root, task.id, file, revision, change);
  });
  ipcMain.handle(channels.moveCanvasNodes, (event, root: unknown, id: unknown, file: unknown, revision: unknown, positions: unknown) => {
    const task = canvasTask(event, root, id);
    if (!isCanvasPath(file)) throw new Error(canvasPathError);
    if (typeof revision !== 'string' || !/^"[0-9a-f]{64}"$/.test(revision)) throw new Error('Invalid canvas revision.');
    return server.moveCanvasNodes(task.root, task.id, file, revision, positions);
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
  ipcMain.handle(channels.piRecommendations, async event => {
    requireApplicationWindow(event);
    try { return await piRecommendations(); }
    catch { throw new Error('Cannot read personal Pi settings.'); }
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
  ipcMain.handle(channels.subagentReplyPreview, (event, root: unknown, taskId: unknown, subagentId: unknown, ref: unknown) => {
    requireApplicationWindow(event);
    const { sessionId, entryId } = (ref ?? {}) as { sessionId?: unknown; entryId?: unknown };
    if (!activeRoot || root !== activeRoot || typeof taskId !== 'string' || !isTaskId(taskId) || !isTerminalKey(subagentId)
      || !isPiLinkId(sessionId) || !isPiLinkId(entryId)) throw new Error('Invalid subagent response.');
    return server.subagentReplyPreview(activeRoot, taskId, subagentId, { sessionId, entryId });
  });
  ipcMain.handle(channels.subagentReplies, (event, root: unknown, taskId: unknown, subagentId: unknown, ref: unknown) => {
    requireApplicationWindow(event);
    if (!activeRoot || root !== activeRoot || typeof taskId !== 'string' || !isTaskId(taskId) || !isTerminalKey(subagentId)) throw new Error('Invalid subagent.');
    if (ref === undefined) return server.subagentReplies(activeRoot, taskId, subagentId);
    const { sessionId, entryId, comment } = (ref ?? {}) as { sessionId?: unknown; entryId?: unknown; comment?: unknown };
    if (!isPiLinkId(sessionId) || !isPiLinkId(entryId) || (comment !== undefined && (typeof comment !== 'string' || comment.length > 2000))) throw new Error('Invalid subagent response.');
    return server.subagentReplies(activeRoot, taskId, subagentId, { sessionId, entryId, comment });
  });
  ipcMain.handle(channels.subagentDelegation, (event, root: unknown, taskId: unknown, subagentId: unknown, enabled: unknown) => {
    requireApplicationWindow(event);
    if (!activeRoot || root !== activeRoot || typeof taskId !== 'string' || !isTaskId(taskId) || !isTerminalKey(subagentId) || (enabled !== undefined && enabled !== 'reconnect' && typeof enabled !== 'boolean')) {
      throw new Error('Invalid subagent delegation request.');
    }
    return server.subagentDelegation(activeRoot, taskId, subagentId, enabled);
  });
  ipcMain.handle(channels.subagentForwarding, (event, root: unknown, taskId: unknown, subagentId: unknown, enabled: unknown) => {
    requireApplicationWindow(event);
    if (!activeRoot || root !== activeRoot || typeof taskId !== 'string' || !isTerminalKey(subagentId) || (enabled !== undefined && typeof enabled !== 'boolean')) {
      throw new Error('Invalid subagent forwarding request.');
    }
    return server.subagentForwarding(activeRoot, taskId, subagentId, enabled);
  });
  ipcMain.handle(channels.canvasCommand, (event, root: unknown, id: unknown, command: unknown) => {
    const owner = requireApplicationWindow(event);
    if (!rendererReady || !activeRoot || root !== activeRoot || !isTerminalKey(id)) throw new Error('Invalid Canvas scope.');
    return canvas.command(owner, id, command);
  });
  ipcMain.handle(channels.htmlPreviewCommand, (event, root: unknown, id: unknown, command: unknown) => {
    const owner = requireApplicationWindow(event);
    if (!rendererReady || !activeRoot || root !== activeRoot || !isTerminalKey(id)) throw new Error('Invalid local Browser scope.');
    return htmlPreview.command(owner, activeRoot, id, command);
  });
  ipcMain.handle(channels.browserCommand, (event, scope: unknown, command: unknown) => {
    const owner = requireApplicationWindow(event);
    return browser.command(owner, ...readBrowserRequest(activeRoot, scope, command));
  });
  ipcMain.handle(channels.confirmBrowserPlacement, (event, scope: unknown) => {
    const owner = requireApplicationWindow(event);
    return rendererReady && browser.confirmPlacement(owner, activeRoot, scope);
  });
  ipcMain.handle(channels.browserPopupCommand, (event, scope: unknown, command: unknown) => {
    const owner = requireApplicationWindow(event);
    if (!rendererReady) throw new Error('Workspace is not ready.');
    return browser.popupCommand(owner, activeRoot, scope, command);
  });
  ipcMain.handle(channels.openBrowserExternally, (event, scope: unknown, page: unknown) => {
    const owner = requireApplicationWindow(event);
    if (!rendererReady) throw new Error('Workspace is not ready.');
    return browser.openExternally(owner, activeRoot, scope, page);
  });
  ipcMain.handle(channels.browserHistory, async (event, input: unknown) => {
    requireApplicationWindow(event);
    const root = readBrowserHistoryRoot(activeRoot, input);
    const generation = terminalGeneration;
    const entries = await browserHistory.list(root).catch(() => { throw new Error('Could not read Browser history.'); });
    if (generation !== terminalGeneration) throw new Error('Invalid Browser history workspace.');
    requireApplicationWindow(event);
    return entries;
  });
  ipcMain.handle(channels.clearBrowserHistory, async (event, input: unknown) => {
    requireApplicationWindow(event);
    const root = readBrowserHistoryRoot(activeRoot, input);
    await browser.clearHistory(root).catch(() => { throw new Error('Could not clear Browser history.'); });
  });
  ipcMain.handle(channels.attachTerminal, async (event, root: unknown, context: unknown, target: unknown, size: unknown, colors: unknown) => {
    const owner = requireApplicationWindow(event);
    if (!activeRoot || root !== activeRoot || !isTerminalContext(context) || !isTerminalTarget(target)) {
      throw new Error('Invalid terminal request.');
    }
    const generation = terminalGeneration;
    const id = await server.terminal.attach({ root: activeRoot, context, target, size: terminalSize(size), colors: terminalColors(colors) });
    if (owner.isDestroyed() || generation !== terminalGeneration) {
      server.terminal.detach(id);
      throw new Error('The terminal view was closed.');
    }
    const browserAvailable = rendererReady && browser.attachPi(owner, context.kind === 'task' ? { root: activeRoot, taskId: context.id }
      : { root: activeRoot, workspaceTabId: context.id }, id);
    return { attachment: id, browserAvailable };
  });
  ipcMain.handle(channels.terminalVisibility, (event, id: unknown, visible: unknown, tabTitle: unknown) => {
    requireApplicationWindow(event);
    if (typeof visible !== 'boolean') throw new Error('Invalid terminal visibility.');
    server.terminal.setViewVisibility(attachmentId(id), visible, typeof tabTitle === 'string' ? tabTitle.trim().slice(0, 120) : undefined);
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
  ipcMain.handle(channels.resolvePiFileLink, (event, id: unknown, href: unknown) => {
    requireApplicationWindow(event);
    if (typeof href !== 'string' || href.length > 4096) throw new Error('Invalid Pi file link.');
    return server.resolvePiFileLink(attachmentId(id), href);
  });
  ipcMain.handle(channels.getPiViewState, (event, attachment: unknown) => {
    requireApplicationWindow(event);
    return server.getPiViewState(attachmentId(attachment));
  });
  ipcMain.handle(channels.readPiHistory, (event, ref: unknown) => {
    requireApplicationWindow(event);
    return server.readPiHistory(historyRef(ref));
  });
  ipcMain.handle(channels.appendPiHistoryDraft, (event, ref: unknown, text: unknown) => {
    requireApplicationWindow(event);
    if (typeof text !== 'string' || text.length > 48 * 1024) throw new Error('Invalid Pi text request.');
    return server.appendPiHistoryDraft(historyRef(ref), text);
  });
  ipcMain.handle(channels.openPiHistory, async (event, attachment: unknown, sessionId: unknown) => {
    requireApplicationWindow(event);
    const id = attachmentId(attachment);
    if (!isPiLinkId(sessionId)) throw new Error('Invalid Pi session ID.');
    const generation = terminalGeneration;
    const directory = await mkdtemp(join(tmpdir(), 'workspace-pi-history-'));
    historyExports.add(directory);
    try {
      const file = await server.exportPiHistory(id, sessionId, directory);
      if (generation !== terminalGeneration) throw new Error('The terminal view was closed.');
      const error = await shell.openPath(file);
      if (error) throw new Error(`Could not open the Pi history export: ${error}`);
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      historyExports.delete(directory);
      throw error;
    }
  });
  ipcMain.handle(channels.closePiMcpApp, (event, attachment: unknown, id: unknown) => {
    requireApplicationWindow(event);
    if (!isMcpAppId(id)) throw new Error('Invalid MCP App.');
    return server.closePiMcpApp(attachmentId(attachment), id);
  });
  ipcMain.handle(channels.getSubagentMcpApps, (event, root: unknown, taskId: unknown) => {
    requireApplicationWindow(event);
    if (!activeRoot || root !== activeRoot || typeof taskId !== 'string') throw new Error('Invalid task or workspace selection.');
    return server.getSubagentMcpApps(activeRoot, taskId);
  });
  ipcMain.handle(channels.closeSubagentMcpApp, (event, root: unknown, taskId: unknown, subagentId: unknown, id: unknown) => {
    requireApplicationWindow(event);
    if (!activeRoot || root !== activeRoot || typeof taskId !== 'string' || !isTerminalKey(subagentId) || !isMcpAppId(id)) throw new Error('Invalid subagent MCP App.');
    return server.closeSubagentMcpApp(activeRoot, taskId, subagentId, id);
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
  ipcMain.handle(channels.appendPiFileDraft, (event, root: unknown, context: unknown, ref: unknown, path: unknown) => {
    const checkWindow = () => { requireApplicationWindow(event); };
    checkWindow();
    if (!activeRoot || root !== activeRoot || !isTerminalContext(context) || typeof path !== 'string') {
      throw new Error('Invalid file attachment request.');
    }
    return server.appendPiFileDraft(activeRoot, context, historyRef(ref), path, checkWindow);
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
  ipcMain.handle(channels.updateTerminalColors, (event, id: unknown, colors: unknown) => {
    requireApplicationWindow(event);
    server.terminal.updateColors(attachmentId(id), terminalColors(colors));
  });
  ipcMain.handle(channels.detachTerminal, (event, id: unknown) => {
    requireApplicationWindow(event);
    const attachment = attachmentId(id);
    browser.detachPi(attachment);
    server.terminal.detach(attachment);
  });
  ipcMain.handle(channels.endTerminal, async (event, id: unknown) => {
    requireApplicationWindow(event);
    const attachment = attachmentId(id);
    await server.terminal.end(attachment);
    browser.endPi(attachment);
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
  const announcedReleases = new Set<string>();
  server.repositories.onChanged((status) => {
    if (!status.running && activeRoot === status.root && Notification.isSupported()) {
      for (const entry of status.entries) {
        if (entry.state !== 'update available') continue;
        const key = JSON.stringify([status.root, entry.name, entry.detail]);
        if (announcedReleases.has(key)) continue;
        announcedReleases.add(key);
        const notice = new Notification({ title: `Fork update: ${entry.detail}`, body: entry.name, silent: true });
        notifications.add(notice);
        notice.on('close', () => notifications.delete(notice));
        notice.on('failed', () => notifications.delete(notice));
        notice.show();
      }
    }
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
  ipcMain.handle(channels.taskPromptTimes, (event, root: unknown) => {
    requireApplicationWindow(event);
    if (!activeRoot || activeRoot !== root) throw new Error('Invalid workspace selection.');
    return server.getTaskPromptTimes(activeRoot);
  });
  ipcMain.handle(channels.agentActivity, (event, root: unknown) => {
    requireApplicationWindow(event);
    if (!activeRoot || activeRoot !== root) throw new Error('Invalid workspace selection.');
    return server.getAgentActivity(activeRoot);
  });
  const notifications = new Set<Notification>();
  const alertNotifications = new Map<string, Notification>();
  const playCriticalSound = createCriticalSoundPlayer();
  const turnCompletion = createTurnCompletionPreferences(join(profile, 'turn-completion.json'));
  const validateActiveRoot = (event: IpcMainInvokeEvent, root: unknown) => {
    requireApplicationWindow(event);
    if (!activeRoot || root !== activeRoot) throw new Error('Invalid workspace selection.');
    return activeRoot;
  };
  ipcMain.handle(channels.recentPiConversations, (event, root: unknown) => server.recentPiConversations(validateActiveRoot(event, root)));
  ipcMain.handle(channels.inbox, (event, root: unknown) => server.getInbox(validateActiveRoot(event, root)));
  ipcMain.handle(channels.inboxAdd, (event, root: unknown, input: unknown) => server.addInboxItem(validateActiveRoot(event, root), input));
  ipcMain.handle(channels.inboxEdit, (event, root: unknown, input: unknown) => server.editInboxItem(validateActiveRoot(event, root), input));
  ipcMain.handle(channels.inboxChange, (event, root: unknown, input: unknown) => server.changeInbox(validateActiveRoot(event, root), input));
  ipcMain.handle(channels.inboxDelete, (event, root: unknown, ref: unknown) => server.deleteInboxItem(validateActiveRoot(event, root), ref));
  ipcMain.handle(channels.inboxUndoDelete, (event, root: unknown, ref: unknown) => server.undoInboxDelete(validateActiveRoot(event, root), ref));
  ipcMain.handle(channels.inboxNow, (event, root: unknown, input: unknown) => server.setInboxNow(validateActiveRoot(event, root), input));
  ipcMain.handle(channels.inboxNowLimit, (event, root: unknown, input: unknown) => server.setInboxNowLimit(validateActiveRoot(event, root), input));
  ipcMain.handle(channels.inboxMoveToEnd, (event, root: unknown, ref: unknown) => server.moveInboxToEnd(validateActiveRoot(event, root), ref));
  ipcMain.handle(channels.inboxOpen, (event, root: unknown, ref: unknown) => server.openInboxItem(validateActiveRoot(event, root), ref));
  ipcMain.handle(channels.openPiLink, (event, root: unknown, href: unknown) => {
    const link = typeof href === 'string' && parsePiNavigationLink(href);
    if (!link) throw new Error('Invalid Pi link.');
    return server.openPiLink(validateActiveRoot(event, root), link);
  });
  server.onTaskPiStarted(event => {
    if (activeRoot === event.root && rendererReady && window && !window.isDestroyed() && window.webContents.getURL() === rendererUrl) {
      window.webContents.send(channels.taskPiStarted, event);
    }
  });
  server.onPiConversationOpened(event => {
    if (activeRoot === event.root && rendererReady && window && !window.isDestroyed() && window.webContents.getURL() === rendererUrl) {
      window.webContents.send(channels.piConversationOpened, event);
    }
  });
  server.onInboxChanged(snapshot => {
    if (activeRoot === snapshot.root && rendererReady && window && !window.isDestroyed() && window.webContents.getURL() === rendererUrl) {
      window.webContents.send(channels.inboxChanged, snapshot);
    }
  });
  ipcMain.handle(channels.piAlerts, (event, root: unknown) => server.getPiAlerts(validateActiveRoot(event, root)));
  ipcMain.handle(channels.piAlertsRead, (event, root: unknown) => server.markPiAlertsRead(validateActiveRoot(event, root)));
  ipcMain.handle(channels.openPiAlert, (event, root: unknown, id: unknown) => {
    const workspace = validateActiveRoot(event, root);
    if (!isTerminalKey(id)) throw new Error('Invalid alert ID.');
    return server.openPiAlert(workspace, id);
  });
  function sendPiAlerts(update: PiAlertsUpdate) {
    if (activeRoot === update.root && rendererReady && window && !window.isDestroyed() && window.webContents.getURL() === rendererUrl) {
      window.webContents.send(channels.piAlertsChanged, update);
    }
  }
  server.onPiAlertsChanged(({ snapshot, announce }) => {
    if (activeRoot !== snapshot.root) return;
    const activeIds = new Set(snapshot.alerts.map(alert => alert.id));
    for (const [id, notification] of alertNotifications) {
      if (id !== announce?.id && activeIds.has(id)) continue;
      alertNotifications.delete(id);
      notification.close();
    }
    const foreground = !!window?.isFocused() && !window.isMinimized();
    const delivery = announce && alertPresentation(announce.level, foreground);
    if (!announce || delivery === 'list') { sendPiAlerts(snapshot); return; }
    if (delivery === 'banner' || delivery === 'banner-sound' || !Notification.isSupported()) {
      sendPiAlerts({ ...snapshot, presentation: { id: announce.id } });
      if (announce.level === 'critical') playCriticalSound();
      return;
    }
    sendPiAlerts(snapshot);
    const loud = delivery === 'system-sound';
    const notification = new Notification({ title: announce.title, body: announce.message, silent: !loud,
      ...(loud && process.platform === 'darwin' ? { sound: macCriticalSound } : {}) });
    alertNotifications.set(announce.id, notification);
    const remove = () => { if (alertNotifications.get(announce.id) === notification) alertNotifications.delete(announce.id); };
    notification.once('close', remove);
    notification.once('failed', remove);
    notification.once('click', () => {
      remove();
      if (activeRoot !== snapshot.root || !server.getPiAlerts(snapshot.root).alerts.some(({ id }) => id === announce.id)) return;
      server.requestOpenPiAlert(snapshot.root, announce.id);
      if (!window) void openWindow().catch(reportStartupError);
      else if (!hiddenTestWindow) {
        if (window.isMinimized()) window.restore();
        window.show();
        window.focus();
      }
    });
    notification.show();
  });
  server.onTurnCompleted(({ root, context, subagentName }) => {
    if (activeRoot !== root) return;
    const { systemNotification, sound } = turnCompletion.get();
    if (!systemNotification || !Notification.isSupported()) {
      if (sound) playTurnCompletionSound();
      return;
    }
    const notification = new Notification({ title: `${subagentName ?? 'Pi'} finished its turn`,
      body: context.kind === 'task' ? context.id : 'General tab', silent: !sound,
      ...(sound && process.platform === 'darwin' ? { sound: macTurnCompletionSound } : {}) });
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
      registerBrowserLaunches(window, root);
      window.webContents.send(channels.agentActivityChanged);
    }
  });
  server.onSubagentsChanged((root) => {
    if (activeRoot === root && window && !window.isDestroyed() && window.webContents.getURL() === rendererUrl) {
      window.webContents.send(channels.subagentsChanged);
    }
  });
  const refreshInboxAfterResume = () => server.refreshInbox();
  powerMonitor.on('resume', refreshInboxAfterResume);
  app.on('will-quit', (event) => {
    if (tabWrites > 0 || browserHistory.busy) {
      event.preventDefault();
      void Promise.all([tabs.flush(), browserHistory.flush()]).then(() => app.quit());
      return;
    }
    powerMonitor.removeListener('resume', refreshInboxAfterResume);
    stopAppRestart?.();
    alertEndpoint?.close();
    for (const directory of historyExports) {
      try { rmSync(directory, { recursive: true, force: true }); }
      catch (error) { console.error('Could not remove a Pi history export:', error); }
    }
    historyExports.clear();
    resetWindowViews();
    browser.dispose();
    server.deactivateWorkspace();
  });
  app.on('activate', () => {
    if (!window) void openWindow().catch(reportStartupError);
  });
  installApplicationMenu(requestSettings, () => void requestBrowserReset(), runMenuCommand, turnCompletion);
  await openWindow();
}).catch(reportStartupError);

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
