// The headless server's entry: the editor's services with no window and no Electron, serving the interface to a
// browser on this computer (docs/plans/thin-client.md).
//
//   bun run serve -- [project-folder] [--port=<n>] [--user-data=<folder>] [--secret-key=file]
//
// It starts the same services Electron's main.ts starts (core/appServices.ts), on plain Node's PlatformHost
// (host/nodeHost.ts) and a channel registry over WebSockets (http/pageChannels.ts), then prints the address to
// open. The address carries a token that works once; the page that presents it gets the session
// (http/localAccess.ts). It listens on loopback only.
//
// For the desktop shell (desktop/README.md, "What the server must do") it also prints one line of JSON once it
// answers, `{"type":"stacki-ready","url":…,"handOffToken":…}`, takes a later launch's folder or link at
// POST /shell/open, keeps to one port from launch to launch, and stops in order on SIGTERM and SIGINT with
// everything it started. The shell's own session (`--shell`, desktop/bridge/shellSession.ts) is not wired yet.
//
// Runtime: nothing here is Node-only by intent. It runs under Node 22.18 or later as built; what Bun still
// lacks for it is said in the plan's findings.
import fs from 'node:fs';
import path from 'node:path';
import { whisperRoot } from './app/dictationStore';
import { createAppServices, type AppServices } from './core/appServices';
import { createPageAsks } from './host/pageAsks';
import type { PlatformPage } from './host/platformHost';
import { nodePlatformHost } from './host/nodeHost';
import { appVersion } from './host/node/hostPaths';
import { openWithSystem } from './host/node/systemOpener';
import { makeUploadsFolder } from './host/node/uploadsFolder';
import { recordMicrophone } from './host/node/microphoneRecorder';
import { startEditorServer, type HandOff } from './http/editorServer';
import { createPageChannels } from './http/pageChannels';
import { createPreviewProxy, type PreviewProxy } from './http/previewProxy';
import { readRemotePicture } from './http/remotePicture';
import { RUNTIME_PATHS } from './lib/runtimePaths';
import { isAstroProject } from './project/projectFiles';

/**
 * The port the interface is served on unless another program has it. The same at every launch, because a browser
 * keeps a page's own storage (panel sizes, the last tab) per address, port included. Unassigned by IANA, and not a
 * port a development tool defaults to.
 */
const DEFAULT_PORT = 47_610;

interface Arguments {
  readonly folder: string | undefined;
  readonly port: number;
  readonly userData: string | undefined;
  readonly secretKey: 'keyring' | 'file';
}

function parseArguments(argv: readonly string[]): Arguments {
  let folder: string | undefined = undefined;
  let port = DEFAULT_PORT;
  let userData: string | undefined = undefined;
  let secretKey: Arguments['secretKey'] = 'keyring';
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
    } else if (argument.startsWith('--')) {
      throw new Error(`Unknown option ${argument}. Usage: serve [project-folder] [--port=<n>] [--user-data=<folder>] [--secret-key=file]`);
    } else if (folder === undefined) {
      folder = path.resolve(argument);
    } else {
      throw new Error('One project folder at a time: this server holds one open project.');
    }
  }
  return { folder, port, userData, secretKey };
}

async function serve(argv: readonly string[]): Promise<void> {
  const given = parseArguments(argv);
  // Made as this function goes on; what is made first reaches the rest through these, never before they are set.
  let services: AppServices | undefined = undefined;
  let proxy: PreviewProxy | undefined = undefined;

  const channels = createPageChannels({
    toPage: (text) => proxy?.toPage(text) ?? text,
    toServer: (text) => proxy?.toServer(text) ?? text,
    // A site started since the last message gets its proxy before the message that names it leaves.
    beforeSend: () => (proxy === undefined || services === undefined ? undefined : proxy.sync(services.previewUpstreams())),
    onBootSave: (text) => services?.boot().save(text),
    // Electron shows its window at the first frame; a browser's tab is on screen already.
    onFirstFrame: () => undefined,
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
  };
  const uploadsRoot = makeUploadsFolder(given.userData);
  const platform = await nodePlatformHost({
    userData: given.userData,
    secretKey: given.secretKey,
    appPath: path.resolve(__dirname, '..', '..'),
    page,
    asks: createPageAsks(() => channels.askedPage()),
    askedClient: () => channels.askedPage()?.client,
    uploadsRoot,
    quit: () => stop(),
    openInBrowser: () => openWithSystem(link()),
    // A server run from its sources has no installer and so nothing to compare with: asked, it says so in the update popup.
    updates: {
      current: () => ({ kind: 'idle' }),
      act: () => channels.send('update:state', { state: { kind: 'notice', notice: 'development', version: appVersion() }, reveal: true }),
    },
  });
  const started = createAppServices(platform, channels);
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
    channels,
    bootSeed: () => started.bootSeed(),
    preferences: () => started.preferences(),
    platform: process.platform,
    openProject: () => started.openProject(),
    inOpenProject: (file) => started.inOpenProject(file),
    modelRoot: () => whisperRoot(platform.paths.userData()),
    uploadsRoot,
    // The shell's webview on macOS and Windows has a microphone, and the system asks the person for it.
    ...(process.platform === 'linux' ? { recordMicrophone } : {}),
    onHandOff: (request) => takeHandOff(started, request),
    onLinkUsed: () => {
      // A second browser needs a link of its own. Only a person at a terminal is told: a log file must not hold a link that works.
      if (process.stdout.isTTY) {
        console.log(`  That link is used. For another browser on this computer:\n\n    ${link()}\n`);
      }
    },
  });
  proxy = createPreviewProxy({
    frameScript: fs.readFileSync(RUNTIME_PATHS.frameScript, 'utf8'),
    sessionCookieName: server.access.cookieName,
    firstPort: server.port + 1,
    onFrameFailure: (address) => channels.send('dev:preview-failed', address),
    readPicture: readRemotePicture,
    onSites: (sites) => channels.tellSites(sites),
  });

  let stopping = false;
  const stop = (): void => {
    if (stopping) {
      return;
    }
    stopping = true;
    started.boot().flush();
    started.stopForQuit();
    proxy?.close();
    // Both stops are bounded and end in SIGKILL, so this ends (processRunner.ts).
    void Promise.all([server.close(), started.stopChildren()]).finally(() => {
      fs.rmSync(uploadsRoot, { recursive: true, force: true });
      process.exit(0);
    });
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);

  // The desktop shell's launcher reads this line; anything before it is log (desktop/bridge/launchProtocol.ts).
  process.stdout.write(`${JSON.stringify({ type: 'stacki-ready', url: link(), handOffToken: server.access.handOffToken })}\n`);
  if (process.stdout.isTTY) {
    console.log(
      `\n  Stacki is serving${given.folder === undefined ? '' : ` ${given.folder}`}.\n  Open this link in a browser on this computer (it works once):\n\n    ${link()}\n`,
    );
  }
}

/** A project folder opens at once, with its dev server started ahead of the page; any other folder is the page's to ask about. */
function openAtStart(services: AppServices, folder: string): void {
  if (fs.existsSync(folder) && isAstroProject(folder)) {
    services.setPendingProject(folder);
  } else {
    services.receiveFolder(folder);
  }
}

function takeHandOff(services: AppServices, request: HandOff): void {
  if (request.kind === 'folder') {
    services.receiveFolder(request.folder);
  } else if (request.kind === 'link') {
    services.receiveDeepLink(request.link);
  }
  // `focus` asks for the window, which is the shell's (not wired yet): there is nothing to bring forward here.
}

serve(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
