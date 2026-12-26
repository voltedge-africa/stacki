// `webstudio.net.fetch` (docs/apps.md, "Calling services from Webstudio"): a request
// the host makes for an app, for the services that send no CORS headers (an
// app frame's own fetch to them always fails) and so the app need never hold a
// token. This module is the contract: the request an app may make, every
// bound, and the answer. The request itself runs in Desktop's main process or
// the Studio server (electron/project/appNetFetch.ts), to the hosts the app's
// manifest declares in `network` and its sign-in providers' token hosts only.
//
// A body of any size passes, either way, in chunks, and neither the host nor the editor's page holds more than a chunk
// of it (AGENTS.md rule 11). A request body too large to send along is uploaded first, a chunk at a time, into a file
// (`net.upload`); a response larger than a chunk answers with `next`, and the rest is asked for chunk by chunk
// (`net.read`), so a slow app slows the download and fills nothing. The SDK does both inside `webstudio.net`.
import { assert } from '../core/assert';
import { record, text } from '../core/boundary';
import { parseAuthProviderId } from './appAuth';

export const APP_NET_LIMITS = {
  urlCharsMax: 4096,
  /** How a body is cut on its way, either way: not how much of it may pass. */
  chunkBytes: 256 * 1024,
  /** A body nobody has asked for, or added to, this long is let go. */
  streamIdleMs: 300_000,
  /** The slowest upload waited for: its time is added to `timeoutMs`. */
  uploadBytesPerSecondMin: 64 * 1024,
  /** Headers one request sends, and one response answers with. */
  headersMax: 32,
  headerCharsMax: 8192,
  /** How long the answer may take to start, redirects included, and then each next chunk of it. */
  timeoutMs: 30_000,
  /** Redirects followed, each to a declared host. */
  redirectsMax: 3,
  /** Requests one app may make in a minute. */
  requestsPerMinuteMax: 120,
  /** The window the rate counts over. */
  rateWindowMs: 60_000,
  /** Apps whose rates one host tracks at once (APP_LIMITS.appsMax). */
  rateAppsMax: 50,
} as const satisfies Record<string, number>;

export const APP_NET_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type AppNetMethod = (typeof APP_NET_METHODS)[number];

/**
 * Headers an app may not send: the browser's and the transport's own, and
 * cookies, which a host request never carries. `authorization` is refused only
 * when the request names `auth`, where the host sets it.
 */
const FORBIDDEN_HEADERS = /^(?:cookie|cookie2|host|connection|content-length|transfer-encoding|keep-alive|upgrade|te|trailer|origin|referer|proxy-.*|sec-.*)$/;

export interface AppNetRequest {
  readonly url: string;
  readonly method: AppNetMethod;
  readonly headers: Readonly<Record<string, string>>;
  /** The body as text, or base64 when `encoding` says so. */
  readonly body: string | undefined;
  readonly encoding: 'utf8' | 'base64';
  /** The id of a body uploaded before (`net.upload`), in place of `body`. */
  readonly upload: string | undefined;
  /** `stream`: answer with the head at once and `next`, whatever the body's size. */
  readonly reply: 'whole' | 'stream';
  /** A sign-in provider of the app: the host adds `Authorization: Bearer <its access token>`. */
  readonly auth: string | undefined;
}

export interface AppNetResponse {
  readonly status: number;
  /** The final URL, after redirects. */
  readonly url: string;
  /** Lowercase names; `set-cookie` is never passed on. */
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  /** `utf8` when the body is text, else `base64`. */
  readonly encoding: 'utf8' | 'base64';
  /** Present when `body` is only the first of it, `base64`: the id the rest is read by. */
  readonly next?: string | undefined;
}

/** What is done with a body on its way (`net.upload`, `net.read`, `net.cancel`). */
export type AppNetStreamOperation =
  | { readonly kind: 'upload'; readonly upload: string | undefined; readonly chunk: string }
  | { readonly kind: 'read'; readonly stream: string }
  | { readonly kind: 'cancel'; readonly stream: string };

export type AppNetStreamAnswer =
  | { readonly kind: 'upload'; readonly upload: string }
  | { readonly kind: 'read'; readonly body: string; readonly done: boolean }
  | { readonly kind: 'cancel' };

/** `net.fetch`'s params: an https URL, a known method, bounded headers and body. */
export function parseAppNetRequest(input: unknown): AppNetRequest {
  const value = record(input);
  const url = parseNetURL(value['url']);
  const method = value['method'] === undefined ? 'GET' : APP_NET_METHODS.find((known) => known === text(value['method']).toUpperCase());
  if (method === undefined) {
    throw new Error(`method is one of ${APP_NET_METHODS.join(', ')}`);
  }
  const auth = value['auth'] === undefined ? undefined : parseAuthProviderId(value['auth']);
  const headers = parseHeaders(value['headers'], { authBySigning: auth !== undefined });
  const encoding = value['encoding'] === undefined ? 'utf8' : value['encoding'] === 'base64' ? 'base64' : value['encoding'] === 'utf8' ? 'utf8' : undefined;
  if (encoding === undefined) {
    throw new Error('encoding is utf8 or base64');
  }
  let body: string | undefined;
  if (value['body'] !== undefined) {
    body = encoding === 'base64' ? base64Text(value['body']) : content(value['body']);
  }
  const upload = value['upload'] === undefined ? undefined : parseStreamId(value['upload']);
  if ((body !== undefined || upload !== undefined) && (method === 'GET' || method === 'HEAD')) {
    throw new Error(`A ${method} request has no body`);
  }
  if (body !== undefined && upload !== undefined) {
    throw new Error('A request has a body or an upload, not both');
  }
  const reply = value['reply'] === 'stream' ? 'stream' : 'whole';
  return { url, method, headers, body, encoding, upload, reply, auth };
}

/** An operation on a body on its way, as an app sends it and as it crosses IPC or HTTP. */
export function parseAppNetStreamOperation(input: unknown): AppNetStreamOperation {
  const value = record(input);
  switch (value['kind']) {
    case 'upload':
      return { kind: 'upload', upload: value['upload'] === undefined ? undefined : parseStreamId(value['upload']), chunk: base64Text(value['chunk']) };
    case 'read':
    case 'cancel':
      return { kind: value['kind'], stream: parseStreamId(value['stream']) };
    default:
      throw new Error('A stream operation is upload, read or cancel');
  }
}

export function parseAppNetStreamAnswer(input: unknown): AppNetStreamAnswer {
  const value = record(input);
  switch (value['kind']) {
    case 'upload':
      return { kind: 'upload', upload: parseStreamId(value['upload']) };
    case 'read':
      return { kind: 'read', body: content(value['body']), done: value['done'] === true };
    case 'cancel':
      return { kind: 'cancel' };
    default:
      throw new Error('A stream answer is upload, read or cancel');
  }
}

/** `net.upload`'s params, without the kind the method names. */
export const parseAppNetUpload = (input: unknown): AppNetStreamOperation => parseAppNetStreamOperation({ ...record(input), kind: 'upload' });
export const parseAppNetRead = (input: unknown): AppNetStreamOperation => parseAppNetStreamOperation({ ...record(input), kind: 'read' });
export const parseAppNetCancel = (input: unknown): AppNetStreamOperation => parseAppNetStreamOperation({ ...record(input), kind: 'cancel' });

function parseStreamId(input: unknown): string {
  const value = text(input);
  if (!/^[0-9a-f-]{36}$/.test(value)) {
    throw new Error('Not a stream id');
  }
  return value;
}

// A body is the person's content: as long as it is (AGENTS.md rule 11).
function content(input: unknown): string {
  if (typeof input !== 'string') {
    throw new Error('A body is a string');
  }
  return input;
}

function base64Text(input: unknown): string {
  const value = content(input);
  if (value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) {
    throw new Error('body is not base64');
  }
  return value;
}

/** An https URL without credentials, bounded. Which hosts it may name is the host's to check against the manifest. */
export function parseNetURL(input: unknown): string {
  const value = text(input);
  if (value.length === 0 || value.length > APP_NET_LIMITS.urlCharsMax) {
    throw new Error(`url is 1 to ${APP_NET_LIMITS.urlCharsMax} characters`);
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('url is not a URL');
  }
  if (url.protocol !== 'https:') {
    throw new Error('url starts with https://');
  }
  if (url.username !== '' || url.password !== '') {
    throw new Error('url carries no credentials');
  }
  assert(url.hostname.length > 0, 'An https URL has a host');
  return url.toString();
}

function parseHeaders(input: unknown, options: { readonly authBySigning: boolean }): Readonly<Record<string, string>> {
  if (input === undefined) {
    return {};
  }
  const entries = Object.entries(record(input));
  if (entries.length > APP_NET_LIMITS.headersMax) {
    throw new Error(`A request sends at most ${APP_NET_LIMITS.headersMax} headers`);
  }
  const headers: Record<string, string> = {};
  for (const [rawName, rawValue] of entries) {
    const name = rawName.toLowerCase();
    if (!/^[a-z0-9!#$%&'*+.^_`|~-]{1,128}$/.test(name)) {
      throw new Error(`"${rawName.slice(0, 40)}" is not a header name`);
    }
    if (FORBIDDEN_HEADERS.test(name)) {
      throw new Error(`Apps cannot send the ${name} header`);
    }
    if (name === 'authorization' && options.authBySigning) {
      throw new Error('With auth, Webstudio sets the authorization header itself');
    }
    const headerValue = text(rawValue);
    if (headerValue.length > APP_NET_LIMITS.headerCharsMax || /[\r\n\0]/.test(headerValue)) {
      throw new Error(`The ${name} header is one line of at most ${APP_NET_LIMITS.headerCharsMax} characters`);
    }
    headers[name] = headerValue;
  }
  return headers;
}

/** An answer as it crosses IPC or HTTP. */
export function parseAppNetResponse(input: unknown): AppNetResponse {
  const value = record(input);
  const status = value['status'];
  if (typeof status !== 'number' || !Number.isSafeInteger(status) || status < 100 || status > 599) {
    throw new Error('A response has an HTTP status');
  }
  const encoding = value['encoding'] === 'base64' ? 'base64' : value['encoding'] === 'utf8' ? 'utf8' : undefined;
  if (encoding === undefined) {
    throw new Error('A response body is utf8 or base64');
  }
  const body = content(value['body']);
  const headerEntries = Object.entries(record(value['headers']));
  if (headerEntries.length > APP_NET_LIMITS.headersMax * 4) {
    throw new Error('A response has too many headers');
  }
  const headers: Record<string, string> = {};
  for (const [name, raw] of headerEntries) {
    headers[name] = text(raw).slice(0, APP_NET_LIMITS.headerCharsMax);
  }
  const next = value['next'] === undefined ? undefined : parseStreamId(value['next']);
  return { status, url: parseNetURL(value['url']), headers, body, encoding, ...(next === undefined ? {} : { next }) };
}
