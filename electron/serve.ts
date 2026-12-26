// The headless server's entry: the editor's services with no window and no Electron, serving the interface to a
// browser on this computer (docs/plans/thin-client.md).
//
//   bun run serve -- [project-folder] [--port=<n>] [--user-data=<folder>] [--secret-key=file] [--shell]
//
// What the command line leaves unsaid comes from the settings file, `webstudio.toml` in the user data folder
// (desktop/bridge/settingsFile.ts): the port, the project, and for a server with no window the address it listens on
// and the name other computers open it by.
//
// It starts the same services Electron's main.ts starts (core/appServices.ts), on plain Node's PlatformHost
// (host/nodeHost.ts) and a channel registry over WebSockets (http/pageChannels.ts), then prints the address to
// open. The address carries a token that works once; the page that presents it gets the session
// (http/localAccess.ts). It listens on loopback only, unless the settings file names another address.
//
// For the desktop shell (desktop/README.md, "What the server must do") it also prints one line of JSON once it
// answers, `{"type":"webstudio-ready","url":…,"handOffToken":…}`, takes a later launch's folder or link at
// POST /shell/open, keeps to one port from launch to launch, and stops in order on SIGTERM and SIGINT with
// everything it started. With `--shell` it is the desktop app's server: the launcher (desktop/launcher) starts it,
// writes the window's address on its standard input, and the window and the server then end together
// (host/shellWindow.ts over desktop/bridge/shellSession.ts).
//
// Runtime: nothing here is Node-only by intent. It runs under Node 22.18 or later as built; what Bun still
// lacks for it is said in the plan's findings.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createShellUpdates } from './app/shellUpdates';
import { createSpeechRecogniser, forkRecogniser, systemRecogniserClock } from './app/dictationRecogniser';
import { whisperRoot } from './app/dictationStore';
import { releaseServerRecord, writeServerRecord, type ServerRecord } from '../desktop/bridge/instanceRecord';
import { formatFirstFrameLine, formatReadyLine } from '../desktop/bridge/launchProtocol';
import { defaultDataFolder } from '../desktop/bridge/appFolder';
import { OPERATING_SYSTEM } from '../desktop/bridge/operatingSystem';
import { referenceTo } from '../desktop/bridge/processes';
import { ensureClientKey, isLoopbackHost, readSettings, type WebstudioSettings } from '../desktop/bridge/settingsFile';
import { forgetAllocatorVariables } from '../desktop/bridge/serverAllocator';
import { isBrowserLink } from './app/windowSecurity';
import { createAppServices, type AppServices } from './core/appServices';
import type { ChannelRegistry } from './host/channelRegistry';
import { createPageAsks } from './host/pageAsks';
import type { PlatformHost, PlatformPage } from './host/platformHost';
import { keyringRunner, nodePlatformHost } from './host/nodeHost';
import { appVersion } from './host/node/hostPaths';
import { startIdleRelease } from './host/node/idleRelease';
import { openWithSystem } from './host/node/systemOpener';
import { makeUploadsFolder } from './host/node/uploadsFolder';
import { recordMicrophone } from './host/node/microphoneRecorder';
import { createShellWindow, type ShellWindow } from './host/shellWindow';
import { startEditorServer, type EditorServer, type HandOff } from './http/editorServer';
import { isWakingEvent } from './http/restRoute';
import { PAGE_ROUTES, REST_QUERY } from '../shared/ipc/wireProtocol';
import { createPageChannels, type PageChannels } from './http/pageChannels';
import { createPreviewProxy, type PreviewProxy } from './http/previewProxy';
import { openSessionSecret } from './http/sessionSecret';
import { importElectronSecrets, type ImportedSecret } from './app/secretImport';
import { translateMain } from './lib/mainLocale';
import { readRemotePicture } from './http/remotePicture';
import { RUNTIME_PATHS } from './lib/runtimePaths';
import { isAstroProject } from './project/projectFiles';

/**
 * The port the interface is served on unless another program has it. The same at every launch, because a browser
 * keeps a page's own storage (panel sizes, the last tab) per address, port included. Unassigned by IANA, and not a
 * port a development tool defaults to.
 */
interface Arguments {
  readonly folder: string | undefined;
  /** Undefined: the settings file's. */
  readonly port: number | undefined;
  readonly userData: string | undefined;
  readonly secretKey: 'keyring' | 'file';
  /** `shell`: the desktop app's window is this server's one page, and the two end together. `none`: any browser's tab. */
  readonly window: 'shell' | 'none';
  /** The installed app's folder, which the desktop launcher names: where updates are configured and put. */
  readonly appFolder: string | undefined;
}

function parseArguments(argv: readonly string[]): Arguments {
  let folder: string | undefined = undefined;
  let port: number | undefined = undefined;
  let userData: string | undefined = undefined;
  // The environment says it too, for a server whose command line is not the caller's to write: the desktop app's is
  // in its manifest, and a measurement or a suite must not write to the person's keyring.
  let secretKey: Arguments['secretKey'] = process.env['WEBSTUDIO_SECRET_KEY'] === 'file' ? 'file' : 'keyring';
  let window: Arguments['window'] = 'none';
  let appFolder: string | undefined = undefined;
  for (const argument of argv) {
    if (argument.startsWith('--port=')) {
      port = Number(argument.slice('--port='.length));
      if (!Number.isInteger(port) || port < 0 || port > 65_535) {
        throw new Error(`--port takes a port number, not ${argument.slice('--port='.length)}`);
      }
    } else if (argument.startsWith('--user-data=')) {
      userData = path.resolve(argument.slice('--user-data='.length));
    } else if (argument === '--secret-key=file') {
      secretKey = 'file';
    } else if (argument.startsWith('--app-folder=')) {
      appFolder = path.resolve(argument.slice('--app-folder='.length));
    } else if (argument === '--shell') {
      window = 'shell';
    } else if (argument.startsWith('--')) {
      throw new Error(
        `Unknown option ${argument}. Usage: serve [project-folder] [--port=<n>] [--user-data=<folder>] [--secret-key=file] [--shell] [--app-folder=<folder>]`,
      );
    } else if (folder === undefined) {
      folder = path.resolve(argument);
    } else {
      throw new Error('One project folder at a time: this server holds one open project.');
    }
  }
  return { folder, port, userData, secretKey, window, appFolder };
}

/** A server to start: what the command line says, and the seams a suite starts the same server through (test/helpers/webstudio.ts). */
export interface ServeOptions {
  readonly folder: string | undefined;
  /** 0: any free port. */
  readonly port: number;
  readonly userData: string | undefined;
  readonly secretKey: 'keyring' | 'file';
  readonly shell?: ShellWindow;
  /** Where the server and its sites' proxies listen, and the name other computers open them by; loopback when absent. */
  readonly reachable?: { readonly host: string; readonly publicName: string; readonly https: boolean; readonly clientKey: string };
  /** The installed app the shell's server belongs to; absent for a server run any other way, which takes no update. */
  readonly appFolder?: string;
  /** The services asked to quit, after they were stopped or before. */
  readonly quit: () => void;
  readonly onFirstFrame?: () => void;
  readonly idleRelease?: ReturnType<typeof startIdleRelease>;
  /** The platform the services get, made from this computer's; this computer's when absent. */
  readonly platformOf?: (computer: PlatformHost, page: PlatformPage) => PlatformHost;
  /** Stands between the services and the pages' channels, to see what passes. */
  readonly registryOf?: (channels: PageChannels) => ChannelRegistry;
  /** Where the sites' proxies start looking for a port; the one after the server's when absent, 0 for any. */
  readonly previewFirstPort?: number;
  /** `none`: a page is offered neither this computer's microphone nor its browser, as a suite's must not be. */
  readonly reach?: 'computer' | 'none';
}

export interface Served {
  readonly services: AppServices;
  readonly platform: PlatformHost;
  readonly server: EditorServer;
  readonly previewOrigin: () => string | undefined;
  readonly uploadsRoot: string;
  /** The address that signs a browser in, once. */
  readonly link: () => string;
  /** Stops the server and everything the services started. */
  readonly close: () => Promise<void>;
}

async function tellUnopened(platform: PlatformHost, secrets: readonly ImportedSecret[]): Promise<void> {
  const names = secrets.map((secret) =>
    'name' in secret ? translateMain(`dialog.secretsImport.${secret.kind}`, { name: secret.name }) : translateMain(`dialog.secretsImport.${secret.kind}`),
  );
  await platform.dialogs.showMessageBox({
    type: 'warning',
    title: translateMain('dialog.secretsImport.title'),
    message: translateMain('dialog.secretsImport.message'),
    detail: [...new Set(names)].map((name) => `• ${name}`).join('\n'),
    buttons: [translateMain('dialog.usage.continue')],
  });
}

export async function startServe(given: ServeOptions): Promise<Served> {
  const { shell, idleRelease } = given;
  // Made as this function goes on; what is made first reaches the rest through these, never before they are set.
  let services: AppServices | undefined = undefined;
  let proxy: PreviewProxy | undefined = undefined;

  const channels = createPageChannels({
    toPage: (text) => proxy?.toPage(text) ?? text,
    toServer: (text) => proxy?.toServer(text) ?? text,
    // A site started since the last message gets its proxy before the message that names it leaves.
    beforeSend: () => {
      // Every message to a page is the server at work: memory is given back once that has stopped for a while.
      idleRelease?.touch();
      return proxy === undefined || services === undefined ? undefined : proxy.sync(services.previewUpstreams());
    },
    onBootSave: (text) => services?.boot().save(text),
    // Electron shows its window at the first frame, and so does the shell where its window starts hidden; a
    // browser's tab is on screen already.
    onFirstFrame: () => {
      shell?.firstFrame();
      given.onFirstFrame?.();
      // Once, to the first page on screen: which settings have to be entered again.
      const told = unopened;
      unopened = [];
      if (told.length > 0) {
        void tellUnopened(platform, told).then(imported.told, (error: unknown) => console.warn('[secrets] the notice was not shown:', error));
      }
    },
    // A resting page has no socket, so what it would have heard brings it back instead. A page still connected hears
    // it itself (its own watch wakes it, src/app/state/appPageIdle.ts).
    onEvent: (channel) => {
      if (isWakingEvent(channel) && channels.pages() === 0) {
        services?.rest.wake();
      }
    },
    onNoPage: () => services?.rest.wake(),
    onPagesChanged: (pages) => {
      if (pages === 0) {
        // Nobody is listening: what arrives from outside waits for the next page, as it does while a window loads.
        services?.holdArrivals();
      }
    },
  });
  const page: PlatformPage = {
    // A tab cannot say whether it is in front; an agent's notice is better sent once too often than not at all.
    isForeground: () => false,
    reload: () => channels.reloadPages(),
    // A browser's reload is the person asking for the same thing again: they land back in the project.
    reloadKeepsProject: () => true,
    bringForward: () => undefined,
    ensureShown: () => undefined,
    // A page's fields take the keys themselves: there is no native menu in front of them.
    edit: () => undefined,
    refreshChrome: () => undefined,
    // Closing a tab asks nobody; the page's own `beforeunload` is where unsaved text is held.
    closeAfterSettle: () => undefined,
    keepOpen: () => undefined,
    // A window knows whether it is in front, can come forward, and asks before it closes.
    ...shell?.page,
  };
  const uploadsRoot = makeUploadsFolder(given.userData);
  // A server with no installed app behind it has nothing to compare with: asked, it says so in the update popup.
  const updates = createShellUpdates({
    appFolder: shell === undefined ? undefined : given.appFolder,
    version: appVersion(),
    send: (event) => channels.send('update:state', event),
    restart: () => {
      shell?.restart();
      given.quit();
    },
    log: (line) => console.log(line),
    schedule: (task, delayMs) => {
      const timer = setTimeout(task, delayMs).unref();
      return () => clearTimeout(timer);
    },
    load: () => import('../desktop/update/updates'),
  });
  const computer = await nodePlatformHost({
    userData: given.userData,
    secretKey: given.secretKey,
    appPath: path.resolve(__dirname, '..', '..'),
    page,
    ...(shell === undefined ? {} : { shell: shell.bridge }),
    asks: createPageAsks(() => channels.askedPage()),
    askedClient: () => channels.askedPage()?.client,
    uploadsRoot,
    quit: given.quit,
    openInBrowser: () => (given.reach === 'none' ? undefined : openWithSystem(link())),
    updates,
  });
  const platform = given.platformOf?.(computer, page) ?? computer;
  const registry = given.registryOf?.(channels) ?? channels;
  // Before any store reads a file: what the Electron app sealed in this data folder is sealed again with our own key.
  const imported = await importElectronSecrets({
    userData: platform.paths.userData(),
    secrets: platform.secrets,
    host: { platform: process.platform, run: keyringRunner(given.secretKey) },
  });
  let unopened = imported.untold;
  const started = createAppServices(platform, registry);
  services = started;

  started.loadSettings();
  if (given.folder !== undefined) {
    openAtStart(started, given.folder);
  }
  started.startEarlyProject();
  await started.refreshLocale();
  started.removeLegacyShots();
  started.registerSendChannels();

  const link = (): string => `${server.origin}/?token=${server.access.linkToken()}`;
  const server = await startEditorServer({
    rendererRoot: path.dirname(RUNTIME_PATHS.rendererIndex),
    appFrameScript: fs.readFileSync(RUNTIME_PATHS.appFrameScript, 'utf8'),
    preferredPort: given.port,
    ...(given.reachable === undefined ? {} : given.reachable),
    channels,
    bootSeed: () => started.bootSeed(),
    preferences: () => started.preferences(),
    platform: process.platform,
    openProject: () => started.openProject(),
    inOpenProject: (file) => started.inOpenProject(file),
    modelRoot: () => whisperRoot(platform.paths.userData()),
    uploadsRoot,
    // The shell's webview on macOS and Windows has a microphone, and the system asks the person for it.
    ...(process.platform === 'linux' && given.reach !== 'none' ? { recordMicrophone } : {}),
    onHandOff: (request) => {
      takeHandOff(started, request, page);
      // A folder or a link waits for a page: a resting one comes back to take it.
      if (request.kind !== 'focus') {
        started.rest.wake();
      }
    },
    rest: started.rest,
    onLinkUsed: () => {
      // A second browser needs a link of its own. Only a person at a terminal is told: a log file must not hold a link that works.
      if (process.stdout.isTTY) {
        console.log(`  That link is used. For another browser on this computer:\n\n    ${link()}\n`);
      }
    },
    // Whisper in a process of its own, there only while somebody dictates (app/dictationRecogniser.ts).
    recogniser: createSpeechRecogniser({
      start: () => forkRecogniser(path.join(__dirname, 'app', 'dictationRecogniserChild.js')),
      modelRoot: () => whisperRoot(platform.paths.userData()),
      clock: systemRecogniserClock,
    }),
    // Kept in the data folder, so a page left open is still signed in after a restart (http/sessionSecret.ts).
    sessionSecret: openSessionSecret({ userData: platform.paths.userData(), seal: platform.secrets }),
    onSignedOut: () => {
      if (process.stdout.isTTY) {
        console.log(`  Every browser is signed out. To come back:\n\n    ${link()}\n`);
      }
    },
  });
  // A fresh process is given the way in itself: a new token each time, then on to the page named.
  const signedIn = (path: string): string => `${link()}&client=shell&then=${encodeURIComponent(path)}`;
  started.rest.attach({
    restingAddress: (id) => signedIn(`${PAGE_ROUTES.rest}?id=${id}`),
    returnAddress: (id) => signedIn(`/?${REST_QUERY}=${id}`),
    askedByShell: () => channels.askedPage()?.client === 'shell',
  });
  proxy = createPreviewProxy({
    frameScript: fs.readFileSync(RUNTIME_PATHS.frameScript, 'utf8'),
    sessionCookieName: server.access.cookieName,
    firstPort: given.previewFirstPort ?? server.port + 1,
    ...(given.reachable === undefined ? {} : { host: given.reachable.host, publicName: given.reachable.publicName, https: given.reachable.https }),
    onFrameFailure: (address) => registry.send('dev:preview-failed', address),
    readPicture: readRemotePicture,
    onSites: (sites) => channels.tellSites(sites),
  });
  updates.start();

  let stopped: Promise<void> | undefined = undefined;
  const close = (): Promise<void> => {
    stopped ??= (async () => {
      idleRelease?.stop();
      updates.stop();
      started.boot().flush();
      started.stopForQuit();
      proxy?.close();
      // Each stop is bounded, and the children's ends in SIGKILL, so this ends (processRunner.ts, shellSession.ts). The
      // window closes while the children stop: a person who closed it is not kept looking at it.
      await Promise.all([server.close(), started.stopChildren(), shell?.end()]).finally(() => fs.rmSync(uploadsRoot, { recursive: true, force: true }));
    })();
    return stopped;
  };
  const previewOrigin = (): string | undefined => {
    const upstream = started.previewUpstreams()[0];
    const proxied = upstream === undefined ? undefined : proxy?.toPage(upstream);
    return proxied === undefined || proxied === upstream ? undefined : new URL(proxied).origin;
  };
  return { services: started, platform, server, previewOrigin, uploadsRoot, link, close };
}

async function serve(argv: readonly string[]): Promise<void> {
  // Before anything is started: the allocator's settings were this process's alone (desktop/bridge/serverAllocator.ts).
  forgetAllocatorVariables(process.env);
  const given = parseArguments(argv);
  // Set below, once the server answers; `stop` is what every way of ending comes to.
  let stop: () => void = () => undefined;
  // Listened for from the first moment and for as long as the process lives: a signal with no listener ends it at once,
  // with its children left running. One that arrives while it starts is carried out once it has; a second one does not
  // wait for that. One that arrives while it stops changes nothing.
  const signals = { asked: false };
  const signalled = (): void => {
    if (served === undefined && signals.asked) {
      process.exit(0);
    }
    signals.asked = true;
    stop();
  };
  let served: Served | undefined = undefined;
  const shell: ShellWindow | undefined =
    given.window === 'shell'
      ? createShellWindow({
          input: process.stdin,
          holdClose: () => served?.services.holdClose() ?? false,
          onGone: () => stop(),
          onFocus: () => served?.services.noteWindowFocus(),
          // The shell opens no window of its own for a link: it goes to the person's browser, as a tab's would.
          onOpenRequested: (url) => {
            if (isBrowserLink(url)) {
              void served?.platform.shell.openExternal(url).catch((error: unknown) => console.warn(`[server] could not open ${url}:`, error));
            }
          },
        })
      : undefined;
  process.on('SIGTERM', signalled);
  process.on('SIGINT', signalled);
  const idleRelease = startIdleRelease();
  // A file a person wrote and that cannot be read stops the start with its reason: guessing would open a server
  // on an address they did not ask for.
  const dataFolder = given.userData ?? defaultDataFolder(process.env, OPERATING_SYSTEM);
  const settings = readSettings(dataFolder, os.homedir());
  if (!settings.ok) {
    throw new Error(settings.error);
  }
  // The window's own server is for this computer only, whatever the file says: its window is here.
  const publicName = shell === undefined ? publicNameOf(settings.value) : undefined;
  const folder = given.folder ?? settings.value.project;
  served = await startServe({
    folder,
    port: given.port ?? settings.value.port,
    ...(publicName === undefined
      ? {}
      : { reachable: { host: settings.value.host, publicName, https: settings.value.https, clientKey: ensureClientKey(dataFolder) } }),
    userData: given.userData,
    secretKey: given.secretKey,
    ...(shell === undefined ? {} : { shell }),
    ...(idleRelease === undefined ? {} : { idleRelease }),
    ...(given.appFolder === undefined ? {} : { appFolder: given.appFolder }),
    quit: () => stop(),
    // In the log: when a launch reached its first frame is what a measurement of it reads (desktop/bridge/launchProtocol.ts).
    onFirstFrame: () => process.stdout.write(formatFirstFrameLine()),
  });
  const { server, link, close } = served;
  // With no window there is no launcher and so no lock file: this is how `webstudio connect` finds the server and proves
  // itself to it (desktop/launcher/connect.mts). The window's server is found by the lock file its launcher keeps.
  const userData = served.platform.paths.userData();
  // Asked on loopback, which a server on every address answers too: the record is this computer's own way in.
  const record: ServerRecord | undefined =
    shell === undefined
      ? { server: referenceTo(process.pid), origin: `http://127.0.0.1:${String(server.port)}`, handOffToken: server.access.handOffToken }
      : undefined;
  let stopping = false;
  stop = (): void => {
    if (stopping) {
      return;
    }
    stopping = true;
    if (record !== undefined) {
      releaseServerRecord(userData, record);
    }
    void close().finally(() => process.exit(0));
  };
  if (signals.asked) {
    stop();
    return;
  }

  if (record !== undefined) {
    writeServerRecord(userData, record);
  }
  // The desktop shell's launcher reads this line; anything before it is log (desktop/bridge/launchProtocol.ts).
  process.stdout.write(formatReadyLine({ url: shell === undefined ? link() : `${link()}&client=shell`, handOffToken: server.access.handOffToken }));
  // Starting is work too: what it left is collected once the start screen has been quiet.
  idleRelease?.touch();
  // Right after the line: the launcher answers it with the window's address on standard input (desktop/README.md).
  shell?.start();
  if (process.stdout.isTTY) {
    console.log(
      `\n  Webstudio is serving${folder === undefined ? '' : ` ${folder}`}.\n  Open this link in a browser${publicName === undefined ? ' on this computer' : ''} (it works once):\n\n    ${link()}\n\n  For another browser: webstudio connect\n`,
    );
  }
}

/**
 * The name other computers open this server by: the one the settings give, else the one address it listens on or this
 * computer's name. Undefined for a server on loopback with no name: it is this computer's alone.
 */
function publicNameOf(settings: WebstudioSettings): string | undefined {
  if (settings.name !== undefined) {
    return settings.name;
  }
  if (isLoopbackHost(settings.host)) {
    return undefined;
  }
  return settings.host === '0.0.0.0' || settings.host === '::' ? os.hostname() : settings.host;
}

/** A project folder opens at once, with its dev server started ahead of the page; any other folder is the page's to ask about. */
function openAtStart(services: AppServices, folder: string): void {
  if (fs.existsSync(folder) && isAstroProject(folder)) {
    services.setPendingProject(folder);
  } else {
    services.receiveFolder(folder);
  }
}

/** A later launch's request. Whatever it asks, the person started Webstudio: its window comes to the front (a tab cannot). */
function takeHandOff(services: AppServices, request: HandOff, page: PlatformPage): void {
  page.bringForward();
  if (request.kind === 'folder') {
    services.receiveFolder(request.folder);
  } else if (request.kind === 'link') {
    services.receiveDeepLink(request.link);
  }
}

/** The command: `node serve.js`, or the desktop app's entry, which calls it (desktop/scripts/stageServer.mts). */
export function runServe(argv: readonly string[]): void {
  serve(argv).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}

// A suite imports this module for `startServe` and starts nothing by that.
if (require.main === module) {
  runServe(process.argv.slice(2));
}
