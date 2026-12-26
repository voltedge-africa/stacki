// The editor's services, wired: every store, watcher and handler module of the old main process, built from a
// PlatformHost (electron/host/platformHost.ts) and a channel registry (electron/host/channelRegistry.ts), and
// from nothing of Electron (docs/plans/thin-client.md, step 2). Two programs start them:
//
//   electron/main.ts    builds the Electron host, the window, the menu and the protocol handlers around them.
//   electron/serve.ts   builds a Node host and serves them over HTTP and one WebSocket, with no window at all.
//
// So this file must never import `electron`, not even for a value it would not call: the server has no such
// module to load. What a service needs of the platform it asks the host for; what the platform needs of the
// services (the open project, a clean stop before quitting) is what `AppServices` answers.
//
// `createAppServices` registers every handler as it runs, before any page can call, and reads nothing from disk
// that can wait: the settings are read by `loadSettings`, which the program calls once it is ready to start.
import { registerPublishHandlers } from '../handlers/publishHandlers';
import { registerCmsConnectionHandlers } from '../handlers/cmsConnectionHandlers';
import { CmsConnectionStore } from '../content/cmsConnectionStore';
import { MediaConnectionStore } from '../content/media/mediaConnectionStore';
import { registerMediaHostingHandlers } from '../handlers/mediaHostingHandlers';
import { registerAppsHandlers } from '../handlers/appsHandlers';
import { desktopLocalStorageDirectory, registerAppDataHandlers } from '../handlers/appDataHandlers';
import { SanityLogin } from '../content/sanityLogin';
import { cmsPreviewEnvironment } from '../content/cmsPreviewEnvironment';
import { registerProjectMetadataHandlers } from '../handlers/projectMetadataHandlers';
import { registerImageConversionHandler } from '../handlers/imageConversionHandler';
import { registerGitRepositoryHandlers } from '../handlers/gitRepositoryHandlers';
import { registerStudioHandlers } from '../handlers/studioHandlers';
import { registerDictationHandlers } from '../handlers/dictationHandlers';
import { registerFileExplorerHandlers } from '../handlers/fileExplorerHandlers';
import { registerCodeIntelHandlers } from '../handlers/codeIntelHandlers';
import { registerFormattingHandlers } from '../handlers/formattingHandlers';
import { registerLintAuditsHandlers } from '../handlers/lintAuditsHandlers';
import { intelligenceProcess } from '../lib/codeIntel/utilityChild';
import { whisperRoot } from '../app/dictationStore';
import { createIpcRegistrar } from '../lib/ipcRegistrar';
import { readSource } from '../lib/mainLimits';
import { isAtomicTemporary } from '../documents/atomicWrite';
import { createNodeDocumentActors } from '../documents/documentActors';
import { documentHost, installDocumentHost } from '../documents/documentWrites';
import { sameFilesystemPath } from '../lib/platform';
import { isInsideProject, projectRootsOf, type ContainmentSystem, type ProjectRoots } from '../project/projectContainment';
import { toRecord } from '../../shared/core/record';
import { parseOptionalString, parseRecents, parseSettings } from '../app/mainValidation';
import type { AppSettings } from '../app/mainValidation';
import { sendUsageCount, shouldCountUsage, usageDay, USAGE_NOTICE_VERSION } from '../app/usageCounts';
import type { RecentProject } from '../lib/mainTypes';
import * as path from 'path';
import * as fs from 'fs';
import { stopAllServices, stopService } from '../content/contentConfig';
import { PROJECT_CACHES } from './projectCaches';
import * as thumbs from '../project/thumbs';
import { createBootStore, type BootStore } from '../boot/bootStore';
import { isBrowserLink } from '../app/windowSecurity';
import { loadMainLocale, setMainLocale, translateMain } from '../lib/mainLocale';
import { openMicrophoneSettings, microphoneStatus, requestMicrophone } from '../app/microphoneAccess';
import { LOCALE_PREFERENCE_DEFAULT } from '../../shared/core/i18n/locales';
import { resolveLocale } from '../../shared/core/i18n/parseLocale';
import { registerTerminalHandlers, cleanupTerminals, terminalsKept } from '../terminal/terminal';
import { watchProject } from '../project/projectWatcher';
import { watchInstructions } from '../project/instructionsWatcher';
import { watchRestartTriggers } from '../preview/restartWatcher';
import { setInstallActivityListener } from '../preview/installActivity';
import { registerInstructionHandlers } from '../handlers/instructionHandlers';
import { registerAgentHandlers } from '../handlers/agentHandlers';
import { registerSecretsHandlers } from '../handlers/secretsHandlers';
import { registerRestSourceHandlers } from '../handlers/restSourceHandlers';
import { registerMcpHandlers } from '../handlers/mcpHandlers';
import { registerSeoHandlers } from '../handlers/seoHandlers';
import { registerFontHandlers } from '../handlers/fontHandlers';
import { desktopFontServices } from '../project/fonts/fontDesktop';
import { registerRedirectsHandlers } from '../handlers/redirectsHandlers';
import { registerConfigOptionsHandlers } from '../handlers/configOptionsHandlers';
import { registerSettingTraceHandlers } from '../handlers/settingTraceHandlers';
import { registerPackagesHandlers } from '../handlers/packagesHandlers';
import { setToolPathHome, git } from '../lib/nodeTools';
import { isAstroProject, hasDependencies } from '../project/projectFiles';
import { MEDIA_EXT } from '../project/assetFiles';
import { previewServers, stopAllPreviews } from '../preview/previewServers';
import { ownedProcessesRunning, stopAllOwnedProcesses } from '../preview/ownedProcesses';
import { killAllProcessesNow, processesRunning, stopAllProcesses } from '../lib/processRunner';
import { cancelAllEmDashInstalls } from '../handlers/emdashInstall';
import { cancelPendingSignIns } from '../project/publishAccount';
import type { MainHost } from '../handlers/mainHost';
import { DevServers, registerDevServerHandlers, startProjectPreview } from '../handlers/devServers';
import { Thumbnails, registerThumbnailHandlers } from '../handlers/thumbnails';
import { removeLegacyComponentShots } from '../project/legacyComponentShots';
import { registerAssetHandlers } from '../handlers/assetHandlers';
import { registerCmsHandlers } from '../handlers/cmsHandlers';
import { registerCmsConstantHandlers } from '../handlers/cmsConstantHandlers';
import { registerDynamicComponentHandlers } from '../handlers/dynamicComponentHandlers';
import { registerComponentHandlers } from '../handlers/componentHandlers';
import { registerStyleMoveHandlers } from '../handlers/styleMoveHandlers';
import { StyleMoveJournals } from '../content/styleMoveJournals';
import { projectFoldersFor } from '../lib/projectFolders';
import { registerContentHandlers } from '../handlers/contentHandlers';
import { desktopFeedNetwork } from '../content/sources/feed/feedNetwork';
import { allowLoopbackReach, safeFetch } from '../lib/safeFetch/safeFetch';
import { registerCssVariableHandlers } from '../handlers/cssVariableHandlers';
import { registerBreakpointSyncHandlers } from '../handlers/breakpointSyncHandlers';
import { registerGitHandlers } from '../handlers/gitHandlers';
import { registerPageHandlers } from '../handlers/pageHandlers';
import { registerDesignModeHandlers } from '../handlers/designMode/designModeHandlers'; // Design mode (experimental): docs/design-mode/REMOVE.md
import { designFenceState } from '../lib/designMode/designFence'; // Design mode (experimental): docs/design-mode/REMOVE.md
import { registerPageTemplateHandlers } from '../handlers/pageTemplateHandlers';
import { registerPreviewHandlers } from '../handlers/previewHandlers';
import { registerProjectHandlers } from '../handlers/projectHandlers';
import { dependencyAwareSend, registerDependencyHandlers } from '../handlers/dependencyHandlers';
import { registerGitHubStartHandlers } from '../handlers/githubStartHandlers';
import { dependencyInstalls } from '../project/dependencies/dependencyInstalls';
import { registerProjectScanHandlers } from '../handlers/projectScanHandlers';
import { registerStyleSourceHandlers } from '../handlers/styleSourceHandlers';
import { registerAppPageFilesHandlers } from '../handlers/appPageFilesHandlers';
import { registerSelectorHandlers } from '../handlers/selectorHandlers';
import { registerAuditHandlers } from '../handlers/auditHandlers';
import { registerAiHandlers, registerAiSendChannels } from '../handlers/ai/aiHandlers';
import { createAttachmentThumbnails } from '../handlers/ai/attachmentThumbnail';
import { registerPageHostHandlers } from '../handlers/pageHostHandlers';
import { createRestKeeper, type RestKeeper } from '../app/restKeeper';
import { registerRestHandlers } from '../handlers/restHandlers';
import { setHostTranslator } from '../host/hostWords';
import { createPreferenceStore } from '../app/preferenceStore';
import { DeployLinkStore } from '../project/deployLinkStore';
import { ClaudeBillingStore } from '../handlers/ai/claudeBillingStore';
import { createGitHubIdentity, registerRoleHandlers } from '../handlers/roleAccess';
import { createFolderOpenQueue, folderOpenChoice } from '../project/folderOpen';
import { createSerialQueue } from '../lib/serialQueue';
import { randomBytes } from 'crypto';
import { createDeepLinkService } from '../project/deepLink/deepLinkService';
import { PRODUCTION_TRANSPORT } from '../project/deepLink/deepLinkClone';
import { registerDeepLinkHandlers } from '../handlers/deepLinkHandlers';
import type { ChannelRegistry } from '../host/channelRegistry';
import type { PlatformHost, SecretSealer } from '../host/platformHost';

/** What the program around the services uses of them: the open project, the start's steps, and a clean stop. */
export interface AppServices {
  /** What is kept for the open project, by what keeps it: diagnostics, all zero once a project is closed. */
  readonly heldForProject: () => Readonly<Record<string, number>>;
  /** The project's dev server and its home-page pictures: state of this process, kept by the objects that own it. */
  readonly devServers: DevServers;
  /** The root of the project that is open, or undefined when none is. */
  readonly openProject: () => string | undefined;
  /** The addresses of the local servers the services run now (the dev server, previews of other branches): what a page may frame. */
  readonly previewUpstreams: () => readonly string[];
  /** Whether `filePath` is inside the open project, by its opened or its real root. */
  readonly inOpenProject: (filePath: string) => boolean;

  // --- Starting, in the order a program calls them -------------------------------------------------------
  /** Reads the settings file. Before it, the settings are the defaults. */
  readonly loadSettings: () => void;
  readonly readSettings: () => AppSettings;
  readonly readRecents: () => RecentProject[];
  /** The one-time HTTP cache cleanup's memory (electron/app/httpCacheCleanup.ts): a platform with a cache asks and tells. */
  readonly httpCacheCleanup: { readonly doneVersion: () => number; readonly remember: (version: number) => void };
  /** The boot snapshot store (electron/boot/bootStore.ts), made on first use: the seed of a page's first render. */
  readonly boot: () => BootStore;
  /** The records of resting pages, and the word that brings them back (app/restKeeper.ts). */
  readonly rest: RestKeeper;
  /** The seed for a page that is about to load: the project it opens, if one is owed, and the snapshots. */
  readonly bootSeed: () => unknown;
  /** The preferences a page that is about to load starts with (app/preferenceStore.ts). */
  readonly preferences: () => Readonly<Record<string, string>>;
  /** The project the next page will open, without consuming it. */
  readonly peekPendingProject: () => string | undefined;
  /** Asks the next page that loads to open `projectPath`. */
  readonly setPendingProject: (projectPath: string) => void;
  /** Starts the dev server of the project the next page will open, so the canvas is not waiting for the page to ask. */
  readonly startEarlyProject: () => void;
  /** Loads the language the platform's own words are in: the stored choice or the system's. */
  readonly refreshLocale: () => Promise<void>;
  /** The one-time notice about usage counts, in a packaged build that has not shown it. */
  readonly showUsageNotice: () => Promise<void>;
  /** Removes what version 1.0.22 kept in the data folder; logs what it removed. */
  readonly removeLegacyShots: () => void;
  /** Registers the terminal and the one-way channels, which need a page to answer to. */
  readonly registerSendChannels: () => void;

  // --- While running ------------------------------------------------------------------------------------
  /** The editor came to the front: a day's usage is counted once, when a project is open. */
  readonly noteWindowFocus: () => void;
  /** A folder from outside the app: the icon, the command line, a second launch. */
  readonly receiveFolder: (folder: string) => void;
  /** A `webstudio://` link from outside the app. */
  readonly receiveDeepLink: (raw: string) => void;
  /** No page is listening now (it is loading, or gone): folders and links wait for the next one to take them. */
  readonly holdArrivals: () => void;

  // --- Stopping -----------------------------------------------------------------------------------------
  /** Whether a close must wait for the Files editor's unsaved text; when it must, the page has been asked. */
  readonly holdClose: () => boolean;
  readonly stopWatchingProject: () => void;
  /** The page is gone for good (its window was closed): nothing of its project is held any more. */
  readonly pageClosed: () => void;
  /** No page is left: what only a page could reach is stopped. */
  readonly allPagesClosed: () => void;
  /** The program is quitting: every watcher, server and agent is stopped. */
  readonly stopForQuit: () => void;
  /** Child processes still running, which a quit waits for. */
  readonly childrenRunning: () => number;
  /** Stops every child process; bounded, and ends in SIGKILL. */
  readonly stopChildren: () => Promise<void>;
  /** Development's "Reload All Code": leaves the open project for the next process to pick up, and stops what would hold a port. */
  readonly stopForRelaunch: () => void;
}

/** A sealer as the stores take it: available, encrypt, decrypt. */
function sealerOf(secrets: SecretSealer, strength: 'any' | 'strong') {
  return {
    available: () => secrets.available() && (strength === 'any' || secrets.strong()),
    encrypt: (text: string) => secrets.encrypt(text),
    decrypt: (data: Buffer) => secrets.decrypt(data),
  };
}

// Sound is off. An editor that makes a noise the first time somebody touches it
// is an editor they turn off, so it is asked for rather than opted out of.
const SETTINGS_DEFAULTS: AppSettings = {
  sound: false,
  usageCountsEnabled: true,
  usageNoticeVersion: 0,
  appsPersonHidden: false,
  aiAskBeforeTrust: false,
  // On: the change ledger's snapshots are what the AI panel's Changes cards are made of, and what people had before this setting.
  aiTrackChanges: true,
  // Off: an AI edit is applied the moment it is made and shows "Applied" with Undo; on, the person Keeps or Undoes each file.
  aiReviewChanges: false,
  // On: CSS in code editors shows variables, easings, shadows, gradients and clip-paths as chips that open their editors.
  codeChips: true,
  // Off: the server status dot shows only while the preview starts slowly or has stopped.
  showServerStatus: false,
  // On: a save from a code editor is formatted first by the project's Prettier, so a project with a formatter gets it without
  // anyone finding a setting; a project without one saves as written either way.
  formatOnSave: true,
  localePreference: LOCALE_PREFERENCE_DEFAULT,
  httpCacheCleanupVersion: 0,
};

const CONTAINMENT: ContainmentSystem = { realpath: (target) => fs.realpathSync(target) };

export function createAppServices(platform: PlatformHost, channels: ChannelRegistry): AppServices {
  // These services run on the person's own computer, whatever started them: a link they ask for may reach it.
  allowLoopbackReach();
  const { send } = channels;
  const userData = (): string => platform.paths.userData();
  const packaged = platform.build.kind === 'packaged';
  // The facade keeps registration behind a parsed payload boundary.
  // Desktop does not enforce project roles (.webstudio/roles.json): it previews them, and only Studio enforces
  // them (docs/contracts.md, "Project roles"). So no IPC gate refuses a write here.
  const githubIdentity = createGitHubIdentity();
  const ipcMain = { handle: createIpcRegistrar(channels) };
  setToolPathHome(platform.paths.home());

  // CMS keys are encrypted by the operating system (cms/cmsConnectionStore.ts).
  const cmsConnections = new CmsConnectionStore(sealerOf(platform.secrets, 'any'), userData);
  // Media hosting keys are kept the same way (content/media/mediaConnectionStore.ts).
  const mediaConnections = new MediaConnectionStore(sealerOf(platform.secrets, 'any'), userData);
  // A custom host's deploy link is a secret too (project/deployLinkStore.ts). A seal that only obscures (Linux's
  // `basic_text` backend) is not encryption, so a link is refused there rather than kept readable.
  const deployLinks = new DeployLinkStore(sealerOf(platform.secrets, 'strong'), userData);
  // Whether Claude is billed per use is the person's own choice, sealed the same way (handlers/ai/claudeBillingStore.ts),
  // and refused the same way where the seal only obscures.
  const claudeBilling = new ClaudeBillingStore(sealerOf(platform.secrets, 'strong'), userData);
  const devServers = new DevServers({ send }, (projectRoot) => cmsPreviewEnvironment(cmsConnections, projectRoot));
  const thumbnails = new Thumbnails({
    devServers,
    userDataPath: userData,
    photograph: platform.capture.photographPage,
  });
  ipcMain.handle('update:read', () => platform.updates.current());
  ipcMain.handle('update:act', (_event, { action }) => {
    platform.updates.act(action);
    return { ok: true as const };
  });

  // --- Dev reload ------------------------------------------------------------
  // Only the renderer hot-reloads on its own (Vite). The services are bound into
  // this process at require time and can only be picked up by starting over, which
  // is what "Reload All Code" does. So the app relaunches itself, leaving the
  // open project in a file for the next process to pick up, landing back where
  // you were instead of on the welcome screen.
  const reopenFile = (): string => path.join(userData(), 'dev-reopen.json');

  function stopForRelaunch(): void {
    try {
      // openProjectRoot is set whenever a project's watcher starts, i.e. on open.
      if (openProjectRoot) {
        const fence = designFenceState(); // Design mode (experimental): docs/design-mode/REMOVE.md
        fs.writeFileSync(reopenFile(), JSON.stringify({ path: fence.kind === 'on' ? fence.realRoot : openProjectRoot }), 'utf8'); // Design mode (experimental): docs/design-mode/REMOVE.md
      }
    } catch {
      /* worst case the reload lands on the welcome screen */
    }
    // An exit skips the quit's own stops, so take the Astro dev server down by hand:
    // otherwise it keeps the port and the next process adopts a server still
    // running the previously generated config.
    devServers.stop();
    killAllProcessesNow();
  }

  // ---------------------------------------------------------------------------
  // The open project
  // ---------------------------------------------------------------------------

  let openProjectRoot: string | undefined = undefined; // set when a project's watcher starts

  // The project's root as opened and as it really is on disk (project/projectContainment.ts): a project opened through
  // a symbolic link (macOS's /var is /private/var) is inside both spellings, so a handler that resolved links first
  // still finds its files inside. Set with openProjectRoot, cleared with it.
  let openProjectRoots: ProjectRoots | undefined = undefined;

  // The project the app has open: the asset route, the style panel and the
  // terminal touch files only inside it. The root keeps the spelling it was opened
  // by (what the person sees, and what a reload reopens); its real path is resolved
  // once, here.
  function noteProjectRoot(projectPath: string): void {
    openProjectRoots = projectRootsOf(projectPath, CONTAINMENT);
    openProjectRoot = openProjectRoots.opened;
  }

  function forgetProjectRoot(): void {
    openProjectRoot = undefined;
    openProjectRoots = undefined;
  }

  // Inside the open project, by its opened or its real root.
  function inOpenProject(filePath: string): boolean {
    return openProjectRoots !== undefined && isInsideProject(openProjectRoots, filePath, CONTAINMENT);
  }

  // Same containment rule the asset route uses: the style panel writes only
  // inside the project that is currently open.
  function assertInProject(filePath: string): string {
    const abs = path.resolve(String(filePath || ''));
    if (!inOpenProject(abs)) {
      throw new Error(translateMain('error.server.outsideProject'));
    }
    return abs;
  }

  // Links open in the user's browser. There is no one to tell when the browser
  // cannot be started, so the failure goes to the log.
  function openExternalLink(url: string): void {
    platform.shell.openExternal(url).catch((error: unknown) => {
      console.error(`[shell] could not open ${url}:`, error);
    });
  }

  ipcMain.handle('microphone:status', () => microphoneStatus(platform.microphone()));
  ipcMain.handle('microphone:request', () => requestMicrophone(platform.microphone()));
  // No payload: the address is fixed in shared/properties/microphone.ts, never a renderer's.
  ipcMain.handle('microphone:openSettings', async () => {
    const system = platform.microphone();
    if (system.platform === 'darwin') {
      await openMicrophoneSettings(system).catch((error: unknown) => {
        console.error('[microphone] could not open System Settings:', error);
      });
    }
    return { ok: true as const };
  });

  ipcMain.handle('shell:openExternal', async (_event, url) => {
    if (isBrowserLink(url)) {
      openExternalLink(url);
    }
    return { ok: true as const };
  });

  // The language of the platform's own words (a native menu, native dialogs): the stored choice (mirrored from the
  // renderer over `locale:set`) or, for "System default", the operating system's languages. Loading is a dynamic
  // import of two small files, never a reason to fail.
  async function refreshLocale(): Promise<void> {
    setMainLocale(await loadMainLocale(resolveLocale(settings.localePreference, platform.systemLanguages())));
  }

  ipcMain.handle('locale:set', async (_event, { preference }) => {
    if (preference === settings.localePreference) {
      return { saved: true };
    }
    settings = { ...settings, localePreference: preference };
    const saved = writeSettings();
    await refreshLocale();
    platform.page.refreshChrome();
    return { saved };
  });

  // A project the app has been asked to open in the page it is about to load,
  // set by `project:close` when somebody picks a different project, since letting
  // go of one is done by reloading the page and the choice has to outlive that.
  // Consumed on read.
  let pendingProject: string | undefined = undefined;

  // The project the renderer should pick up as it mounts, or undefined, which is the
  // welcome screen, and is what a cold start gets.
  //
  // Three ways a renderer can come up wanting a project:
  //   - it was told to: somebody chose one from the menu, and the page was
  //     reloaded to let go of the last one (`pendingProject`).
  //   - it reloaded but this process didn't: a Vite full page reload, "Reload
  //     Window Only" in dev, or a browser tab's own reload. openProjectRoot is
  //     still in memory, so use it, where the platform says a reload keeps the
  //     project. A window that a PERSON closed clears that memory (`pageClosed`),
  //     because closing a window is not reloading it: the next one is a fresh
  //     start and must land on the welcome screen.
  //   - the whole process restarted ("Reload All Code"), and memory is gone:
  //     `stopForRelaunch` left the path in a file. Consumed on read, so a later cold
  //     start doesn't silently skip the welcome screen.
  // The project the renderer will pick up, without consuming it: what the boot seed carries to the first render and
  // what the early dev-server start works on. `project:pending` below is the consuming read.
  function peekPendingProject(): string | undefined {
    if (pendingProject && fs.existsSync(pendingProject)) {
      return pendingProject;
    }
    if (!platform.page.reloadKeepsProject()) {
      return undefined;
    }
    if (openProjectRoot && fs.existsSync(openProjectRoot)) {
      return openProjectRoot;
    }
    try {
      const input: unknown = JSON.parse(readSource(reopenFile()));
      const reopenPath = parseOptionalString(toRecord(input)?.['path']) || undefined;
      return reopenPath && fs.existsSync(reopenPath) ? reopenPath : undefined;
    } catch {
      return undefined;
    }
  }

  ipcMain.handle('project:pending', () => {
    const found = peekPendingProject();
    pendingProject = undefined;
    try {
      // Consumed on read, so a later cold start doesn't silently skip the welcome screen.
      fs.rmSync(reopenFile(), { force: true });
    } catch {
      /* non-fatal */
    }
    return found;
  });

  // Native clipboard actions on the focused element, requested by the renderer
  // when a menu Copy/Paste lands while a text field has focus.
  ipcMain.handle('native:copy', () => {
    platform.page.edit('copy');
    return { ok: true as const };
  });
  ipcMain.handle('native:paste', () => {
    platform.page.edit('paste');
    return { ok: true as const };
  });
  // Undo INSIDE a field. ⌘Z is a menu accelerator, so the key never reaches the
  // page and a text field's own undo never runs; this is the app handing it
  // back when that is what the shortcut meant.
  ipcMain.handle('native:undo', () => {
    platform.page.edit('undo');
    return { ok: true as const };
  });
  ipcMain.handle('native:redo', () => {
    platform.page.edit('redo');
    return { ok: true as const };
  });

  let bootStore: BootStore | undefined;
  function boot(): BootStore {
    bootStore ??= createBootStore(userData(), { now: Date.now, setTimer: setTimeout, clearTimer: (timer) => clearTimeout(timer) }, (projectPath) =>
      fs.existsSync(projectPath),
    );
    return bootStore;
  }

  function startEarlyProject(): void {
    const earlyProject = peekPendingProject();
    if (earlyProject !== undefined) {
      // Same containment the renderer's watch:start would set; the renderer's own call follows and replaces it.
      noteProjectRoot(earlyProject);
      startProjectPreview(devServers, thumbnails, earlyProject).catch((error: unknown) => {
        console.warn('[startup] the early preview start failed; the renderer asks again:', error instanceof Error ? error.message : String(error));
      });
    }
  }

  function removeLegacyShots(): void {
    // Version 1.0.22 kept photographs of components in userData; the palette now shows live frames.
    removeLegacyComponentShots(userData()).then(
      (removed) => {
        if (removed !== undefined) {
          console.info(
            `[component-shots] removed the old photograph cache: ${removed.filesRemoved} files, ${removed.foldersRemoved} folders; ${removed.foldersKept} folders kept`,
          );
        }
      },
      (error: unknown) => console.warn('[component-shots] the old photograph cache was not removed:', error instanceof Error ? error.message : String(error)),
    );
  }

  // Everything a project had running, let go of. The page reloads after this,
  // which is the only way to be sure nothing of the last project is still being
  // held (a page half-loaded, an undo stack, a watcher, a shell), and none of
  // this survives the reload on its own: a pty outlives the page that opened
  // it, and the dev server outlives everything.
  ipcMain.handle('project:close', async (_event, next) => {
    pendingProject = typeof next === 'string' && next ? next : undefined;
    codeIntel.stop();
    devServers.stop();
    stopAllServices();
    stopAllPreviews();
    cleanupTerminals();
    aiServices.stopAll();
    aiServices.invalidateMentions();
    fileExplorer.stopWatching();
    for (const cache of Object.values(PROJECT_CACHES)) {
      cache.release();
    }
    // Every install, command and agent setup still running ends with the project (processRunner.ts).
    cancelAllEmDashInstalls();
    cancelPendingSignIns();
    void stopAllProcesses();
    stopWatchingProject();
    // Nothing is open, so nothing is in reach: the asset route and the
    // terminals both scope themselves to this.
    forgetProjectRoot();
    // The page starts over. Done here rather than in the renderer because it
    // is the same act as the teardown above: the renderer holds a page, an undo
    // stack and forty pieces of state that belong to the project just closed, and
    // none of it should be in the page that opens the next one.
    platform.page.reload();
    return { ok: true as const };
  });

  // ---------------------------------------------------------------------------
  // Folders from outside the app: the icon, the command line, a second launch (electron/project/folderOpen.ts)
  // ---------------------------------------------------------------------------

  // A folder with sites inside takes a search to answer, so answers go out one at a time, in the order the folders came.
  const answerInTurn = createSerialQueue();
  const folderQueue = createFolderOpenQueue((folder) => {
    platform.page.bringForward();
    answerInTurn(async () => {
      const choice = await folderOpenChoice(folder);
      if (folderQueue.listening()) {
        send('project:folderOpened', choice);
      } else {
        // The page went away while the folder was read: the next one takes it.
        folderQueue.add(folder);
      }
    }).catch((error: unknown) => console.error('[folder-open] the folder could not be read:', folder, error));
  });

  function receiveFolder(folder: string): void {
    const arrival = folderQueue.add(folder);
    if (arrival === 'full') {
      console.warn('[folder-open] too many folders are waiting for the window; this one was not opened:', folder);
    }
    if (arrival === 'delivered') {
      return;
    }
    // Held for the page to take as it mounts. A platform that keeps running with no window makes one for it.
    platform.page.ensureShown();
  }

  ipcMain.handle('project:takeOpenedFolders', () => {
    const folders = folderQueue.take();
    return answerInTurn(() => Promise.all(folders.map((folder) => folderOpenChoice(folder))));
  });

  // ---------------------------------------------------------------------------
  // Settings
  //
  // One file, read once at startup and written on every change. Only the app's
  // own preferences live here; anything about a project belongs to the project.
  // ---------------------------------------------------------------------------

  let settings: AppSettings = { ...SETTINGS_DEFAULTS };
  let usageCountInFlight: AbortController | undefined;

  const settingsFile = (): string => path.join(userData(), 'settings.json');

  function readSettings(): AppSettings {
    if (!fs.existsSync(settingsFile())) {
      return { ...SETTINGS_DEFAULTS };
    }
    try {
      const input: unknown = JSON.parse(readSource(settingsFile()));
      return parseSettings(input);
    } catch {
      // A damaged preference file must never silently re-enable usage counts.
      return { ...SETTINGS_DEFAULTS, usageCountsEnabled: false };
    }
  }

  /** The settings with the percentage set, or removed for the agent's default (an exact optional property is absent, never undefined). */
  function withAutoCompactPercent(current: AppSettings, percent: number | undefined): AppSettings {
    const kept = Object.fromEntries(Object.entries(current).filter(([key]) => key !== 'aiAutoCompactPercent'));
    return parseSettings(percent === undefined ? kept : { ...kept, aiAutoCompactPercent: percent });
  }

  function writeSettings(): boolean {
    try {
      fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2), 'utf8');
      return true;
    } catch {
      return false;
    }
  }

  // Preferences apply immediately; replies distinguish session changes from saved ones.
  const publicSettings = () => ({
    sound: settings.sound,
    usageCountsEnabled: settings.usageCountsEnabled,
    appsPersonHidden: settings.appsPersonHidden,
    aiAskBeforeTrust: settings.aiAskBeforeTrust,
    aiTrackChanges: settings.aiTrackChanges,
    aiReviewChanges: settings.aiReviewChanges,
    codeChips: settings.codeChips,
    showServerStatus: settings.showServerStatus,
    formatOnSave: settings.formatOnSave,
  });
  ipcMain.handle('settings:get', publicSettings);
  ipcMain.handle('settings:set', (_event, { setting, enabled }) => {
    let saved: boolean;
    if (setting === 'sound') {
      settings = { ...settings, sound: enabled };
      saved = writeSettings();
      send('menu:sound', enabled);
    } else if (setting === 'aiAskBeforeTrust') {
      settings = { ...settings, aiAskBeforeTrust: enabled };
      saved = writeSettings();
    } else if (setting === 'aiTrackChanges') {
      settings = { ...settings, aiTrackChanges: enabled };
      saved = writeSettings();
    } else if (setting === 'aiReviewChanges') {
      settings = { ...settings, aiReviewChanges: enabled };
      saved = writeSettings();
    } else if (setting === 'codeChips') {
      settings = { ...settings, codeChips: enabled };
      saved = writeSettings();
    } else if (setting === 'showServerStatus') {
      settings = { ...settings, showServerStatus: enabled };
      saved = writeSettings();
    } else if (setting === 'formatOnSave') {
      settings = { ...settings, formatOnSave: enabled };
      saved = writeSettings();
    } else if (setting === 'appsPersonHidden') {
      settings = { ...settings, appsPersonHidden: enabled };
      saved = writeSettings();
      // Running apps hear what `person.get` answers now.
      send('apps:personChanged', {});
    } else {
      saved = setUsageCountsEnabled(enabled);
    }
    return { ...publicSettings(), saved };
  });

  function setUsageCountsEnabled(enabled: boolean): boolean {
    if (!enabled) {
      usageCountInFlight?.abort();
    }
    settings = { ...settings, usageCountsEnabled: enabled };
    const saved = writeSettings();
    if (!saved) {
      platform.dialogs
        .showMessageBox({
          type: 'warning',
          title: translateMain('dialog.privacy.notSaved.title'),
          message: translateMain('dialog.privacy.notSaved.message'),
          detail: translateMain('dialog.privacy.notSaved.detail'),
        })
        .catch((error: unknown) => console.warn('[settings] the privacy choice was not saved, and the notice could not be shown:', error));
    }
    if (enabled && watcher) {
      noteUsageActivity();
    }
    return saved;
  }

  function noteUsageActivity(): void {
    const day = usageDay(new Date());
    if (
      !shouldCountUsage(
        {
          packaged,
          enabled: settings.usageCountsEnabled,
          noticeVersion: settings.usageNoticeVersion,
          lastAttemptDay: settings.usageLastAttemptDay,
        },
        day,
      )
    ) {
      return;
    }
    if (usageCountInFlight) {
      return;
    }
    const controller = new AbortController();
    usageCountInFlight = controller;
    // Save the attempt before sending so reopening projects cannot produce
    // duplicate counts if the server accepted a request but its reply was lost.
    settings = { ...settings, usageLastAttemptDay: day };
    if (!writeSettings()) {
      usageCountInFlight = undefined;
      return;
    }
    void sendUsageCount({ signal: controller.signal }, fetch).finally(() => {
      if (usageCountInFlight === controller) {
        usageCountInFlight = undefined;
      }
    });
  }

  async function showUsageNotice(): Promise<void> {
    if (!packaged || settings.usageNoticeVersion >= USAGE_NOTICE_VERSION) {
      return;
    }
    try {
      const answer = await platform.dialogs.showMessageBox({
        type: 'info',
        title: translateMain('dialog.usage.title'),
        message: translateMain('dialog.usage.message'),
        detail: translateMain('dialog.usage.detail'),
        buttons: [translateMain('dialog.usage.continue')],
        checkboxLabel: translateMain('dialog.usage.optOut'),
        checkboxChecked: !settings.usageCountsEnabled,
      });
      settings = {
        ...settings,
        usageCountsEnabled: !answer.checkboxChecked,
        usageNoticeVersion: USAGE_NOTICE_VERSION,
      };
      writeSettings();
      platform.page.refreshChrome();
      if (watcher) {
        noteUsageActivity();
      }
    } catch (error: unknown) {
      // If the notice could not be shown, the version stays old and no count is sent.
      console.warn('Could not show usage notice:', error);
    }
  }

  // ---------------------------------------------------------------------------
  // Recent projects (their pictures: handlers/thumbnails.ts)
  // ---------------------------------------------------------------------------

  const recentsFile = (): string => path.join(userData(), 'recents.json');

  function readRecents(): RecentProject[] {
    try {
      const input: unknown = JSON.parse(readSource(recentsFile()));
      return parseRecents(input);
    } catch {
      return [];
    }
  }

  function writeRecents(list: readonly RecentProject[]): void {
    try {
      fs.writeFileSync(recentsFile(), JSON.stringify(list, null, 2), 'utf8');
    } catch {
      /* non-fatal */
    }
  }

  ipcMain.handle('recents:list', async () => {
    // Drop entries whose folder is gone or no longer looks like an Astro project.
    const list = readRecents().filter((recent) => {
      try {
        return fs.existsSync(recent.path) && isAstroProject(recent.path);
      } catch {
        return false;
      }
    });
    const data = userData();
    return list.map((recent) => {
      // `stale` compares the picture against the files it was taken from, so a
      // project edited in another editor (or by a teammate, through git) says
      // so on the card instead of showing last month's homepage as if it were
      // today's.
      let stale = true;
      let thumb: string | undefined = undefined;
      try {
        thumb = thumbs.readThumb(data, recent.path) ?? undefined;
        stale = thumbs.isStale(data, recent.path);
      } catch {
        /* card renders a placeholder */
      }
      return { ...recent, thumb, stale: !!stale, canRefresh: hasDependencies(recent.path) };
    });
  });

  ipcMain.handle('recents:add', async (_event, projectPath) => {
    const list = readRecents().filter((recent) => !sameFilesystemPath(recent.path, projectPath));
    list.unshift({
      path: projectPath,
      name: path.basename(projectPath),
      openedAt: Date.now(),
    });
    writeRecents(list.slice(0, 12));
    // The system's own recent lists (the Dock menu, the taskbar); picking one there comes back as a folder to open.
    platform.shell.noteRecentProject(projectPath);
    return { ok: true as const };
  });

  ipcMain.handle('recents:remove', async (_event, projectPath) => {
    writeRecents(readRecents().filter((recent) => !sameFilesystemPath(recent.path, projectPath)));
    // The picture and the note about when it was taken both go.
    thumbs.forget(userData(), projectPath);
    return { ok: true as const };
  });

  // ---------------------------------------------------------------------------
  // File watching: reflect external edits back into the app
  // ---------------------------------------------------------------------------

  let watcher: ReturnType<typeof watchProject> | undefined;
  // The Instructions panel's own watcher: root and dot-folder Markdown the source watcher never sees.
  let instructionsWatcher: ReturnType<typeof watchInstructions> | undefined;
  // The configs, lockfiles and install markers a running dev server never loads (preview/restartWatcher.ts).
  let restartWatcher: ReturnType<typeof watchRestartTriggers> | undefined;
  // Webstudio's own installs hold the preview's restart back until they end (preview/installActivity.ts).
  setInstallActivityListener((change) => send('dev:projectChange', change));

  // A compile error replaces the site with the dev server's own error screen, and
  // that screen carries no HMR client, so when the mistake is fixed, nothing in
  // the preview hears about it and it sits on the error until someone presses
  // refresh. The app's own writes are deliberately invisible to the watcher
  // below, so this is the one place that sees every one of them: say that the
  // site may have changed, and let the renderer go and ask (see `dev:probe`).
  // `external`: the change came from outside the app: an editor, a script, a
  // git checkout. The canvas hears about the app's own writes through the dev
  // server's HMR socket and patches itself; an outside change reaches it the
  // same way, when that socket is still listening. This flag is what lets the
  // app tell the canvas directly as well, so a socket that has gone quiet is no
  // longer the difference between seeing your edit and pressing refresh.
  let pageChangeTimer: ReturnType<typeof setTimeout> | undefined;
  let pageChangeExternal = false;
  function notePageMayHaveChanged(external = false): void {
    pageChangeExternal = pageChangeExternal || external;
    clearTimeout(pageChangeTimer);
    pageChangeTimer = setTimeout(() => {
      const wasExternal = pageChangeExternal;
      pageChangeExternal = false;
      send('page:maybe-changed', { external: wasExternal });
    }, 200);
  }

  // The app changed a project file: its own text write (through the file's
  // actor), or a move, rename or delete. The canvas may need to hear of it.
  function noteAppWrite(file?: string): void {
    notePageMayHaveChanged();
    if (file !== undefined) {
      devServers.touch(file);
    }
  }

  // The document actors (plan §2 layer 2): from step 5 every
  // write of project text goes through them (documentWrites.ts). Telemetry (plan
  // §9a) is one structured line per outcome on stdout, with hashed paths.
  installDocumentHost({
    documents: createNodeDocumentActors({
      log: (line) => console.info(line),
      schedule: (task) => setImmediate(task),
    }),
    noteWrite: noteAppWrite,
  });
  const documents = documentHost().documents;

  // Whether a watcher event is the app hearing its own write come back (plan
  // §11.9): the file holds exactly the bytes its actor last wrote. That is a
  // question about bytes, never about elapsed time: an editor's save a moment
  // after the app's holds other bytes, and is heard. A save's temporary file and
  // its lock file (atomicWrite.ts) are the app's own too: they exist only while
  // the actor writes. A move, rename or delete is heard like an outside change;
  // the one read each listener then makes finds what the app already has.
  const isSelfWrite = (full: string): boolean => {
    if (isAtomicTemporary(full)) {
      return true;
    }
    return documents.echoes(path.resolve(full));
  };

  ipcMain.handle('watch:start', async (_event, projectPath) => {
    stopWatchingProject();
    noteProjectRoot(projectPath);
    if (!fs.existsSync(path.join(projectPath, 'src'))) {
      return { ok: false as const };
    }
    watcher = watchProject({
      projectPath,
      send,
      isSelfWrite,
      noteExternalChange: (changed) => documents.noteExternalChange(changed),
      notePageMayHaveChanged,
      scheduleThumb: (watched, delayMs) => thumbnails.schedule(watched, delayMs),
      mediaPattern: MEDIA_EXT,
    });
    try {
      instructionsWatcher = watchInstructions({
        projectPath,
        send,
        isSelfWrite,
        noteExternalChange: (changed) => documents.noteExternalChange(changed),
      });
    } catch (error: unknown) {
      // Without it the panel still lists on open and on focus; the editor keeps working.
      console.warn(`Instructions watcher unavailable: ${String(error)}`);
    }
    // Without it the preview is not restarted after a config or package change; Restart preview still is. A package
    // change also re-reads the content config (an install run in Webstudio's terminal is picked up with no reload).
    restartWatcher = watchRestartTriggers({ projectPath: fs.realpathSync(projectPath), send: dependencyAwareSend(send, projectPath) });
    // An open (a reload of the whole app included) reads the packages as they are now, never what a reader held before.
    stopService(projectPath);
    noteUsageActivity();
    return { ok: true as const };
  });

  function stopWatchingProject(): void {
    watcher?.close();
    watcher = undefined;
    instructionsWatcher?.close();
    instructionsWatcher = undefined;
    restartWatcher?.close();
    restartWatcher = undefined;
    clearTimeout(pageChangeTimer);
    pageChangeTimer = undefined;
    pageChangeExternal = false;
    thumbnails.stop();
    documents.clear();
  }

  // ---------------------------------------------------------------------------
  // IPC handler modules
  //
  // Each module registers its channels with what it uses of this file, a Pick
  // of one host (handlers/mainHost.ts). Registration runs as the services are
  // made, before any page can invoke anything.
  // ---------------------------------------------------------------------------

  // The host's failures are told in the person's language too.
  setHostTranslator(translateMain);
  const preferences = createPreferenceStore({ now: Date.now, setTimer: setTimeout, clearTimer: (timer) => clearTimeout(timer) }, userData);
  const host: MainHost = {
    ipcMain,
    assertInProject,
    clipboard: platform.clipboard,
    documents,
    noteAppWrite,
    noteProjectRoot,
    openProject: () => openProjectRoot,
    readTrailingSlash: (projectPath) => devServers.readTrailingSlash(projectPath),
    send,
    sendToOthers: channels.sendToOthers,
    shell: platform.shell,
    showOpenDialog: (options) => platform.dialogs.showOpenDialog(options),
  };
  registerAssetHandlers(host);
  // What a browser's page asks in place of a window, and the preferences kept for every client.
  registerPageHostHandlers(host, {
    remote: platform.remote,
    paths: platform.paths,
    recentProjects: () => readRecents().map((recent) => recent.path),
    preferences,
  });
  const rest = createRestKeeper();
  registerRestHandlers(host, rest, platform.shell);
  // The AI chat panel: its agents start on a prompt, never at load.
  const shrinkImage = platform.capture.shrinkImage;
  const aiServices = registerAiHandlers(host, {
    userData,
    version: () => platform.version(),
    claudeBilling,
    askBeforeTrust: () => settings.aiAskBeforeTrust,
    trackChanges: () => settings.aiTrackChanges,
    autoCompact: {
      get: () => settings.aiAutoCompactPercent,
      set: (percent) => {
        settings = withAutoCompactPercent(settings, percent);
        return writeSettings();
      },
    },
    isForeground: () => platform.page.isForeground(),
    // Without a decoder a sent image gets no small preview, and the transcript shows its plain label.
    ...(shrinkImage === undefined ? {} : { thumbnails: createAttachmentThumbnails(shrinkImage) }),
  });
  registerAuditHandlers(host, { measurePage: platform.capture.measurePage });
  registerCmsHandlers(host);
  registerCmsConstantHandlers(host);
  registerDynamicComponentHandlers(host);
  registerComponentHandlers(host);
  registerStyleMoveHandlers(host, new StyleMoveJournals(userData, (projectRoot) => projectFoldersFor(projectRoot, 'components')));
  registerContentHandlers(host, {
    restartForNewContentConfig: (devUrl) => devServers.restartForNewContentConfig(devUrl),
    dependenciesInstalling: (projectPath) => dependencyInstalls()?.output(projectPath).running === true,
    sheetFetch: safeFetch,
    devUrlOf: (projectPath) => {
      const server = devServers.current();
      return server !== undefined && server.external !== true && sameFilesystemPath(server.projectPath, projectPath) ? server.url : undefined;
    },
    feedNetwork: (projectPath) =>
      desktopFeedNetwork(() => {
        const server = devServers.current();
        return server !== undefined && server.external !== true && sameFilesystemPath(server.projectPath, projectPath) ? server.url : undefined;
      }),
  });
  registerCssVariableHandlers(host);
  registerBreakpointSyncHandlers(host);
  registerGitHandlers(host);
  registerGitRepositoryHandlers(host);
  registerImageConversionHandler(host);
  registerPageHandlers(host, { current: () => devServers.current(), restart: (projectPath) => devServers.restartForNewIntegration(projectPath) });
  registerDesignModeHandlers(host, { appDataRoot: userData(), onQuit: (listener) => platform.lifecycle.onWillQuit(listener), platform: process.platform }); // Design mode (experimental): docs/design-mode/REMOVE.md
  registerPageTemplateHandlers(
    host,
    {
      restartForNewContentConfig: (devUrl) => devServers.restartForNewContentConfig(devUrl),
      restartForProjectEnv: (projectPath) => devServers.restartForProjectEnv(projectPath),
    },
    cmsConnections,
  );
  registerPreviewHandlers(host);
  registerProjectHandlers(host);
  registerDependencyHandlers(host);
  registerGitHubStartHandlers(host);
  registerProjectMetadataHandlers(host);
  registerInstructionHandlers(host);
  registerAgentHandlers(host);
  registerSecretsHandlers(host);
  registerRestSourceHandlers(host, (projectPath) => {
    const server = devServers.current();
    return server !== undefined && path.resolve(server.projectPath) === path.resolve(projectPath) ? server.url : undefined;
  });
  registerMcpHandlers(host);
  registerSeoHandlers(host, { devServer: () => devServers.current() });
  registerFontHandlers(host, desktopFontServices(platform.utility, userData()));
  registerRedirectsHandlers(host);
  registerConfigOptionsHandlers(host);
  registerSettingTraceHandlers(host);
  registerPackagesHandlers(host, { userData });
  registerPublishHandlers(host, deployLinks);
  registerCmsConnectionHandlers(host, cmsConnections, new SanityLogin(cmsConnections));
  registerMediaHostingHandlers(host, mediaConnections);
  // App settings' secrets are sealed by the operating system too, in a folder of
  // the user data, never in the project (electron/project/appSettingsStore.ts).
  registerAppsHandlers(host, {
    build: packaged ? 'release' : 'development',
    localStorageDirectory: (project) => desktopLocalStorageDirectory(userData(), project),
    openBrowser: (url) => platform.shell.openExternal(url),
    version: () => platform.version(),
    uploads: () => path.join(userData(), 'app-uploads'),
    vault: {
      directory: () => path.join(userData(), 'app-secrets'),
      seal: {
        refusal: () => (platform.secrets.available() ? undefined : translateMain('error.server.secretsUnavailable')),
        seal: (value) => platform.secrets.encrypt(value).toString('base64'),
        open: (sealed) => platform.secrets.decrypt(Buffer.from(sealed, 'base64')),
      },
    },
  });
  registerStudioHandlers(host, platform.build, () => platform.version());
  registerProjectScanHandlers(host);
  registerStyleSourceHandlers(host);
  registerAppPageFilesHandlers(host);
  registerSelectorHandlers(host);
  registerRoleHandlers(host, githubIdentity);
  registerAppDataHandlers(host, {
    userData,
    identity: githubIdentity,
    personHidden: () => settings.appsPersonHidden,
    version: () => platform.version(),
  });
  registerDevServerHandlers({ ipcMain, devServers, thumbnails });
  registerThumbnailHandlers({ ipcMain, thumbnails, userDataPath: userData });
  // The Files panel. Its guard holds a close or quit while the editor has unsaved text; once the renderer settles it,
  // the platform goes on with the close or the quit that waited.
  const fileExplorer = registerFileExplorerHandlers(host, {
    closeAfterSettle: () => platform.page.closeAfterSettle(),
    keepOpen: () => platform.page.keepOpen(),
  });
  // The code editor's intelligence: a separate process, started by the first question about a code file. Formatting with
  // the project's Prettier starts its own short-lived process per request.
  const codeIntel = registerCodeIntelHandlers(host, { spawn: () => intelligenceProcess(platform.utility), utility: platform.utility });
  // The project's formatter and Prettier's Astro support (docs/formatting.md); formatting itself is `code:format`.
  registerFormattingHandlers(host);
  // The audits the project keeps in its own ESLint, Stylelint and Lighthouse CI (docs/lint-audits.md).
  registerLintAuditsHandlers(host);
  // Dictation's model lives in the app data folder, never in a project; the download runs only when the person agreed to it.
  registerDictationHandlers(host, { root: () => whisperRoot(userData()), fetch: (url, init) => fetch(url, init) });

  // ---------------------------------------------------------------------------
  // `webstudio://` links (docs/deep-links.md, electron/project/deepLink/). A link only ever shows the
  // app's confirmation dialog; nothing is downloaded or opened before the person says Open.
  // ---------------------------------------------------------------------------

  const deepLinks = createDeepLinkService({
    now: Date.now,
    send: (message) => send('deepLink:message', message),
    showWindow: () => platform.page.ensureShown(),
    recentProjects: () => readRecents().map((recent) => recent.path),
    remoteOf: async (folder) => {
      try {
        return (await git(folder, ['config', '--get', 'remote.origin.url'], { timeout: 5_000 })).stdout.trim() || undefined;
      } catch {
        return undefined;
      }
    },
    projectsRoot: () => path.join(platform.paths.documents(), 'Webstudio'), // i18n-ignore: the product's folder name.
    exists: (target) => fs.existsSync(target),
    folderChoice: (folder) => folderOpenChoice(folder),
    newId: () => randomBytes(16).toString('hex'),
    makeFolder: (target) => fs.mkdirSync(target, { recursive: true }),
    realpath: (target) => fs.realpathSync.native(target),
    isDirectory: (target) => fs.statSync(target).isDirectory(),
    runGit: (cwd, args, options) => git(cwd, args, options),
    transport: PRODUCTION_TRANSPORT,
    environment: () => process.env,
    log: (message) => console.warn(message),
  });
  registerDeepLinkHandlers(host, deepLinks, (projectPath, args) => git(projectPath, args, { timeout: 5_000 }));

  return {
    devServers,
    openProject: () => openProjectRoot,
    inOpenProject,
    loadSettings: () => {
      settings = readSettings();
    },
    previewUpstreams: () => {
      const dev = devServers.current()?.url;
      const previews = [...previewServers.values()].map((preview) => preview.url);
      return dev === undefined ? previews : [dev, ...previews];
    },
    readSettings,
    readRecents,
    httpCacheCleanup: {
      doneVersion: () => settings.httpCacheCleanupVersion,
      remember: (version) => {
        settings = { ...settings, httpCacheCleanupVersion: version };
        if (!writeSettings()) {
          console.warn('[startup] the HTTP cache cleanup was not remembered; it runs again next launch');
        }
      },
    },
    boot,
    bootSeed: () => boot().payload(peekPendingProject()),
    preferences: () => Object.fromEntries(preferences.all()),
    peekPendingProject,
    setPendingProject: (projectPath) => {
      pendingProject = projectPath;
    },
    startEarlyProject,
    refreshLocale,
    showUsageNotice,
    removeLegacyShots,
    registerSendChannels: () => {
      // Terminals open in the project the app has open: same reach as the asset
      // route, which is what `openProjectRoot` already scopes.
      registerTerminalHandlers({ ipcMain: channels, send, projectRoot: () => openProjectRoot, dataFolder: userData });
      registerAiSendChannels(channels, aiServices.host);
    },
    noteWindowFocus: () => {
      if (watcher) {
        noteUsageActivity();
      }
    },
    receiveFolder,
    receiveDeepLink: (raw) => deepLinks.receive(raw),
    rest,
    holdArrivals: () => {
      folderQueue.hold();
      deepLinks.hold();
    },
    holdClose: () => fileExplorer.holdClose(),
    stopWatchingProject,
    heldForProject: () => ({
      ...Object.fromEntries(Object.entries(PROJECT_CACHES).map(([name, cache]) => [name, cache.size()])),
      mentions: aiServices.mentionsHeld(),
      terminals: terminalsKept(),
      watchers: [watcher, instructionsWatcher, restartWatcher].filter((each) => each !== undefined).length,
    }),
    pageClosed: () => {
      forgetProjectRoot();
      folderQueue.hold();
      deepLinks.hold();
      stopWatchingProject();
      fileExplorer.stopWatching();
      codeIntel.stop();
      devServers.stop();
      stopAllServices();
      stopAllPreviews();
      cleanupTerminals();
    },
    allPagesClosed: () => {
      devServers.stop();
      // The pty ids are keyed to the page that opened them, so a surviving shell
      // could never be reached again.
      cleanupTerminals();
    },
    stopForQuit: () => {
      preferences.flush();
      stopWatchingProject();
      devServers.stop();
      stopAllServices();
      stopAllPreviews();
      cleanupTerminals();
      aiServices.stopAll();
      fileExplorer.stopWatching();
      codeIntel.stop();
      cancelAllEmDashInstalls();
    },
    childrenRunning: () => processesRunning() + ownedProcessesRunning(),
    stopChildren: async () => {
      await Promise.all([stopAllProcesses(), stopAllOwnedProcesses()]);
    },
    stopForRelaunch,
  };
}
