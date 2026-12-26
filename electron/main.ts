import './lib/compileCache';
// The Electron program: the window, the menu, the custom protocols and the Electron PlatformHost, around the
// editor's services (electron/core/appServices.ts), which hold every store, watcher and handler and know nothing
// of Electron. The same services run headless behind electron/serve.ts (docs/plans/thin-client.md, step 2).
//
// What is here is what only Electron has: one window and its health, a native menu, `webstudio-asset:`,
// `webstudio-app:` and `webstudio-model:`, the single-instance lock, the updater, and the order a desktop app starts
// and quits in. Everything a handler answers is in the services.
import { APP_SCHEME, APP_SCHEME_PRIVILEGES, serveAppRequest } from './handlers/appsHandlers';
import { keepAppFramesHome } from './app/appFrameNavigation';
import { listenForPreviewFailures } from './preview/previewFailure';
import { attachWindowRecovery, type WindowRecovery } from './app/windowRecovery';
import { installProcessGuards } from './app/processGuards';
import type { CrashRecord } from './app/crashLog';
import { keepPreviewsOnSite } from './app/previewNavigation';
import { MODEL_SCHEME, MODEL_SCHEME_PRIVILEGES, serveModelRequest } from './app/dictationProtocol';
import { whisperRoot } from './app/dictationStore';
import { guardIpcSenders, isAppWindowSender } from './lib/ipcSenders';
import { RUNTIME_PATHS, resourcePath } from './lib/runtimePaths';
import type { BrowserWindow as Window } from 'electron';
import type { IpcEventChannel, IpcEventPayloads } from '../shared/ipc/ipcEvents';
import { HTTP_CACHE_CLEANUP_WAIT_MS_MAX, cleanUpHttpCacheOnce } from './app/httpCacheCleanup';
import {
  app,
  BrowserWindow,
  screen,
  ipcMain as nativeIpcMain,
  dialog,
  shell,
  Menu,
  protocol,
  net as enet,
  nativeImage,
  clipboard,
  session,
  safeStorage,
  systemPreferences,
  utilityProcess,
} from 'electron';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { HEIGHT_PX_MIN, WIDTH_PX_MIN, openingBounds } from './app/windowBounds';
import { fitWindowState, type FittedWindowState } from './app/windowState';
import { readWindowState, toWindowDisplay, trackWindowState } from './app/windowStateStore';
import { createFirstFrameSignal, revealOnFirstFrame } from './app/windowReveal';
import { registerBootChannels } from './boot/bootChannels';
import { describeStartup, markStartup } from './app/startupTiming';
import { guardSessionPermissions, isBrowserLink } from './app/windowSecurity';
import { keepOnAppPage } from './app/appPageNavigation';
import { buildApplicationMenuTemplate, type ReloadCommand } from './app/applicationMenu';
import { routeReload } from './app/reloadRouting';
import { activeMainLocale, translateMain } from './lib/mainLocale';
import { autoUpdater } from 'electron-updater';
import { AutoUpdates } from './app/autoUpdate';
import { isWin } from './lib/mainHelpers';
import { allowLoopbackFraming } from './app/previewFraming';
import { launchFolderArguments } from './project/folderOpen';
import { deepLinkArguments, installDeepLinks, wantsSingleInstance, type DeepLinkRun } from './project/deepLink/deepLinkInstall';
import { createAppServices } from './core/appServices';
import { electronPlatformHost } from './host/electronHost';

// Whether a message is the app window's own: every channel answers no other sender (lib/ipcSenders.ts).
const fromAppWindow = (event: Parameters<typeof isAppWindowSender>[0]) =>
  isAppWindowSender(event, mainWindow === undefined || mainWindow.isDestroyed() ? undefined : mainWindow.webContents);
const appIpc = guardIpcSenders(nativeIpcMain, fromAppWindow);

// One Webstudio per person, packaged: a second launch (a folder dropped on the program or a shortcut on
// Windows and Linux, `webstudio <folder>` in a terminal, a `webstudio://` link on Windows and Linux) hands its
// arguments to this one (`second-instance` below) and quits. Development runs skip the lock, so a dev window
// and an installed Webstudio can run side by side; the arguments of the dev launch itself are still read. A
// development run that registered itself for `webstudio://` links (WEBSTUDIO_DEV_PROTOCOL=1, docs/deep-links.md)
// takes the lock too, or every link would start another development window.
const deepLinkRun: DeepLinkRun = {
  packaged: app.isPackaged,
  platform: process.platform,
  environment: process.env,
  executable: process.execPath,
  appPath: process.defaultApp ? process.argv[1] : undefined,
};
if (wantsSingleInstance(deepLinkRun) && !app.requestSingleInstanceLock()) {
  app.exit(0);
}

let mainWindow: Window | undefined = undefined;

// --- Dev reload ------------------------------------------------------------
// Only the renderer hot-reloads on its own (Vite). preload.js is re-read from
// disk on a window reload, but main.js and the services are bound into this
// process at require time and can only be picked up by starting over — which
// is what "Reload All Code" does. So the app relaunches itself; the services
// leave the open project in a file for the next process to pick up (the supervisor
// re-spawns us with the same argv, so there's nothing to hand forward there),
// landing back where you were instead of on the welcome screen.
const isDev = !!process.env['VITE_DEV_SERVER_URL'];
// Exiting with this asks scripts/build/devElectron.ts to start us again. Not
// app.relaunch(): `npm run dev` runs us under `concurrently -k`, so quitting
// would take the Vite server down with us and the new process would load a
// dead localhost:49653.
const RELAUNCH_CODE = 42;

function relaunchApp() {
  // app.exit skips before-quit, so the services stop what would keep a port and leave the project to reopen.
  services.stopForRelaunch();
  app.exit(RELAUNCH_CODE);
}

// ---------------------------------------------------------------------------
// The renderer's window: what the main process tells it
// ---------------------------------------------------------------------------

// Typed against the event registry (shared/ipc/ipcEvents.ts): a push on a channel that is not there does not compile.
function send<K extends IpcEventChannel>(channel: K, payload: IpcEventPayloads[K]) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function bringWindowForward(): void {
  const window = mainWindow;
  if (window === undefined || window.isDestroyed()) {
    return;
  }
  if (window.isMinimized()) {
    window.restore();
  }
  window.focus();
}

// Set when a quit waits for the Files editor's unsaved text: once it is settled, the quit goes on instead of the close.
let quitAfterSettle = false;

// The update popup's state and actions (app/autoUpdate.ts). Made after the services, which it stops before an install.
let autoUpdates: AutoUpdates | undefined = undefined;

// The services, and Electron as they see it (host/electronHost.ts). Made as this file loads, so every handler is
// registered before the window can invoke anything.
const services = createAppServices(
  electronPlatformHost(
    { app, safeStorage, shell, clipboard, dialog, utilityProcess, BrowserWindow, nativeImage, systemPreferences },
    {
      window: () => (mainWindow === undefined || mainWindow.isDestroyed() ? undefined : mainWindow),
      page: {
        isForeground: () => mainWindow !== undefined && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized(),
        reload: () => mainWindow?.webContents.reload(),
        // A development reload (Vite's full page reload, "Reload Window Only") lands back in the open project.
        reloadKeepsProject: () => isDev,
        bringForward: bringWindowForward,
        // Before ready, the window the app is about to make shows what arrived. macOS keeps running with no window: make one.
        ensureShown: () => {
          if (!app.isReady()) {
            return;
          }
          if (mainWindow === undefined || mainWindow.isDestroyed()) {
            createWindow();
          } else {
            bringWindowForward();
          }
        },
        edit: (command) => mainWindow?.webContents[command](),
        refreshChrome: () => buildMenu(),
        closeAfterSettle: () => {
          if (quitAfterSettle) {
            app.quit();
            return;
          }
          mainWindow?.close();
        },
        keepOpen: () => {
          quitAfterSettle = false;
        },
      },
      updates: {
        current: () => autoUpdates?.current() ?? { kind: 'idle' },
        act: (action) => autoUpdates?.act(action),
      },
    },
  ),
  // One window: news of what its own page did has nobody else to go to.
  { ...appIpc, send, sendToOthers: () => undefined },
);
const { devServers } = services;

autoUpdates = new AutoUpdates({
  app,
  autoUpdater,
  beforeInstall: () => devServers.stop(),
  send: (event) => send('update:state', event),
});
const updates = autoUpdates;

// ---------------------------------------------------------------------------
// Asset previews
//
// Thumbnails (Assets panel, the props panel's image field) read straight off
// disk. A bare file:// URL only loads when the document itself came from
// file://, which is true of a packaged build (loadFile) but not of `npm run
// dev`, where the renderer is served over http — Chromium blocks file://
// subresources from an http document, so every preview fell back to its
// extension badge. Serving them over our own scheme behaves the same in both.
// ---------------------------------------------------------------------------

const ASSET_SCHEME = 'webstudio-asset';

// Must run before the app is ready.
protocol.registerSchemesAsPrivileged([
  {
    scheme: ASSET_SCHEME,
    // corsEnabled lets the renderer's FontFace loads (CORS-checked, unlike
    // <img>) reach this scheme; serveFile adds the allow-origin header.
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
  },
  {
    // Webstudio Apps: one origin per installed app (webstudio-app://<id>/), served
    // from the open project's .webstudio/apps only. Each document arrives with a
    // sandboxing content security policy (handlers/appsHandlers.ts). corsEnabled lets
    // an app's opaque-origin frame fetch its own files (`fetch('config.json')`);
    // serveAppRequest answers them with Access-Control-Allow-Origin: *.
    scheme: APP_SCHEME,
    privileges: APP_SCHEME_PRIVILEGES,
  },
  {
    // Dictation's downloaded Whisper model, read by its worker (app/dictationProtocol.ts):
    // the manifest's files of an installed model only, never any other path.
    scheme: MODEL_SCHEME,
    privileges: MODEL_SCHEME_PRIVILEGES,
  },
]);

function registerAssetProtocol() {
  protocol.handle(ASSET_SCHEME, (request) => {
    let abs;
    try {
      abs = decodeURIComponent(new URL(request.url).pathname);
    } catch {
      return new Response(undefined, { status: 400 });
    }
    // The URL's path is webstudio-asset://local/Users/… on POSIX, /C:/… for a
    // Windows drive, and ///server/share/… for a Windows UNC path.
    if (isWin) {
      abs = abs.replace(/^\//, '');
    }
    abs = path.resolve(abs);
    // Preview iframes run the user's own site; keep the scheme from being a
    // general-purpose file reader by serving only the open project's files.
    if (!services.inOpenProject(abs)) {
      return new Response(undefined, { status: 403 });
    }
    return serveFile(abs, request);
  });
}

// The app's window and its previews share the default session; a window that keeps its own (the audits'
// measuring window, handlers/auditMeasure.ts) is guarded as its session is made.
function guardPermissions() {
  const appUrl = appPageUrl();
  guardSessionPermissions(session.defaultSession, { appUrl, pages: 'seen' });
  app.on('session-created', (created) => guardSessionPermissions(created, { appUrl, pages: 'unseen' }));
}

// The page the main window shows: the dev server in development, the built file when packaged.
function appPageUrl(): string {
  return process.env['VITE_DEV_SERVER_URL'] ?? pathToFileURL(RUNTIME_PATHS.rendererIndex).toString();
}

async function serveFile(abs: string, request: Request) {
  const response = await enet.fetch(pathToFileURL(abs).toString(), { headers: request.headers });
  // The renderer is a different origin from this scheme, and font loading is
  // CORS-checked (unlike <img>/<video>), so the Assets panel's "Aa" preview
  // needs this to fetch the face at all. Reach is already limited to the open
  // project by the check above.
  const headers = new Headers(response.headers);
  headers.set('Access-Control-Allow-Origin', '*');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

// ---------------------------------------------------------------------------
// Window
// ---------------------------------------------------------------------------

const resource = resourcePath;

// electron-builder stamps the icon onto packaged builds (build.mac.icon), but
// `npm run dev` runs the bare Electron binary, which shows its own icon in the
// Dock. Set it explicitly so dev looks like the real app. macOS takes the
// padded icon-dock.png; elsewhere the Dock isn't a thing and the window icon
// below covers it.
function setApplicationIcon() {
  if (process.platform !== 'darwin') {
    return;
  }
  const img = nativeImage.createFromPath(resource('icon-dock.png'));
  if (!img.isEmpty()) {
    app.dock?.setIcon(img);
  }
}

// The saved window state fitted to the displays connected now, or undefined when there is none to use.
function restoredWindow(): FittedWindowState | undefined {
  const saved = readWindowState(app.getPath('userData'));
  if (!saved.ok) {
    return undefined;
  }
  try {
    const displays = screen.getAllDisplays().map(toWindowDisplay);
    if (displays.length === 0) {
      return undefined;
    }
    return fitWindowState(saved.value, displays, toWindowDisplay(screen.getPrimaryDisplay()));
  } catch {
    // No displays to ask: open as on a first launch.
    return undefined;
  }
}

// The renderer's report that its real shell has painted (boot:first-frame), which is what shows the window.
const firstFrame = createFirstFrameSignal();

function createWindow() {
  // Where the last window was (its windowed size and place, maximized or full screen), fitted to the
  // displays connected now (windowState.ts). Read before the window exists, so it is created at its final
  // rectangle and never resizes in front of the person. With nothing saved (a first launch, a damaged
  // file) it opens filled: the display the pointer is on, minus what the OS keeps (windowBounds.ts).
  const restored = restoredWindow();
  let bounds;
  try {
    bounds = restored?.bounds ?? openingBounds(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea);
  } catch {
    // No display to ask about (a headless run, an unusual session): a laptop
    // sized window is a fine thing to fall back to.
    bounds = openingBounds({ width: 1480, height: 940 });
  }
  mainWindow = new BrowserWindow({
    ...bounds,
    minWidth: WIDTH_PX_MIN,
    minHeight: HEIGHT_PX_MIN,
    ...(restored?.fullScreen === true ? { fullscreen: true } : {}),
    title: 'Voltedge Webstudio', // i18n-ignore: the product name.
    // The app's panel surface (--bg-panel), so the window is never white or another black before the page paints.
    backgroundColor: '#232323',
    // Shown on its first painted frame (windowReveal.ts), which is the skeleton in index.html.
    show: false,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : isWin ? 'hidden' : 'default',
    ...(isWin
      ? {
          titleBarOverlay: {
            color: '#171717',
            symbolColor: '#a8a8a8',
            height: 40,
          },
        }
      : {}),
    // Windows/Linux taskbar + window chrome; macOS uses the Dock icon above.
    icon: resource(process.platform === 'darwin' ? 'icon.icns' : isWin ? 'icon.ico' : 'icon.png'),
    webPreferences: {
      preload: RUNTIME_PATHS.preload,
      contextIsolation: true,
      nodeIntegration: false,
      // Run the preload in preview iframes too, so they can report their
      // page height for the canvas view (the preload guards what each
      // frame type gets).
      nodeIntegrationInSubFrames: true,
    },
  });

  // Maximized is applied while the window is still hidden, so the first thing shown is the final size.
  if (restored?.maximized === true && !restored.fullScreen) {
    mainWindow.maximize();
  }
  trackWindowState(mainWindow, screen, app.getPath('userData'), { now: Date.now, setTimer: setTimeout, clearTimer: (timer) => clearTimeout(timer) });
  markStartup('windowCreated');
  revealOnFirstFrame(mainWindow, firstFrame, () => markStartup('windowShown'));
  mainWindow.webContents.once('did-start-loading', () => markStartup('rendererLoading'));
  mainWindow.webContents.once('did-finish-load', () => {
    markStartup('rendererLoaded');
    console.debug(describeStartup());
  });
  listenForPreviewFailures(mainWindow.webContents, () => devServers.current()?.url);
  keepPreviewsOnSite(mainWindow.webContents, openExternalLink);
  keepAppFramesHome(mainWindow.webContents, openExternalLink);

  watchWindowHealth(mainWindow);
  // A new page (a reload, leaving one project for another) is not listening yet: folders wait for its take.
  mainWindow.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) {
      services.holdArrivals();
    }
  });
  mainWindow.webContents.on('render-process-gone', () => {
    services.holdArrivals();
  });
  // A renderer that does not load leaves an empty window; the log says why, and the health watch above shows the recovery screen.
  loadApp(mainWindow).catch((error: unknown) => {
    console.error('[window] the renderer did not load:', error);
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isBrowserLink(url)) {
      openExternalLink(url);
    }
    return { action: 'deny' };
  });
  keepOnAppPage(mainWindow.webContents, appPageUrl(), openExternalLink);

  // Somebody closed the window. Whatever was open is over: the next window is a
  // fresh start and belongs on the welcome screen, not back in the project this
  // one had. (A reload doesn't come through here, which is the difference the
  // reopen in the services is asking about.)
  mainWindow.on('close', (event) => {
    // The Files editor's unsaved text is settled first (save, discard or stay); the renderer answers files:allowClose.
    if (services.holdClose()) {
      event.preventDefault();
      return;
    }
    // A window exists only after the app is ready, which is when the boot store is first asked for.
    services.boot().flush();
  });
  mainWindow.on('closed', () => {
    services.pageClosed();
  });
}

// Settled once the one-time cache cleanup has finished or been given up on; the first load waits for
// it, so no preview is drawn from what it removes. The window itself is not held back.
let httpCacheCleanup: Promise<unknown> = Promise.resolve();

// The app's own page, in `window`.
async function loadApp(window: Window): Promise<void> {
  await httpCacheCleanup;
  const devServerUrl = process.env['VITE_DEV_SERVER_URL'];
  await (devServerUrl ? window.loadURL(devServerUrl) : window.loadFile(RUNTIME_PATHS.rendererIndex));
}

// Images older versions let into the disk cache for a year are still there (electron/app/httpCacheCleanup.ts).
function startHttpCacheCleanup(): Promise<unknown> {
  return cleanUpHttpCacheOnce({
    doneVersion: services.httpCacheCleanup.doneVersion(),
    clearCache: () => session.defaultSession.clearCache(),
    waitMsMax: HTTP_CACHE_CLEANUP_WAIT_MS_MAX,
    remember: (version) => services.httpCacheCleanup.remember(version),
  });
}

// Errors from before the window exists, and ones that arrive while it is being made, wait here until the recovery
// watch can keep them with the rest of the crash log (electron/app/windowRecovery.ts).
const pendingCrashNotes: Array<Pick<CrashRecord, 'source' | 'reason' | 'detail'>> = [];
let windowRecovery: WindowRecovery | undefined;

function noteCrash(entry: Pick<CrashRecord, 'source' | 'reason' | 'detail'>): void {
  if (windowRecovery) {
    windowRecovery.note(entry);
  } else if (pendingCrashNotes.length < 50) {
    pendingCrashNotes.push(entry);
  }
}

// A window that fails to load, loses its renderer or hangs is reloaded a bounded number of times and then replaced by the
// recovery screen, never left black (electron/app/windowHealth.ts holds the decision, windowRecovery.ts the actions).
function watchWindowHealth(window: Window): void {
  const { webContents } = window;
  const recovery = attachWindowRecovery({
    contents: webContents,
    directory: app.getPath('userData'),
    homeDirectory: app.getPath('home'),
    now: Date.now,
    setTimer: (action, delayMs) => {
      const handle = setTimeout(action, delayMs);
      return { cancel: () => clearTimeout(handle) };
    },
    translate: () => translateMain,
    locale: () => activeMainLocale(),
    loadApp: () => loadApp(window),
    // A window still waiting for its first frame would stay hidden behind the recovery page.
    onRecoveryShown: firstFrame.fire,
    openProject: () => {
      void pickProjectFromRecovery(window);
    },
    copyText: (text) => {
      clipboard.writeText(text).catch((error: unknown) => console.error('[recovery] could not copy the details:', error));
    },
    log: (message) => console.error(message),
  });
  windowRecovery = recovery;
  for (const entry of pendingCrashNotes.splice(0)) {
    recovery.note(entry);
  }
  webContents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
    // A failed subframe is the preview's business (preview/previewFailure.ts), not the app window's.
    if (isMainFrame) {
      recovery.handle({ kind: 'load-failed', code, description, url });
    }
  });
  webContents.on('render-process-gone', (_event, details) => recovery.handle({ kind: 'renderer-gone', reason: details.reason, exitCode: details.exitCode }));
  webContents.on('unresponsive', () => recovery.handle({ kind: 'unresponsive' }));
  webContents.on('responsive', () => recovery.handle({ kind: 'responsive' }));
  // Before keepOnAppPage's own listener cancels every address that is not the app's page.
  webContents.on('will-navigate', (event) => {
    if (recovery.handleNavigation(event.url)) {
      event.preventDefault();
    }
  });
}

// The recovery screen's "Open another project": the person picks a folder, and the window loads the app with it.
async function pickProjectFromRecovery(window: Window): Promise<void> {
  const picked = await dialog.showOpenDialog(window, { title: translateMain('dialog.open.project.title'), properties: ['openDirectory'] });
  const directory = picked.filePaths[0];
  if (picked.canceled || directory === undefined) {
    return;
  }
  services.setPendingProject(directory);
  await loadApp(window);
}

// An error nobody caught goes to the crash log instead of a native box or nowhere (electron/app/processGuards.ts), and a
// helper process that died (the GPU, a utility) is recorded as the window's health sees it.
installProcessGuards({
  onUncaughtException: (listener) => process.on('uncaughtException', listener),
  onUnhandledRejection: (listener) => process.on('unhandledRejection', listener),
  note: noteCrash,
  log: (message) => console.error(message),
});
app.on('child-process-gone', (_event, details) => {
  windowRecovery?.handle({ kind: 'child-gone', processType: details.type, reason: details.reason, exitCode: details.exitCode });
});

// Links open in the user's browser. There is no one to tell when the browser
// cannot be started, so the failure goes to the log.
function openExternalLink(url: string) {
  shell.openExternal(url).catch((error: unknown) => {
    console.error(`[shell] could not open ${url}:`, error);
  });
}

// Custom menu: on macOS the native menu consumes ⌘Z/⌘C/⌘V before the page
// sees them, so Undo/Redo/Copy/Paste forward to the renderer, which decides
// between app-level actions (nodes) and native ones (text fields). The items
// and their words are electron/app/applicationMenu.ts; this only supplies the actions.
function buildMenu() {
  const template = buildApplicationMenuTemplate({
    isMac: process.platform === 'darwin',
    isDev,
    translate: translateMain,
    send: (channel) => send(channel, undefined),
    checkForUpdates: () => void updates.checkFromMenu(),
    reload: (command) => runReload(command),
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ⌘R and ⇧⌘R refresh the site, the same function as the toolbar's refresh button (the renderer owns it), wherever focus is and
// only while a project is open. ⇧⌘R clears the HTTP cache first. The View menu's "Reload Webstudio" reloads Webstudio itself: a relaunch in
// dev, where the main side is bound in at require time and a window reload would keep running old code, and a window reload in a
// packaged build. electron/app/reloadRouting.ts holds the refresh decision.
function runReload(command: ReloadCommand): void {
  switch (command) {
    case 'refreshSite':
    case 'hardRefreshSite': {
      const action = routeReload({ previewOpen: services.openProject() !== undefined, hard: command === 'hardRefreshSite' });
      if (action === 'refreshPreview') {
        send('menu:refreshPreview', undefined);
      } else if (action === 'clearCacheAndRefreshPreview') {
        // A failed clear still refreshes: the person asked for the site, and a soft refresh is the closest thing to it.
        void session.defaultSession
          .clearCache()
          .catch((error: unknown) => console.error('[reload] could not clear the HTTP cache:', error))
          .finally(() => send('menu:refreshPreview', undefined));
      }
      return;
    }
    case 'reloadWebstudio':
      if (isDev) {
        relaunchApp();
      } else {
        mainWindow?.webContents.reload();
      }
      return;
    default: {
      const unreachable: never = command;
      throw new Error(`Assertion failed: unknown reload command ${String(unreachable)}`);
    }
  }
}

// How long after the window is on screen the first update check waits.
const UPDATE_CHECK_DELAY_MS = 5_000;

// Runs `task` once the main window is visible: now if it is, else on its first show.
function afterWindowShown(task: () => void): void {
  const window = mainWindow;
  if (window === undefined || window.isDestroyed()) {
    return;
  }
  if (window.isVisible()) {
    setTimeout(task, 0);
  } else {
    window.once('show', () => setTimeout(task, 0));
  }
}

// Electron resolves whenReady once; were it ever refused, there is no window
// to report that to, so the log says it.
app.whenReady().then(
  async () => {
    // Before the menu, which draws the sound item's tick from it.
    markStartup('appReady');
    services.loadSettings();
    markStartup('settingsRead');
    registerAssetProtocol();
    protocol.handle(APP_SCHEME, (request) => serveAppRequest(request.url, services.openProject()));
    protocol.handle(MODEL_SCHEME, (request) => serveModelRequest(request.url, request.method, whisperRoot(app.getPath('userData'))));
    guardPermissions();
    // The canvas frames the project's own dev server; a site's own no-framing rule must not blank it (previewFraming.ts).
    allowLoopbackFraming(session.defaultSession);
    // The boot path before the window: the snapshot the first render is seeded with, and, for a project the window
    // will open, its dev server, started now so the canvas is not waiting for the renderer to ask (docs/startup.md).
    registerBootChannels({
      ipcMain: nativeIpcMain,
      store: services.boot(),
      pendingProject: services.peekPendingProject,
      isMainFrame: fromAppWindow,
      onFirstFrame: firstFrame.fire,
    });
    services.startEarlyProject();
    // The window first: it starts the renderer loading while this process does the rest of its
    // start (language, icon, menu), instead of the renderer waiting for all of it.
    httpCacheCleanup = startHttpCacheCleanup();
    createWindow();
    await services.refreshLocale();
    setApplicationIcon();
    buildMenu();
    markStartup('menuBuilt');
    // Neither belongs to the first frame: the notice is a sheet on the window, which must be on screen
    // first, and the update check is a network call that would compete with the renderer's load.
    afterWindowShown(() => void services.showUsageNotice());
    afterWindowShown(() => {
      const timer = setTimeout(() => updates.start(), UPDATE_CHECK_DELAY_MS);
      timer.unref();
    });
    services.removeLegacyShots();
    app.on('browser-window-focus', () => services.noteWindowFocus());
    services.registerSendChannels();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });
  },
  (error: unknown) => {
    console.error('[app] Electron did not become ready:', error);
  },
);

app.on('window-all-closed', () => {
  // The hidden window a thumbnail is captured in is still a window, and
  // destroying it fires this. That is not the app being closed — and treating
  // it as one killed the dev server (and, off macOS, quit) in the middle of
  // taking a picture.
  if (mainWindow && !mainWindow.isDestroyed()) {
    return;
  }
  // On macOS the app stays running with no window; what only a window could reach is stopped.
  services.allPagesClosed();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// Set once a quit has waited for the child processes, so the quit it then asks for goes through.
let childrenStopped = false;

app.on('before-quit', (event) => {
  // A quit waits for the Files editor's unsaved text like a close does; nothing is stopped until it may go on.
  if (services.holdClose()) {
    quitAfterSettle = true;
    event.preventDefault();
    return;
  }
  services.stopForQuit();
  // Quitting only waits when something still runs, and only so long: both stops are bounded and end in SIGKILL.
  if (!childrenStopped && services.childrenRunning() > 0) {
    event.preventDefault();
    void services.stopChildren().finally(() => {
      childrenStopped = true;
      app.quit();
    });
  }
});

// ---------------------------------------------------------------------------
// Folders and links from outside the app: the icon, the command line, a second launch
// (electron/project/folderOpen.ts, docs/deep-links.md). The services queue them for the page.
// ---------------------------------------------------------------------------

// A drop on the Dock icon, before the app is ready when the drop launched it. Default prevented, so macOS
// knows the app took the folder.
app.on('open-file', (event, filePath) => {
  event.preventDefault();
  services.receiveFolder(filePath);
});
app.on('second-instance', (_event, argv, workingDirectory) => {
  bringWindowForward();
  for (const folder of launchFolderArguments(argv, { skip: 1, workingDirectory })) {
    services.receiveFolder(folder);
  }
  // A `webstudio://` link on Windows and Linux arrives as an argument of the launch it started (deepLinkInstall.ts).
  for (const link of deepLinkArguments(argv, 1)) {
    services.receiveDeepLink(link);
  }
});
// This launch's own arguments: Electron and the app's folder lead them in development, the program alone packaged.
for (const folder of launchFolderArguments(process.argv, { skip: process.defaultApp ? 2 : 1, workingDirectory: process.cwd() })) {
  services.receiveFolder(folder);
}

// Wired last: `open-url` is heard from here on, which is still before the app is ready, so a link that launched the
// app is not missed.
installDeepLinks(
  app,
  deepLinkRun,
  { argv: process.argv, skip: process.defaultApp ? 2 : 1 },
  (raw) => services.receiveDeepLink(raw),
  (message) => console.warn(message),
);
