// The preview proxy: where a page in a browser frames the project's own dev server from
// (docs/plans/thin-client.md, "Preview").
//
// Under Electron the canvas frames the dev server directly, because Electron lets the app do three things a browser
// lets no page do: strip the site's no-framing headers from its answers (app/previewFraming.ts), run the canvas's
// script in the frame before any of the site's (the preload, in every subframe), and tell when a frame failed to
// load (preview/previewFailure.ts). The proxy does the same three from outside the browser, for each local server
// the services run (the dev server, a preview of another branch):
//
//   - it answers on a port of its own, so the site and the editor are never one origin, and a site's script can
//     reach nothing of the editor's;
//   - a document asked for by a frame has a reference to the frame script put in it, first, and the site's policy is
//     made to allow exactly that script and to allow being framed. The script itself is served here once, under a name
//     that carries its hash, so a browser reads its several hundred kilobytes once and not with every document;
//   - Vite's live-reload socket and every other upgrade is passed through;
//   - a frame's document that could not be had, or that the site's server failed to render, is reported.
//
// The site's server sees the requests it would see from Electron: its own Host, a loopback Origin, so the guard on
// the editor's control routes passes exactly as before (previewServer/loopbackGuard.ts). The editor's session
// cookie never reaches it: cookies are not kept apart by port, so the browser sends it, and it is taken out here.
//
// The renderer never learns the site's real address. The server swaps it for the proxy's in everything it sends
// and back in everything it receives (`toPage`, `toServer`, used by pageChannels.ts), so the many places that
// compare a frame's origin with the dev server's address hold without knowing a proxy exists.
import http, { type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http';
import net from 'node:net';
import type { Duplex } from 'node:stream';
import { isLoopbackHost } from '../previewServer/loopbackGuard';
import type { SiteAddresses } from '../../shared/ipc/wireProtocol';
import {
  framablePolicy,
  injectionOffset,
  policyNonce,
  servedScript,
  swapOrigin,
  type ServedScript,
  isComponentPreview,
  withoutStyleModules,
} from './previewRewrite';

/** Headers that describe one connection, not the message: each side of the proxy has its own (RFC 9110 §7.6.1). */
const CONNECTION_HEADERS = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);
/** A document's opening this long with no doctype in sight has none: the script goes where the scan stopped. */
const HEAD_SCAN_BYTES_MAX = 64 * 1024;
const SERVER_ERROR_STATUS_MIN = 500;
/** Where the frame script asks for another origin's picture; never the site's own path. */
const FILE_PATH = '/.webstudio/file?';

const LOOPBACK_ADDRESS = '127.0.0.1';

export interface PreviewProxyOptions {
  /** The canvas's in-frame script, as one self-contained program (dist/electron/preload/frameScript.js). */
  readonly frameScript: string;
  /** The editor's session cookie, kept from the site's server. */
  readonly sessionCookieName: string;
  /** The first port to try for a proxy, so a site keeps its origin (and its own storage) from one launch to the next. */
  readonly firstPort: number;
  /** The address the proxies listen on and the name pages reach them by: the editor's own, loopback when absent (editorServer.ts). */
  readonly host?: string;
  readonly publicName?: string;
  readonly https?: boolean;
  /** A frame's document at `address` (the site's own) could not be loaded, or its server failed to render it. */
  readonly onFrameFailure: (address: string) => void;
  /**
   * Reads a public picture for the frame script's drawing of the page (electron/preload/frameDrawing.ts): a site may
   * show another origin's picture and may not read it. Undefined when it is no picture, or not on the public web.
   */
  readonly readPicture: (address: string) => Promise<{ readonly mediaType: string; readonly body: Uint8Array } | undefined>;
  /** A proxy opened or closed: the sites as a page frames them, with their own addresses. */
  readonly onSites: (sites: SiteAddresses) => void;
}

export interface PreviewProxy {
  /**
   * Makes sure each of `upstreams` (origins of local servers the services run) has a proxy, and closes the proxy
   * of every other. Undefined when nothing had to be opened, so the caller goes on at once.
   */
  readonly sync: (upstreams: readonly string[]) => Promise<void> | undefined;
  /** A site's address as a page frames it. */
  readonly toPage: (text: string) => string;
  /** The same, back. */
  readonly toServer: (text: string) => string;
  readonly close: () => void;
}

interface Route {
  readonly upstream: URL;
  readonly server: http.Server;
  /** The page's side of each tunnel that is open: node:http no longer holds an upgraded socket, so closing them is ours. */
  readonly tunnels: Set<Duplex>;
  /** The proxy's own origin, once it listens. */
  origin: string | undefined;
  /** The port this proxy was to have, which is its own until it is dropped; 0 when any port will do. */
  readonly preferred: number;
}

export function createPreviewProxy(options: PreviewProxyOptions): PreviewProxy {
  const script = servedScript(options.frameScript);
  const routes = new Map<string, Route>();
  const opening = new Map<string, Promise<void>>();
  const toProxy = new Map<string, string>();
  const toUpstream = new Map<string, string>();
  // The ports the open proxies were to have. A site whose server starts again is a new origin and a new proxy, and it
  // gets the lowest port that is free again, not one further on: a person who opened the first ports to another
  // computer (`tailscale serve`) has opened the ones a site will ever be on. Ends after one step per open proxy.
  const held = new Set<number>();
  const lowestFreePort = (): number => {
    if (options.firstPort === 0) {
      return 0;
    }
    let port = options.firstPort;
    while (held.has(port)) {
      port += 1;
    }
    return port;
  };
  const tellSites = (): void => options.onSites([...toProxy].map(([own, framed]) => ({ framed, own })));

  const open = (origin: string): Promise<void> => {
    const upstream = new URL(origin);
    const preferred = lowestFreePort();
    held.add(preferred);
    const route: Route = { upstream, server: http.createServer(), tunnels: new Set(), origin: undefined, preferred };
    routes.set(origin, route);
    route.server.on('request', (request, response) => forward(route, request, response));
    route.server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => tunnel(route, request, socket, head));
    return listen(route.server, preferred, options.host ?? LOOPBACK_ADDRESS).then((port) => {
      route.origin = `${options.publicName !== undefined && options.https === true ? 'https' : 'http'}://${options.publicName ?? LOOPBACK_ADDRESS}:${String(port)}`;
      // Still wanted: a server stopped while its proxy was opening has no route any more.
      if (routes.get(origin) === route) {
        toProxy.set(origin, route.origin);
        toUpstream.set(route.origin, origin);
        tellSites();
      } else {
        route.server.close();
      }
    });
  };

  const drop = (origin: string, route: Route): void => {
    routes.delete(origin);
    held.delete(route.preferred);
    toProxy.delete(origin);
    if (route.origin !== undefined) {
      toUpstream.delete(route.origin);
      tellSites();
    }
    route.server.close();
    route.server.closeAllConnections();
    for (const socket of route.tunnels) {
      socket.destroy();
    }
  };

  const forward = (route: Route, request: IncomingMessage, response: ServerResponse): void => {
    if (route.origin === undefined || request.headers.host !== new URL(route.origin).host) {
      // Not this proxy by its own name: a page elsewhere reaching it through a DNS name of its own.
      response.writeHead(403).end();
      return;
    }
    if (request.url === script.path) {
      // Never the site's: a path of ours on the proxy's own origin, which the site's server is not asked for.
      response.writeHead(200, {
        'Content-Type': 'text/javascript; charset=utf-8',
        'Content-Length': String(script.body.length),
        'Cache-Control': 'public, max-age=31536000, immutable',
      });
      response.end(request.method === 'HEAD' ? undefined : script.body);
      return;
    }
    if (request.url?.startsWith(FILE_PATH) === true) {
      picture(request, response, options.readPicture);
      return;
    }
    const frame = request.headers['sec-fetch-dest'] === 'iframe' || request.headers['sec-fetch-dest'] === 'frame';
    const address = `${route.upstream.origin}${request.url ?? '/'}`;
    const outgoing = http.request({
      host: route.upstream.hostname,
      port: route.upstream.port,
      method: request.method,
      path: request.url,
      headers: upstreamHeaders(request.headers, route, { cookie: options.sessionCookieName, identity: frame }),
      setHost: false,
    });
    outgoing.on('response', (answer) => {
      if (frame && (answer.statusCode ?? 0) >= SERVER_ERROR_STATUS_MIN) {
        options.onFrameFailure(address);
      }
      const html = frame && /^text\/html\b/i.test(answer.headers['content-type'] ?? '');
      response.writeHead(answer.statusCode ?? 502, answer.statusMessage, pageHeaders(answer, route, html ? script : undefined));
      if (html) {
        const element = script.element(policyNonce(policiesOf(answer.headers['content-security-policy'])));
        if (isComponentPreview(request.url ?? '')) {
          injectIntoPreview(answer, response, element);
        } else {
          injectScript(answer, response, element);
        }
      } else {
        answer.pipe(response);
      }
    });
    outgoing.on('error', () => {
      if (frame) {
        options.onFrameFailure(address);
      }
      if (response.headersSent) {
        response.destroy();
      } else {
        // The site's server is down or starting. The canvas shows its own notice over the frame; this is what is under it.
        response.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' }).end('The preview server is not answering.'); // i18n-ignore: under the canvas's own notice.
      }
    });
    response.on('close', () => outgoing.destroy());
    request.pipe(outgoing);
  };

  const tunnel = (route: Route, request: IncomingMessage, socket: Duplex, head: Buffer): void => {
    if (route.origin === undefined || request.headers.host !== new URL(route.origin).host) {
      socket.destroy();
      return;
    }
    const upstream = net.connect(Number(route.upstream.port), route.upstream.hostname);
    route.tunnels.add(socket);
    const end = (): void => {
      route.tunnels.delete(socket);
      upstream.destroy();
      socket.destroy();
    };
    upstream.on('error', end);
    upstream.on('close', end);
    socket.on('error', end);
    socket.on('close', end);
    upstream.on('connect', () => {
      const headers = upstreamHeaders(request.headers, route, { cookie: options.sessionCookieName, identity: false, upgrade: true });
      const lines = Object.entries(headers).flatMap(([name, value]) => (Array.isArray(value) ? value : [value]).map((one) => `${name}: ${String(one)}`));
      upstream.write(`${request.method ?? 'GET'} ${request.url ?? '/'} HTTP/1.1\r\n${lines.join('\r\n')}\r\n\r\n`);
      if (head.length > 0) {
        upstream.write(head);
      }
      // From here the two ends talk to each other; the answer to the upgrade is the site's own.
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
  };

  return {
    sync: (upstreams) => {
      const wanted = new Set(upstreams.map(loopbackOrigin).filter((origin) => origin !== undefined));
      for (const [origin, route] of routes) {
        if (!wanted.has(origin)) {
          drop(origin, route);
          opening.delete(origin);
        }
      }
      for (const origin of wanted) {
        if (!routes.has(origin)) {
          const opened = open(origin).finally(() => opening.delete(origin));
          opening.set(origin, opened);
        }
      }
      const pending = [...wanted].map((origin) => opening.get(origin)).filter((opened) => opened !== undefined);
      return pending.length === 0 ? undefined : Promise.all(pending).then(() => undefined);
    },
    toPage: (text) => swapOrigin(text, toProxy),
    toServer: (text) => swapOrigin(text, toUpstream),
    close: () => {
      for (const [origin, route] of routes) {
        drop(origin, route);
      }
    },
  };
}

/** Answers the frame script with a public picture, and nobody but a script of this very page. */
function picture(request: IncomingMessage, response: ServerResponse, read: PreviewProxyOptions['readPicture']): void {
  const address = new URLSearchParams((request.url ?? '').slice(FILE_PATH.length)).get('address');
  if (request.method !== 'GET' || request.headers['sec-fetch-site'] !== 'same-origin' || address === null) {
    response.writeHead(403).end();
    return;
  }
  read(address).then(
    (found) => {
      if (found === undefined) {
        response.writeHead(404).end();
      } else {
        // Never a document: whatever the bytes are, the browser may only take them for the picture they say they are.
        response
          .writeHead(200, { 'Content-Type': found.mediaType, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" })
          .end(found.body);
      }
    },
    (error: unknown) => {
      console.warn('[server] a picture for the canvas could not be read:', error instanceof Error ? error.message : String(error));
      response.writeHead(502).end();
    },
  );
}

/** The origin of a local server's address, or undefined for anything that is not plain http on this computer. */
function loopbackOrigin(address: string): string | undefined {
  if (!URL.canParse(address)) {
    return undefined;
  }
  const url = new URL(address);
  return url.protocol === 'http:' && url.port !== '' && isLoopbackHost(url.host) ? url.origin : undefined;
}

/** Listens on `preferred` on `host`, or on any free port when that one is taken. Resolves with the port. */
function listen(server: http.Server, preferred: number, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const listening = (): void => {
      const address = server.address();
      if (address !== null && typeof address === 'object') {
        resolve(address.port);
      } else {
        reject(new Error('previewProxy: the listener has no port'));
      }
    };
    server.once('error', () => {
      // Taken by another program, or by the last launch that has not let go yet: any free port will do.
      server.once('error', reject);
      server.listen(0, host, listening);
    });
    server.listen(preferred, host, listening);
  });
}

/** The request's headers as the site's own server should see them. */
function upstreamHeaders(
  headers: IncomingHttpHeaders,
  route: Route,
  shape: { readonly cookie: string; readonly identity: boolean; readonly upgrade?: true },
): Record<string, string | string[]> {
  const sent: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || (CONNECTION_HEADERS.has(name) && shape.upgrade === undefined)) {
      continue;
    }
    sent[name] = value;
  }
  sent['host'] = route.upstream.host;
  // The frame's own origin is the proxy's; to the site's server it is the site's. Any other origin is passed as it
  // came, so the site's guard still refuses a page that is not this computer's.
  if (headers.origin !== undefined && headers.origin === route.origin) {
    sent['origin'] = route.upstream.origin;
  }
  if (headers.referer !== undefined && route.origin !== undefined && headers.referer.startsWith(route.origin)) {
    sent['referer'] = route.upstream.origin + headers.referer.slice(route.origin.length);
  }
  const cookies = withoutCookie(headers.cookie, shape.cookie);
  if (cookies === undefined) {
    delete sent['cookie'];
  } else {
    sent['cookie'] = cookies;
  }
  if (shape.identity) {
    // The document is read here to put the script in: it has to arrive as text, not compressed.
    sent['accept-encoding'] = 'identity';
  }
  return sent;
}

function withoutCookie(header: string | undefined, name: string): string | undefined {
  if (header === undefined) {
    return undefined;
  }
  const kept = header
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && part.split('=')[0] !== name);
  return kept.length === 0 ? undefined : kept.join('; ');
}

/** Node joins repeated policies with a comma, which is also how one header carries several: each is its own policy. */
function policiesOf(value: string | readonly string[] | undefined): readonly string[] {
  return value === undefined ? [] : typeof value === 'string' ? value.split(',') : value;
}

/** The site's answer's headers as the page should see them; `script` is given when the frame script goes into the body. */
function pageHeaders(answer: IncomingMessage, route: Route, script: ServedScript | undefined): Record<string, string | string[]> {
  const sent: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(answer.headers)) {
    if (value === undefined || CONNECTION_HEADERS.has(name) || name === 'x-frame-options') {
      continue;
    }
    if (name === 'content-length' && script !== undefined) {
      continue;
    }
    if (name === 'content-security-policy' && script !== undefined) {
      // One that only forbade framing has nothing left to say, and is not sent.
      const policies = policiesOf(value)
        .map((policy) => framablePolicy(policy, { address: `${route.origin ?? ''}${script.path}`, hash: script.hash }))
        .filter((policy) => policy.length > 0);
      if (policies.length > 0) {
        sent[name] = policies;
      }
      continue;
    }
    if (name === 'location' && typeof value === 'string' && route.origin !== undefined) {
      sent[name] = swapOrigin(value, new Map([[route.upstream.origin, route.origin]]));
      continue;
    }
    sent[name] = value;
  }
  if (script !== undefined) {
    // A frame's document is the site as it is now: a copy kept in the engine's caches is memory nothing reads.
    sent['cache-control'] = 'no-store';
  }
  return sent;
}

/**
 * A component preview's document, whole, without its style modules and with `element` at its start. Read to its end
 * first, since a module's element may be split between two chunks; the document is as long as the site makes it.
 */
function injectIntoPreview(answer: IncomingMessage, response: ServerResponse, element: string): void {
  const chunks: Buffer[] = [];
  answer.on('data', (chunk: Buffer) => chunks.push(chunk));
  answer.on('end', () => {
    // One character per byte, as below: the elements looked for are ASCII, and every other byte is written back as it was.
    const document = withoutStyleModules(Buffer.concat(chunks).toString('latin1'));
    const at = injectionOffset(document, 'complete') ?? 0;
    response.write(Buffer.from(document.slice(0, at), 'latin1'));
    response.write(element);
    response.end(Buffer.from(document.slice(at), 'latin1'));
  });
  answer.on('error', () => response.destroy());
}

/** Streams the site's document to the page with `element` put in at its start (previewRewrite.ts injectionOffset). */
function injectScript(answer: IncomingMessage, response: ServerResponse, element: string): void {
  let held: Buffer[] | undefined = [];
  let heldBytes = 0;
  const release = (more: 'more-to-come' | 'complete'): void => {
    if (held === undefined) {
      return;
    }
    const head = Buffer.concat(held);
    // One character per byte: the scan looks for ASCII markup, and an offset in it is an offset in the bytes.
    const at = injectionOffset(head.toString('latin1'), heldBytes >= HEAD_SCAN_BYTES_MAX ? 'complete' : more);
    if (at === undefined) {
      return;
    }
    held = undefined;
    response.write(head.subarray(0, at));
    response.write(element);
    response.write(head.subarray(at));
  };
  answer.on('data', (chunk: Buffer) => {
    if (held === undefined) {
      if (!response.write(chunk)) {
        answer.pause();
        response.once('drain', () => answer.resume());
      }
      return;
    }
    held.push(chunk);
    heldBytes += chunk.length;
    release('more-to-come');
  });
  answer.on('end', () => {
    release('complete');
    response.end();
  });
  answer.on('error', () => response.destroy());
}
