// Who the editor's server answers: this computer's own browser, on a page that holds this launch's session.
//
// The server holds everything `window.avb` reaches (the person's files, their shells, their agents), and it
// listens on a port any program on the computer can connect to and any page in the person's browser can aim a
// request at. So every request is asked three things before it reaches a route (docs/plans/thin-client.md):
//
//   Host      names this server on loopback: its own port, by an address that can only be this computer. A page
//             on another site that reaches 127.0.0.1 through a DNS name of its own (rebinding) is refused here.
//   Origin    when the browser sends one, it is this server's own. A page of another origin, the previewed site's
//             included, cannot call a route or open the socket through the person's browser.
//   Session   the cookie only a launch link gives. Another program on the computer has no link.
//
// Cookies are not kept apart by port, so the previewed site (another port of the same host) is the same *site* as
// the editor to a browser, and a SameSite cookie goes with its requests. That is why Origin and `Sec-Fetch-Site`
// are checked on every route and the cookie alone is never enough; the cookie's name carries the port so two
// servers on one computer do not overwrite each other's session.
//
// The launch link carries a token that works once: the first page to present it is given the cookie and sent on
// to the same address without it, so the token does not stay in the address bar, the history or a Referer.
//
// The session outlives the launch: its cookie is made from a secret kept in the user data folder (sessionSecret.ts),
// so a page left open while the server was started again is still signed in, and its app frames' signed addresses
// still hold. A browser that never had a link still has nothing: first contact is the launch's own token, new at
// every launch. Signing out makes a new secret, which ends every session made from the old one.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { assert } from '../../shared/core/assert';
import type { SessionSecret } from './sessionSecret';

/** The names a browser on this computer reaches this server by. */
const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost', '[::1]'] as const;
const SECRET_BYTES = 32;
/** An app link's signature: 32 of the HMAC's 43 base64url characters, 192 bits, which nobody guesses. */
const SIGNATURE_CHARS = 32;

/** How far from this server's own page a request may come: only its own origin, or any page of this host (see `/asset`). */
type RequestReach = 'own-origin' | 'own-site';

export interface LaunchAccess {
  /** The token of the launch link that works now. Each works once (`claimLink`). */
  readonly linkToken: () => string;
  /** Takes a link token: true once per token, after which the next link has a new one. */
  readonly claimLink: (token: string) => boolean;
  /** The `Set-Cookie` values that give a page the session, and say what it runs in. */
  readonly sessionCookies: (client: 'tab' | 'shell') => readonly string[];
  /**
   * What the page that made the request runs in: the desktop shell's window, which opened a link that said so, or a
   * browser's tab. Only looks and pickers follow it (the window's drag region, the native file dialog); nobody gains
   * anything by claiming to be the other.
   */
  readonly clientOf: (headers: IncomingHttpHeaders) => 'tab' | 'shell';
  /** The session cookie's name: the preview proxy keeps it from the site's own server (previewProxy.ts). */
  readonly cookieName: string;
  /**
   * Signs every page out, in every browser: the secret their sessions were made from is replaced. Answers the
   * `Set-Cookie` values that take the cookies back from the browser that asked.
   */
  readonly endSessions: () => readonly string[];
  /** Whether the request names this server, comes from a page allowed to ask, and (for anything but a GET) says where it came from. */
  readonly fromOwnPage: (method: string, headers: IncomingHttpHeaders, reach: RequestReach) => boolean;
  /** Whether the request carries the session. */
  readonly hasSession: (headers: IncomingHttpHeaders) => boolean;
  /** The token later launches present to hand a folder or a link over (desktop/README.md, "What the server must do"). */
  readonly handOffToken: string;
  readonly isHandOff: (headers: IncomingHttpHeaders) => boolean;
  /** Whether the caller holds the key this server's person gave another computer's desktop app. False when there is no key. */
  readonly isClient: (headers: IncomingHttpHeaders) => boolean;
  /** Whether a Host header names this server. */
  readonly isOwnHost: (host: string | undefined) => boolean;
  /** The signature that lets an app's sandboxed frame, which carries no cookie, fetch that app's files and no other's. */
  readonly signApp: (appId: string) => string;
  readonly isAppSignature: (appId: string, signature: string) => boolean;
}

export interface LaunchAccessOptions {
  readonly random?: (bytes: number) => Buffer;
  /**
   * The name other computers open this server by, when it listens beyond loopback (the settings file's `host` and
   * `name`). A request may name the server so; any other name is still a page elsewhere trying its luck.
   */
  readonly publicName?: string;
  /** Whether pages reach `publicName` over HTTPS, which something in front of the server adds. Loopback is always plain http. */
  readonly https?: boolean;
  /** What another computer's desktop app proves itself with to be given a sign-in link (`isClient`). */
  readonly clientKey?: string;
  /** The secret kept from launch to launch. Without one, sessions end with the launch that gave them. */
  readonly kept?: SessionSecret;
}

export function createLaunchAccess(port: number, options: LaunchAccessOptions = {}): LaunchAccess {
  assert(Number.isInteger(port), 'createLaunchAccess: a port is a whole number');
  assert(port > 0, 'createLaunchAccess: the server is listening');
  const random = options.random ?? randomBytes;
  const secret = (): string => random(SECRET_BYTES).toString('hex');
  // What the session and the app links are made from. Each is derived for its one use, so neither tells the other,
  // and the session for this port, so a second server on the same data folder has a session of its own.
  let root = options.kept?.current() ?? random(SECRET_BYTES);
  const derive = (use: string): Buffer => createHmac('sha256', root).update(use).digest();
  let session = derive(`session:${String(port)}`).toString('hex');
  let appKey = derive('app-links');
  const handOffToken = secret();
  const cookieName = `webstudio-session-${String(port)}`;
  const clientCookieName = `webstudio-client-${String(port)}`;
  let link = secret();
  const signApp = (appId: string): string => createHmac('sha256', appKey).update(appId).digest('base64url').slice(0, SIGNATURE_CHARS);
  return {
    linkToken: () => link,
    claimLink: (token) => {
      if (!sameText(token, link)) {
        return false;
      }
      link = secret();
      return true;
    },
    // HttpOnly: no script reads it, the previewed site's least of all. SameSite=Strict: a link on another site
    // never arrives signed in. No Secure: loopback is plain http, and nothing leaves the computer. No Max-Age: the
    // browser's own session decides how long it keeps it; the server decides how long it is worth anything.
    sessionCookies: (client) => [
      `${cookieName}=${session}; HttpOnly; SameSite=Strict; Path=/`,
      `${clientCookieName}=${client}; HttpOnly; SameSite=Strict; Path=/`,
    ],
    clientOf: (headers) => (cookieValue(headers.cookie, clientCookieName) === 'shell' ? 'shell' : 'tab'),
    cookieName,
    endSessions: () => {
      root = options.kept?.rotate() ?? random(SECRET_BYTES);
      session = derive(`session:${String(port)}`).toString('hex');
      appKey = derive('app-links');
      return [`${cookieName}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`, `${clientCookieName}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`];
    },
    fromOwnPage: (method, headers, reach) => fromOwnPage(method, headers, { port, reach, publicName: options.publicName, https: options.https === true }),
    hasSession: (headers) => sameText(cookieValue(headers.cookie, cookieName) ?? '', session),
    handOffToken,
    isHandOff: (headers) => sameText(headers.authorization ?? '', `Bearer ${handOffToken}`),
    isClient: (headers) => options.clientKey !== undefined && sameText(headers.authorization ?? '', `Bearer ${options.clientKey}`),
    isOwnHost: (host) => isOwnHost(host, port, options.publicName),
    signApp,
    isAppSignature: (appId, signature) => sameText(signature, signApp(appId)),
  };
}

/** Whether a Host header names this server: a loopback name, or the one name it is given for other computers, and this port, exactly. */
export function isOwnHost(host: string | undefined, port: number, publicName?: string): boolean {
  if (host === undefined) {
    return false;
  }
  const named = host.toLowerCase();
  const names = publicName === undefined ? LOOPBACK_HOSTS : [...LOOPBACK_HOSTS, publicName.toLowerCase()];
  return names.some((name) => named === `${name}:${String(port)}`);
}

function fromOwnPage(
  method: string,
  headers: IncomingHttpHeaders,
  own: { readonly port: number; readonly reach: RequestReach; readonly publicName: string | undefined; readonly https: boolean },
): boolean {
  const host = headers.host;
  if (!isOwnHost(host, own.port, own.publicName)) {
    return false;
  }
  const origin = headers.origin;
  // A browser sends Origin with every request that changes something and with every WebSocket; a GET of a page or
  // a picture may come without one. With one, it is this server's own address, as the Host header spelled it.
  if (origin === undefined) {
    if (method !== 'GET' && method !== 'HEAD') {
      return false;
    }
  } else {
    // By its public name the page is under whatever scheme stands in front; by a loopback name, plain http.
    const named = String(host).toLowerCase();
    const scheme = own.https && own.publicName !== undefined && named === `${own.publicName.toLowerCase()}:${String(own.port)}` ? 'https' : 'http';
    if (origin !== `${scheme}://${named}` && origin !== `${scheme}://${String(host)}`) {
      return false;
    }
  }
  // What the browser itself says of the page that asked, where it says it (every current browser does). `none` is
  // the person: an address typed, a bookmark, a link opened from another program.
  const site = headers['sec-fetch-site'];
  if (site === undefined || site === 'same-origin' || site === 'none') {
    return true;
  }
  return site === 'same-site' && own.reach === 'own-site';
}

/** The value of the cookie `name` in a Cookie header, or undefined. The header's length is Node's to bound (16 KiB of headers in all). */
function cookieValue(header: string | undefined, name: string): string | undefined {
  if (header === undefined) {
    return undefined;
  }
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) {
      return part.slice(at + 1).trim();
    }
  }
  return undefined;
}

/** Whether two secrets are the same, in time that does not depend on where they differ. */
function sameText(given: string, expected: string): boolean {
  const left = Buffer.from(given, 'utf8');
  const right = Buffer.from(expected, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
}
