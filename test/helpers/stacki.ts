// Stacki in a browser, for suites that need the real interface: what Electron's window was to the suites that
// launched it (docs/plans/thin-client.md, step 7).
//
//   launchStacki   the real server in this process (the services, the HTTP and WebSocket listener, the preview proxy)
//                  on a suite's own PlatformHost (serverHarness.ts), and the built interface in a headless browser
//                  that signs in with the launch link. Every listener takes a port the system gives (port 0), so
//                  suites run side by side.
//   mountInBrowser a component in a page of its own: an entry module bundled for the browser with its stylesheets,
//                  served from loopback, with a `window.avb` that replays recorded answers.
//
// Both collect the page's errors, and `close` fails when there were any (browserPage.ts). Where no browser of the
// Chromium family is installed the test is skipped with the reason, or fails under STACKI_REQUIRE_BROWSER=1.
//
// The server is wired as electron/serve.ts wires it, from the same modules; what differs is said where it is: the
// host is the suite's, ports are the system's, and nothing is printed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { buildSync } from 'esbuild';
import type { TestContext } from 'vite-plus/test';
import { whisperRoot } from '#dist/electron/app/dictationStore.js';
import { createAppServices, type AppServices } from '#dist/electron/core/appServices.js';
import { nodePlatformHost } from '#dist/electron/host/nodeHost.js';
import { createPageAsks } from '#dist/electron/host/pageAsks.js';
import type { PlatformHost, PlatformPage } from '#dist/electron/host/platformHost.js';
import type { Viewport } from '#dist/electron/host/node/headlessBrowser.js';
import { startEditorServer, type EditorServer } from '#dist/electron/http/editorServer.js';
import { createPageChannels } from '#dist/electron/http/pageChannels.js';
import { createPreviewProxy, type PreviewProxy } from '#dist/electron/http/previewProxy.js';
import { readRemotePicture } from '#dist/electron/http/remotePicture.js';
import { RUNTIME_PATHS } from '#dist/electron/lib/runtimePaths.js';
import { isAstroProject } from '#dist/electron/project/projectFiles.js';
import { encodeWireText } from '#dist/shared/ipc/wireCodec.js';
import type { IpcEventChannel, IpcEventPayloads } from '#dist/shared/ipc/ipcEvents.js';
import { openBrowserPage, type BrowserDocument, type BrowserPage } from './browserPage.ts';
import { recordingRegistry, suiteHost, type HostCalls, type SentEvent, type ServerHarnessOptions } from './serverHarness.ts';

export { requireBrowser, type BrowserDocument, type BrowserPage } from './browserPage.ts';

const DEFAULT_VIEWPORT: Viewport = { width: 1440, height: 900 };

/** The canvas's frame in the interface. */
const CANVAS = 'iframe[title="Site preview"]';

export interface LaunchOptions {
  /** A folder to open at start: a project opens at once, any other folder is the page's to ask about. */
  readonly project?: string;
  /** The app's data folder; a temporary one, removed with the test, when absent. */
  readonly userData?: string;
  readonly viewport?: Viewport;
  /** A script every document runs before any of its own: a stand-in for something of the browser's. */
  readonly runAtStart?: string;
  /** The host's scripted answers: the file picker's, the notices'; whether secrets can be sealed. */
  readonly host?: ServerHarnessOptions;
  /**
   * Who answers a picker and takes a copy: the suite's script (`host`), or the page itself, as in a browser's tab
   * (electron/host/pageAsks.ts), for a suite about that.
   */
  readonly questions?: 'scripted' | 'page';
}

export interface Stacki {
  readonly page: BrowserPage;
  readonly server: {
    /** The interface's origin, `http://127.0.0.1:<port>`. */
    readonly url: URL;
    readonly port: number;
    /** The port the canvas's site is proxied on, once the project's dev server runs. */
    readonly previewPort: () => number | undefined;
    /** The launch token the page signed in with; it works once. */
    readonly token: string;
    /** Where the files the page sent are kept, one folder each. */
    readonly uploadsRoot: string;
  };
  readonly services: AppServices;
  /** The canvas's document, once the site is in it. */
  readonly frame: () => Promise<BrowserDocument>;
  /** Calls a channel as a second page would, through the wire codec. */
  readonly invoke: (channel: string, input?: unknown) => Promise<unknown>;
  /** The events the services sent, oldest first. */
  readonly events: () => readonly SentEvent[];
  /** Sends an event to every page, as the services would. */
  readonly emit: <Channel extends IpcEventChannel>(channel: Channel, payload: IpcEventPayloads[Channel]) => void;
  /** What the host was asked to do (pickers, notices, links, the bin). */
  readonly calls: () => HostCalls;
  /** The viewport as a PNG; written to `file` too when one is named. */
  readonly screenshot: (file?: string) => Promise<Buffer>;
  /** Ends the browser, the server and everything the services started. Fails when the page had errors other than `expectedErrors`. */
  readonly close: (options?: { readonly expectedErrors?: readonly RegExp[] }) => Promise<void>;
}

/** Starts the server and a browser signed in to it. Ended when `close` is called or the test finishes. */
export async function launchStacki(context: TestContext, options: LaunchOptions = {}): Promise<Stacki> {
  assert.ok(fs.existsSync(RUNTIME_PATHS.rendererIndex), 'the interface is built (dist/renderer): `bun run build` or a gate run that names this suite');
  // Any free port for the project's dev server, so suites on copies of one site never meet (electron/preview/devServerPort.ts).
  process.env['STACKI_DEV_SERVER_PORT'] = '0';
  const viewport = options.viewport ?? DEFAULT_VIEWPORT;
  const opened = await openBrowserPage(context, { viewport });
  const ownedData = options.userData === undefined ? fs.mkdtempSync(path.join(os.tmpdir(), 'stacki-launch-')) : undefined;
  const userData = options.userData ?? ownedData ?? '';
  const uploadsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'stacki-uploads-'));
  // Made as this function goes on; what is made first reaches the rest through these, never before they are set.
  let services: AppServices | undefined = undefined;
  let proxy: PreviewProxy | undefined = undefined;
  const channels = createPageChannels({
    toPage: (text) => proxy?.toPage(text) ?? text,
    toServer: (text) => proxy?.toServer(text) ?? text,
    beforeSend: () => (proxy === undefined || services === undefined ? undefined : proxy.sync(services.previewUpstreams())),
    onBootSave: (text) => services?.boot().save(text),
    onFirstFrame: () => undefined,
    onPagesChanged: (pages) => {
      if (pages === 0) {
        services?.holdArrivals();
      }
    },
  });
  const page: PlatformPage = {
    isForeground: () => false,
    reload: () => channels.reloadPages(),
    reloadKeepsProject: () => true,
    bringForward: () => undefined,
    ensureShown: () => undefined,
    edit: () => undefined,
    refreshChrome: () => undefined,
    closeAfterSettle: () => undefined,
    keepOpen: () => undefined,
  };
  const registry = recordingRegistry(channels);
  const host = suiteHost(userData, options.host ?? {}, page);
  // The server's own host, for the parts that are about the page in the browser: its questions, its files.
  const served = await nodePlatformHost({
    userData,
    secretKey: 'file',
    appPath: path.resolve('.'),
    page,
    asks: createPageAsks(() => channels.askedPage()),
    askedClient: () => channels.askedPage()?.client,
    uploadsRoot,
    quit: () => undefined,
    updates: host.platform.updates,
    openInBrowser: () => undefined,
  });
  const platform: PlatformHost = {
    ...host.platform,
    ...(served.remote === undefined ? {} : { remote: served.remote }),
    ...(options.questions === 'page' ? { dialogs: served.dialogs, clipboard: served.clipboard } : {}),
  };
  const started = createAppServices(platform, registry);
  services = started;
  started.loadSettings();
  if (options.project !== undefined) {
    if (fs.existsSync(options.project) && isAstroProject(options.project)) {
      started.setPendingProject(options.project);
    } else {
      started.receiveFolder(options.project);
    }
  }
  started.startEarlyProject();
  await started.refreshLocale();
  started.registerSendChannels();
  let server: EditorServer | undefined = undefined;
  let stopped: Promise<void> | undefined = undefined;
  const stop = (): Promise<void> => {
    stopped ??= (async () => {
      started.boot().flush();
      started.stopForQuit();
      proxy?.close();
      await Promise.all([server?.close(), started.stopChildren()]);
      fs.rmSync(uploadsRoot, { recursive: true, force: true });
      if (ownedData !== undefined) {
        fs.rmSync(ownedData, { recursive: true, force: true });
      }
    })();
    return stopped;
  };
  context.onTestFinished(stop);
  server = await startEditorServer({
    rendererRoot: path.dirname(RUNTIME_PATHS.rendererIndex),
    appFrameScript: fs.readFileSync(RUNTIME_PATHS.appFrameScript, 'utf8'),
    // The system's choice, unlike the server's fixed port: suites run side by side.
    preferredPort: 0,
    channels,
    bootSeed: () => started.bootSeed(),
    preferences: () => started.preferences(),
    platform: process.platform,
    openProject: () => started.openProject(),
    inOpenProject: (file) => started.inOpenProject(file),
    modelRoot: () => whisperRoot(host.platform.paths.userData()),
    uploadsRoot,
    onHandOff: (request) => {
      if (request.kind === 'folder') {
        started.receiveFolder(request.folder);
      } else if (request.kind === 'link') {
        started.receiveDeepLink(request.link);
      }
    },
    onLinkUsed: () => undefined,
  });
  const listening = server;
  proxy = createPreviewProxy({
    frameScript: fs.readFileSync(RUNTIME_PATHS.frameScript, 'utf8'),
    sessionCookieName: listening.access.cookieName,
    // Port 0 is the system's choice for each proxy, as the editor's own is.
    firstPort: 0,
    onFrameFailure: (address) => registry.send('dev:preview-failed', address),
    readPicture: readRemotePicture,
    onSites: (sites) => channels.tellSites(sites),
  });
  const previewOrigin = (): string | undefined => {
    const upstream = started.previewUpstreams()[0];
    const proxied = upstream === undefined ? undefined : proxy?.toPage(upstream);
    return proxied === undefined || proxied === upstream ? undefined : new URL(proxied).origin;
  };

  const token = listening.access.linkToken();
  if (options.runAtStart !== undefined) {
    await opened.page.raw.runAtStart(options.runAtStart);
  }
  await opened.page.load(`${listening.origin}/?token=${token}`);
  // The interface is up once its bridge is: the page built `window.avb` over the socket.
  await opened.page.waitUntil('the interface has its bridge', `typeof window.avb === 'object' && window.avb !== null && document.readyState === 'complete'`);
  return {
    page: opened.page,
    server: {
      url: new URL(listening.origin),
      port: listening.port,
      previewPort: () => {
        const origin = previewOrigin();
        return origin === undefined ? undefined : Number(new URL(origin).port);
      },
      token,
      uploadsRoot,
    },
    services: started,
    frame: async () => {
      await opened.page.waitUntil('the canvas frames the site', `(document.querySelector(${JSON.stringify(CANVAS)})?.src ?? '').startsWith('http')`, {
        // A real Astro starts its dev server on the first open: a minute covers a cold one on a loaded runner.
        pollCountMax: 1200,
      });
      const source = await opened.page.evaluate(`document.querySelector(${JSON.stringify(CANVAS)}).src`);
      assert.ok(typeof source === 'string');
      return opened.page.frame(new URL(source).origin);
    },
    invoke: registry.invoke,
    events: registry.events,
    emit: (channel, payload) => registry.send(channel, payload),
    calls: host.calls,
    screenshot: async (file) => {
      const picture = await opened.page.screenshot();
      if (file !== undefined) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, picture);
      }
      return picture;
    },
    close: async (closeOptions) => {
      try {
        await opened.close(closeOptions);
      } finally {
        await stop();
      }
    },
  };
}

/**
 * One recorded answer of `window.avb`: the first whose method matches, and whose `input` the call's input contains,
 * answers it. A method no answer names is absent from the bridge; a call no answer of its method matches rejects.
 */
interface AvbAnswer {
  readonly method: string;
  /** What the call's first argument must hold, compared field by field as far as this goes; absent matches every call. */
  readonly input?: unknown;
  /** What the call resolves with. It crosses the wire codec, so `undefined` and bytes arrive as themselves. */
  readonly value: unknown;
}

export interface MountOptions {
  /** A module that renders into `#root` when it is loaded (a `.tsx` file of the suite's). */
  readonly entry: string;
  /** Repository-relative stylesheets the page links before the entry's own. */
  readonly styles?: readonly string[];
  readonly avbReplay: readonly AvbAnswer[];
  readonly viewport?: Viewport;
}

export interface Mounted {
  readonly page: BrowserPage;
  /** Loads the page again, with `hash` after it: a fresh mount. */
  readonly load: (hash?: string) => Promise<void>;
  readonly screenshot: (file?: string) => Promise<Buffer>;
  readonly close: (options?: { readonly expectedErrors?: readonly RegExp[] }) => Promise<void>;
}

/** Bundles `entry` for the browser, serves it from loopback with a replayed `window.avb`, and opens it. */
export async function mountInBrowser(context: TestContext, options: MountOptions): Promise<Mounted> {
  const opened = await openBrowserPage(context, { viewport: options.viewport ?? DEFAULT_VIEWPORT });
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'stacki-mount-'));
  context.onTestFinished(() => fs.rmSync(folder, { recursive: true, force: true }));
  const replay = path.join(folder, 'replay.ts');
  // The replay decodes its answers with the real codec, bundled for the page, as the transport decodes a result.
  fs.writeFileSync(
    replay,
    `import { decodeWire } from ${JSON.stringify(path.resolve('shared/ipc/wireCodec'))};
const answers = decodeWire(${JSON.stringify(encodeWireText(options.avbReplay))});
const contains = (actual, wanted) => {
  if (wanted === undefined) return true;
  if (wanted === null || typeof wanted !== 'object') return Object.is(actual, wanted);
  if (actual === null || typeof actual !== 'object') return false;
  return Object.entries(wanted).every(([key, value]) => contains(actual[key], value));
};
window.avb = new Proxy({}, {
  // A method with no recorded answer at all is absent, as it is from a bridge that lacks it.
  get: (_target, method) => !answers.some((candidate) => candidate.method === method) ? undefined : async (input) => {
    const answer = answers.find((candidate) => candidate.method === method && contains(input, candidate.input));
    if (answer === undefined) throw new Error('window.avb.' + method + ' has no recorded answer for ' + JSON.stringify(input));
    return answer.value;
  },
});
import(${JSON.stringify(path.resolve(options.entry))});
`,
  );
  buildSync({
    entryPoints: [replay],
    outfile: path.join(folder, 'entry.js'),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    // An entry a suite wrote to a temporary folder still finds the repository's packages.
    nodePaths: [path.resolve('node_modules')],
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'silent',
  });
  const links = [...(options.styles ?? []).map((file) => `/repo/${file}`), ...(fs.existsSync(path.join(folder, 'entry.css')) ? ['/mount/entry.css'] : [])]
    .map((href) => `<link rel="stylesheet" href="${href}">`)
    .join('');
  fs.writeFileSync(
    path.join(folder, 'index.html'),
    `<!doctype html><meta charset=utf-8>${links}<style>body{margin:0;background:#191919}*,*::before,*::after{transition:none!important;animation:none!important}#root{margin:20px}</style><div id="root"></div><script type="module" src="/mount/entry.js"></script>`,
  );
  const origin = await serveMount(context, folder);
  const load = async (hash = ''): Promise<void> => {
    // A new query each time, so the browser loads the page again even when only the hash changed.
    await opened.page.load(`${origin}/mount/index.html?load=${String(performance.now())}${hash === '' ? '' : `#${hash}`}`);
  };
  return {
    page: opened.page,
    load,
    screenshot: async (file) => {
      const picture = await opened.page.screenshot();
      if (file !== undefined) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, picture);
      }
      return picture;
    },
    close: (closeOptions) => opened.close(closeOptions),
  };
}

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};

/** Serves `/mount/…` from `folder` and `/repo/…` from the repository (stylesheets and what they import), on loopback. */
async function serveMount(context: TestContext, folder: string): Promise<string> {
  const roots: Readonly<Record<string, string>> = { mount: folder, repo: path.resolve('.') };
  const server = http.createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://127.0.0.1').pathname);
    const [, area = '', ...rest] = pathname.split('/');
    const root = roots[area];
    const file = root === undefined ? undefined : path.resolve(root, rest.join('/'));
    if (root === undefined || file === undefined || !file.startsWith(`${root}${path.sep}`) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'content-type': CONTENT_TYPES[path.extname(file)] ?? 'application/octet-stream' });
    fs.createReadStream(file).pipe(response);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  context.onTestFinished(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  );
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object');
  return `http://127.0.0.1:${String(address.port)}`;
}
