// The editor's HTTP server: the interface's files, the page's one WebSocket, and the routes that stand in for
// Electron's three custom schemes (docs/plans/thin-client.md, "Server").
//
//   GET  /?token=…             the launch link: the token is exchanged for the session cookie, once, and the page
//                              is sent on to `/` (localAccess.ts)
//   GET  /  and its files      dist/renderer, with the boot seed in the page (the preload read it synchronously
//                              under Electron; a page cannot wait on a socket before its first render)
//   GET  /socket   (upgrade)   every call, one-way send and event (pageChannels.ts)
//   GET  /asset/<path>         a file of the open project: `webstudio-asset://local/<path>`
//   GET  /app/<id>/…           an installed app's entry: sends the frame on to its signed address
//   GET  /signed-app/<s>/<id>/…  the app's files: `webstudio-app://<id>/…`, for a frame that carries no cookie
//   GET  /model/whisper/…      a downloaded speech model's file: `webstudio-model://whisper/…`
//   POST /upload?name=…        a file the person dropped or picked in the page, kept so the services can read it by path
//        &tree=<id>            the same for one file of a dropped folder: `name` is its path in the folder, and every file
//        &kind=folder          that names the same tree is kept together; an empty folder is sent by itself
//   GET  /dictation, POST /dictation/…  speech recognised by the server, for a page whose own engine is too slow (dictationRoute.ts)
//   POST /session/end          signs every page out, in every browser: the kept session secret is replaced (sessionSecret.ts)
//   GET  /rest, /rest/wake     the editor's resting page, and the request it holds until it is wanted (restRoute.ts)
//   POST /shell/open           a later launch hands over a folder or a link (desktop/README.md)
//   POST /shell/link           `webstudio connect` asks for a sign-in link for one more browser (desktop/README.md)
//
// Every route but the last two kinds of caller is asked who is calling first (localAccess.ts): this computer's
// browser, on this server's own page, with the launch's session. An app's frame is sandboxed without an origin, so
// it carries no cookie and no Origin of ours: its files are reached by a signature in the address instead, good
// for that one app. A later launch is another program, not a page: it holds the hand-off token.
//
// Plain callbacks, not Effect: node:http delivers requests as events, and each route's work is one call into a
// handler module that already exists.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { encodeWireText } from '../../shared/ipc/wireCodec';
import { BOOT_ELEMENT_ID, PAGE_ROUTES, type BootBlock } from '../../shared/ipc/wireProtocol';
import { serveModelRequest } from '../app/dictationProtocol';
import type { SpeechRecogniser } from '../app/dictationRecogniser';
import { answerDictation, isDictationRoute } from './dictationRoute';
import { answerRest } from './restRoute';
import type { RestKeeper } from '../app/restKeeper';
import { sendMicrophone, type RecordMicrophone } from './microphoneRoute';
import { APP_SCHEME, serveAppRequest } from '../handlers/appsHandlers';
import { sendFile, sendStatus, sendWebResponse } from './fileResponse';
import { createLaunchAccess, type LaunchAccess } from './localAccess';
import type { PageChannels } from './pageChannels';
import type { SessionSecret } from './sessionSecret';
import { acceptWebSocket, isWebSocketUpgrade } from './webSocket';
import { activeMainLocale, translateMain } from '../lib/mainLocale';
import { localeDirection } from '../../shared/core/i18n/locales';

const HAND_OFF_PATH = '/shell/open';
/** `LINK_ROUTE` of desktop/bridge/launchProtocol.ts, whose `parseLinkAnswer` reads the answer. */
const LINK_PATH = '/shell/link';
const LOOPBACK_ADDRESS = '127.0.0.1';
/** A hand-off names one folder or one link: another program's input, so it is bounded. */
const HAND_OFF_BYTES_MAX = 64 * 1024;
const INDEX_FILE = 'index.html';

/** What a later launch asks of the running server (desktop/bridge/launchProtocol.ts `LaunchRequest`). */
export type HandOff = { readonly kind: 'folder'; readonly folder: string } | { readonly kind: 'link'; readonly link: string } | { readonly kind: 'focus' };

export interface EditorServerOptions {
  /** The built interface: dist/renderer. */
  readonly rendererRoot: string;
  /** What a Webstudio app's document runs besides its own scripts (dist/electron/preload/appFrameScript.js). */
  readonly appFrameScript: string;
  /** The port to listen on when it is free: the same at every launch, so the page's own storage survives one. */
  readonly preferredPort: number;
  /** The address to listen on; loopback when absent. Another one is the settings file's `host`, for a server with no window. */
  readonly host?: string;
  /** The name other computers open this server by, when `host` is not loopback: its links and its origin carry it. */
  readonly publicName?: string;
  /** Whether pages reach `publicName` over HTTPS, added in front of this server under the same port. */
  readonly https?: boolean;
  /** What another computer's desktop app proves itself with to be given a sign-in link. */
  readonly clientKey?: string;
  readonly channels: PageChannels;
  /** The seed of a page that is about to load (AppServices.bootSeed). */
  readonly bootSeed: () => unknown;
  /** The preferences the page starts with (AppServices.preferences). */
  readonly preferences: () => Readonly<Record<string, string>>;
  /** The server's operating system: paths in the project are its paths, whatever computer the browser runs on. */
  readonly platform: NodeJS.Platform;
  readonly openProject: () => string | undefined;
  readonly inOpenProject: (file: string) => boolean;
  /** Where downloaded speech models are (app/dictationStore.ts whisperRoot). */
  readonly modelRoot: () => string;
  /** Where files the page sends are kept until the server stops. */
  readonly uploadsRoot: string;
  /** Records the microphone for the desktop shell's page; absent where that page can record itself (microphoneRoute.ts). */
  readonly recordMicrophone?: RecordMicrophone;
  /** Recognises speech for a page whose own engine is too slow; absent, the page keeps to its own (dictationRoute.ts). */
  readonly recogniser?: SpeechRecogniser;
  readonly onHandOff: (request: HandOff) => void;
  /** The records of resting pages, for the resting page and its wait (restRoute.ts). */
  readonly rest: RestKeeper;
  /** A launch link was used: it works no more, and `access.linkToken()` is the next one's. */
  readonly onLinkUsed: () => void;
  /**
   * The secret sessions are made from, kept across launches so that an open page outlives a restart. Absent, a
   * session ends with the launch that gave it.
   */
  readonly sessionSecret?: SessionSecret;
  /** A person signed out: no page is signed in any more, and the next needs `access.linkToken()`. */
  readonly onSignedOut?: () => void;
}

export interface EditorServer {
  readonly port: number;
  /** `http://127.0.0.1:<port>`, or `http://<publicName>:<port>` for a server other computers open. */
  readonly origin: string;
  readonly access: LaunchAccess;
  /** Stops listening and ends every connection. */
  readonly close: () => Promise<void>;
}

export async function startEditorServer(options: EditorServerOptions): Promise<EditorServer> {
  const server = http.createServer();
  const port = await listen(server, options.preferredPort, options.host ?? LOOPBACK_ADDRESS);
  const access = createLaunchAccess(port, {
    ...(options.sessionSecret === undefined ? {} : { kept: options.sessionSecret }),
    ...(options.publicName === undefined ? {} : { publicName: options.publicName, https: options.https === true }),
    ...(options.clientKey === undefined ? {} : { clientKey: options.clientKey }),
  });
  const origin = `${options.publicName !== undefined && options.https === true ? 'https' : 'http'}://${options.publicName ?? LOOPBACK_ADDRESS}:${String(port)}`;
  // An upgraded socket is no longer node:http's to close, and a server does not stop while one is open.
  const sockets = new Set<Duplex>();
  const routes = new Routes(options, access, {
    origin,
    port,
    // Signed out, a page's open socket is still a way in: each is ended, and the page finds it has no session.
    endPages: () => {
      for (const socket of sockets) {
        socket.destroy();
      }
    },
  });
  server.on('request', (request, response) => {
    routes.answer(request, response).catch((error: unknown) => {
      console.error('[server] a request failed:', request.method, request.url, error);
      if (response.headersSent) {
        response.destroy();
      } else {
        sendStatus(response, 500);
      }
    });
  });
  server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const { pathname, searchParams } = new URL(request.url ?? '/', origin);
    const allowed =
      pathname === PAGE_ROUTES.socket &&
      isWebSocketUpgrade(request) &&
      access.fromOwnPage('GET', request.headers, 'own-origin') &&
      access.hasSession(request.headers);
    if (!allowed) {
      socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
      return;
    }
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    const name = searchParams.get('page') ?? '';
    options.channels.connect(acceptWebSocket(request, socket, head), {
      client: access.clientOf(request.headers),
      ...(name === '' ? {} : { name }),
      visit: searchParams.has('again') ? 'again' : 'first',
    });
  });
  return {
    port,
    origin,
    access,
    close: () =>
      new Promise((resolve) => {
        options.channels.close();
        options.recogniser?.end();
        server.close(() => resolve());
        server.closeAllConnections();
        for (const socket of sockets) {
          socket.destroy();
        }
      }),
  };
}

/** Listens on `host`: on `preferred`, or on any free port when another program has it. */
function listen(server: http.Server, preferred: number, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const listening = (): void => {
      const address = server.address();
      if (address !== null && typeof address === 'object') {
        resolve(address.port);
      } else {
        reject(new Error('editorServer: the listener has no port'));
      }
    };
    server.once('error', () => {
      server.once('error', reject);
      server.listen(0, host, listening);
    });
    server.listen(preferred, host, listening);
  });
}

class Routes {
  constructor(
    private readonly options: EditorServerOptions,
    private readonly access: LaunchAccess,
    private readonly own: { readonly origin: string; readonly port: number; readonly endPages: () => void },
  ) {}

  async answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const method = request.method ?? 'GET';
    // Before anything is read of the request: a name that is not this server's is a page elsewhere trying its luck.
    if (!this.access.isOwnHost(request.headers.host)) {
      sendStatus(response, 403);
      return;
    }
    const url = new URL(request.url ?? '/', this.own.origin);
    if (url.pathname === HAND_OFF_PATH) {
      await this.handOff(request, response);
      return;
    }
    if (url.pathname === LINK_PATH) {
      this.signInLink(request, response);
      return;
    }
    if (url.pathname.startsWith('/signed-app/')) {
      await this.signedApp(request, response, url);
      return;
    }
    const assetRead = url.pathname.startsWith('/asset/') && (method === 'GET' || method === 'HEAD');
    if (!this.access.fromOwnPage(method, request.headers, assetRead ? 'own-site' : 'own-origin')) {
      sendStatus(response, 403);
      return;
    }
    if (url.pathname === '/' && url.searchParams.has('token')) {
      this.signIn(response, url);
      return;
    }
    if (!this.access.hasSession(request.headers)) {
      sendNoSession(response);
      return;
    }
    if (method === 'POST' && url.pathname === PAGE_ROUTES.upload) {
      await this.upload(request, response, url);
      return;
    }
    if (method === 'POST' && url.pathname === PAGE_ROUTES.signOut) {
      this.signOut(request, response);
      return;
    }
    if (isDictationRoute(url.pathname)) {
      await answerDictation(request, response, url, this.options.recogniser);
      return;
    }
    if (method !== 'GET' && method !== 'HEAD') {
      sendStatus(response, 405);
      return;
    }
    if (url.pathname === PAGE_ROUTES.microphone) {
      await sendMicrophone(response, { client: this.access.clientOf(request.headers), record: this.options.recordMicrophone });
    } else if (url.pathname === PAGE_ROUTES.rest || url.pathname === PAGE_ROUTES.restWake) {
      answerRest(request, response, url, this.options.rest);
    } else if (url.pathname.startsWith('/asset/')) {
      await this.asset(request, response, url);
    } else if (url.pathname.startsWith('/app/')) {
      this.appEntry(response, url);
    } else if (url.pathname.startsWith('/model/')) {
      await sendWebResponse(response, await serveModelRequest(`webstudio-model://${url.pathname.slice('/model/'.length)}`, method, this.options.modelRoot()));
    } else {
      await this.interfaceFile(request, response, url);
    }
  }

  /** The launch link: the token for the cookie, once, then on to the page without the token in its address. */
  private signIn(response: ServerResponse, url: URL): void {
    if (this.access.claimLink(url.searchParams.get('token') ?? '')) {
      this.options.onLinkUsed();
      const cookies = this.access.sessionCookies(url.searchParams.get('client') === 'shell' ? 'shell' : 'tab');
      response.writeHead(303, { Location: afterSignIn(url), 'Set-Cookie': [...cookies], 'Cache-Control': 'no-store', 'Content-Length': '0' }).end();
      return;
    }
    // A used link, opened again in the browser that used it, lands on the page it is signed in to; anywhere else it says why not.
    response.writeHead(303, { Location: afterSignIn(url), 'Cache-Control': 'no-store', 'Content-Length': '0' }).end();
  }

  /** Ends every session: the cookie is taken back from this browser, and worth nothing in any other. */
  private signOut(request: IncomingMessage, response: ServerResponse): void {
    request.resume();
    const cookies = this.access.endSessions();
    response.writeHead(204, { 'Set-Cookie': [...cookies], 'Cache-Control': 'no-store' }).end();
    this.own.endPages();
    this.options.onSignedOut?.();
  }

  private async interfaceFile(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
    const relative = decodePath(url.pathname);
    if (relative === undefined) {
      sendStatus(response, 400);
      return;
    }
    if (relative === '' || relative === INDEX_FILE) {
      const html = await fs.promises.readFile(path.join(this.options.rendererRoot, INDEX_FILE), 'utf8');
      const page = Buffer.from(
        withBootBlock(html, {
          seed: this.options.bootSeed(),
          platform: this.options.platform,
          client: this.access.clientOf(request.headers),
          preferences: this.options.preferences(),
        }),
        'utf8',
      );
      // Never stored: the seed in it is this moment's, and the next load may open another project.
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': String(page.length), 'Cache-Control': 'no-store' });
      response.end(request.method === 'HEAD' ? undefined : page);
      return;
    }
    const file = path.resolve(this.options.rendererRoot, relative);
    if (!file.startsWith(this.options.rendererRoot + path.sep)) {
      sendStatus(response, 403);
      return;
    }
    // A built file's name carries the hash of its content, so it never changes under its name.
    await sendFile(request, response, file, { 'Cache-Control': relative.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache' });
  }

  /** A file of the open project and no other: the same reach the `webstudio-asset:` scheme had. */
  private async asset(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
    const decoded = decodePath(url.pathname.slice('/asset'.length));
    if (decoded === undefined) {
      sendStatus(response, 400);
      return;
    }
    // `/asset/home/…` on POSIX; `/asset/C:/…` for a Windows drive, where the path after the slash is already whole.
    const file = path.resolve(this.options.platform === 'win32' ? decoded : `/${decoded}`);
    if (!this.options.inOpenProject(file)) {
      sendStatus(response, 403);
      return;
    }
    // Fonts are fetched with CORS even from the page's own origin's styles; pictures in a canvas frame come from another port.
    await sendFile(request, response, file, { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-cache' });
  }

  /** `/app/<id>/…` from the editor's own page: on to the address the app's cookie-less frame can keep using. */
  private appEntry(response: ServerResponse, url: URL): void {
    const [id = '', ...rest] = url.pathname.slice('/app/'.length).split('/');
    if (id === '') {
      sendStatus(response, 404);
      return;
    }
    response
      .writeHead(302, {
        Location: `/signed-app/${this.access.signApp(id)}/${id}/${rest.join('/')}${url.search}`,
        'Cache-Control': 'no-store',
        'Content-Length': '0',
      })
      .end();
  }

  private async signedApp(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
    const [signature = '', id = '', ...rest] = url.pathname.slice('/signed-app/'.length).split('/');
    if (id === '' || !this.access.isAppSignature(id, signature)) {
      sendStatus(response, 403);
      return;
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      sendStatus(response, 405);
      return;
    }
    const servedFrom = `${this.own.origin}/signed-app/${signature}/${id}/`;
    await sendWebResponse(
      response,
      serveAppRequest(`${APP_SCHEME}://${id}/${rest.join('/')}`, this.options.openProject(), { servedFrom, frameScript: this.options.appFrameScript }),
    );
  }

  /**
   * Keeps a file the page sent and answers its path. Each has a folder of its own, so two files of one name never meet;
   * the files of one dropped folder share theirs (`tree`) and answer the path of that folder.
   */
  private async upload(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
    const name = url.searchParams.get('name') ?? '';
    const tree = url.searchParams.get('tree') ?? undefined;
    // A single file is its own name and nothing of the folders it claims; a folder's file keeps its place in the folder.
    const parts = tree === undefined ? [path.basename(name)] : name.split('/');
    const named = parts.every((part) => part !== '' && part !== '.' && part !== '..' && path.basename(part) === part && !part.includes('\0'));
    if (!named || (tree !== undefined && !/^[0-9a-f]{16,64}$/.test(tree))) {
      sendStatus(response, 400);
      return;
    }
    const own = path.join(this.options.uploadsRoot, tree ?? randomBytes(8).toString('hex'));
    const target = path.join(own, ...parts);
    if (url.searchParams.get('kind') === 'folder') {
      await fs.promises.mkdir(target, { recursive: true });
      request.resume();
    } else {
      await fs.promises.mkdir(path.dirname(target), { recursive: true });
      // Streamed to disk: a dropped video is as large as it is.
      await pipeline(request, fs.createWriteStream(target));
    }
    const body = JSON.stringify({ path: tree === undefined ? target : path.join(own, parts[0] ?? '') });
    response
      .writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': String(Buffer.byteLength(body)), 'Cache-Control': 'no-store' })
      .end(body);
  }

  // Another program of the same person, proven by the token only they can read (the lock file, the server's record),
  // or their desktop app on another computer, proven by the key they copied to it. What it is given signs one
  // browser in, once, exactly as the link the server prints at its start does.
  private signInLink(request: IncomingMessage, response: ServerResponse): void {
    if (request.method !== 'POST' || !(this.access.isHandOff(request.headers) || this.access.isClient(request.headers))) {
      sendStatus(response, 401);
      return;
    }
    request.resume();
    const body = JSON.stringify({ url: `${this.own.origin}/?token=${this.access.linkToken()}` });
    response
      .writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': String(Buffer.byteLength(body)), 'Cache-Control': 'no-store' })
      .end(body);
  }

  private async handOff(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.method !== 'POST' || !this.access.isHandOff(request.headers)) {
      sendStatus(response, 401);
      return;
    }
    // "Received, working", before anything is done with it: a launcher that hears this does not take us to hang
    // (desktop/launcher/handOff.mts).
    response.writeProcessing();
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of request) {
      const part: Buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      bytes += part.length;
      if (bytes > HAND_OFF_BYTES_MAX) {
        sendStatus(response, 413);
        return;
      }
      chunks.push(part);
    }
    const asked = parseHandOff(Buffer.concat(chunks).toString('utf8'));
    // Answered before anything is opened: the launcher is waiting to end (desktop/README.md).
    sendStatus(response, asked === undefined ? 400 : 204);
    if (asked !== undefined) {
      this.options.onHandOff(asked);
    }
  }
}

/** Where a launch link goes on to: the editor, or the resting page or return it names, and nothing else. */
function afterSignIn(url: URL): string {
  const then = url.searchParams.get('then') ?? '';
  return /^\/(rest\?id=|\?rest=)[0-9a-f-]+$/.test(then) ? then : '/';
}

/** A request path as a relative file path, or undefined when it does not decode or tries to climb. */
function decodePath(pathname: string): string | undefined {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return undefined;
  }
  if (decoded.includes('\0')) {
    return undefined;
  }
  return decoded.replace(/^\/+/, '');
}

/** What a later launch sent: one of the three requests, or undefined. */
export function parseHandOff(body: string): HandOff | undefined {
  let input: unknown;
  try {
    input = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (typeof input !== 'object' || input === null) {
    return undefined;
  }
  const kind: unknown = Reflect.get(input, 'kind');
  const folder: unknown = Reflect.get(input, 'folder');
  const link: unknown = Reflect.get(input, 'link');
  if (kind === 'focus') {
    return { kind };
  }
  if (kind === 'folder' && typeof folder === 'string' && folder.length > 0) {
    return { kind, folder };
  }
  if (kind === 'link' && typeof link === 'string' && link.length > 0) {
    return { kind, link };
  }
  return undefined;
}

/**
 * `html` with the boot block before its first script: a data block (never run, so the page's script policy has
 * nothing to say of it) holding what the page must know before its first render. `<` is written as an escape, so
 * no text in the seed can end the block.
 */
export function withBootBlock(html: string, boot: BootBlock): string {
  const at = html.indexOf('<script');
  if (at < 0) {
    throw new Error('withBootBlock: the interface has no script to put the seed before');
  }
  const text = encodeWireText(boot).replaceAll('<', '\\u003c');
  return `${html.slice(0, at)}<script type="application/json" id="${BOOT_ELEMENT_ID}">${text}</script>\n    ${html.slice(at)}`;
}

function sendNoSession(response: ServerResponse): void {
  // The server's language: the interface, which knows the page's own, has not loaded and will not.
  const words = translateMain('error.server.noSession').replaceAll('&', '&amp;').replaceAll('<', '&lt;');
  const locale = activeMainLocale();
  const page = `<!doctype html><html lang="${locale}" dir="${localeDirection(locale)}"><meta charset="utf-8"><title>Voltedge Webstudio</title><style>html{background:#111;color:#ddd;font:15px system-ui;padding:40px}</style><p>${words}</p>`;
  response
    .writeHead(403, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': String(Buffer.byteLength(page)), 'Cache-Control': 'no-store' })
    .end(page);
}
