// `net.fetch` for apps (shared/properties/appNet.ts holds the contract): one
// module for Desktop's main process and the Studio server, so both make the
// same request under the same rules.
//
// - Only the hosts the app's manifest declares in `network`, and its sign-in
//   providers' token hosts, are reached; a redirect is followed only to one of
//   them, at most APP_NET_LIMITS.redirectsMax times, and the signed
//   authorization goes only to the host the request named.
// - With `auth`, the host adds `Authorization: Bearer <access token>` from the
//   app's sign-in (appSignIn.ts), so the token never reaches the app for it.
// - No cookies go out and none come back; the request carries no credentials
//   of the host's own.
// - Bounded: the time, and each app's requests a minute. A body is not: it passes in chunks (appNetStreams.ts).
import { assert } from '../../shared/core/assert';
import { appConnectHosts } from '../../shared/properties/appAuth';
import type { AppManifest } from '../../shared/properties/apps';
import { APP_NET_LIMITS, type AppNetRequest, type AppNetResponse } from '../../shared/properties/appNet';
import { NetDownload, type AppNetStreams, type NetUpload } from './appNetStreams';

export interface AppNetDependencies {
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly now: () => number;
  /** The app's access token for one of its providers (appSignIn.ts `token`). */
  readonly accessToken: (manifest: AppManifest, provider: string) => Promise<string>;
  /** Where bodies on their way are kept. */
  readonly streams: AppNetStreams;
}

/** Each app's requests in the last minute. */
export function createAppNetRate(now: () => number): { readonly spend: (appId: string) => void } {
  const spent = new Map<string, number[]>();
  return {
    spend: (appId) => {
      const nowMs = now();
      const recent = (spent.get(appId) ?? []).filter((atMs) => nowMs - atMs < APP_NET_LIMITS.rateWindowMs);
      if (recent.length >= APP_NET_LIMITS.requestsPerMinuteMax) {
        throw new Error(`An app may make at most ${APP_NET_LIMITS.requestsPerMinuteMax} requests a minute through Webstudio; try again shortly`);
      }
      recent.push(nowMs);
      spent.delete(appId);
      spent.set(appId, recent);
      for (const key of spent.keys()) {
        if (spent.size <= APP_NET_LIMITS.rateAppsMax) {
          break;
        }
        spent.delete(key);
      }
      assert(recent.length <= APP_NET_LIMITS.requestsPerMinuteMax, 'The rate window is bounded');
    },
  };
}

/** Makes one request for an app. An undeclared host or a spent rate throws, as an expected failure the caller answers. */
export async function appNetFetch(
  manifest: AppManifest,
  request: AppNetRequest,
  rate: { readonly spend: (appId: string) => void },
  dependencies: AppNetDependencies,
): Promise<AppNetResponse> {
  const allowed = new Set(appConnectHosts(manifest.network, manifest.auth));
  const first = new URL(request.url);
  if (!allowed.has(first.host)) {
    throw new Error(`${first.host} is not declared in ${manifest.name}'s network list`);
  }
  rate.spend(manifest.id);
  const headers = new Headers(request.headers);
  if (request.auth !== undefined) {
    headers.set('authorization', `Bearer ${await dependencies.accessToken(manifest, request.auth)}`);
  }
  const upload = request.upload === undefined ? undefined : await dependencies.streams.take(manifest.id, request.upload);
  try {
    return await follow(manifest, request, { first, headers, allowed, upload }, dependencies);
  } finally {
    upload?.discard();
  }
}

interface Prepared {
  readonly first: URL;
  readonly headers: Headers;
  readonly allowed: ReadonlySet<string>;
  readonly upload: NetUpload | undefined;
}

async function follow(
  manifest: AppManifest,
  request: AppNetRequest,
  { first, headers, allowed, upload }: Prepared,
  dependencies: AppNetDependencies,
): Promise<AppNetResponse> {
  let url = first;
  let method: string = request.method;
  let body: Blob | undefined =
    upload?.body ?? (request.body === undefined ? undefined : new Blob([Buffer.from(request.body, request.encoding === 'base64' ? 'base64' : 'utf8')]));
  // Until the answer starts; the time a large body takes to send is added to it.
  const abort = new AbortController();
  const startMsMax = APP_NET_LIMITS.timeoutMs + Math.ceil(((body?.size ?? 0) / APP_NET_LIMITS.uploadBytesPerSecondMin) * 1000);
  const timer = setTimeout(() => abort.abort(new Error('timed out')), startMsMax);
  try {
    // Bounded: each turn follows one redirect, and there are at most redirectsMax of them.
    for (let redirects = 0; redirects <= APP_NET_LIMITS.redirectsMax; redirects += 1) {
      const response = await send(dependencies, url, { method, headers, body, signal: abort.signal });
      const location = response.status >= 300 && response.status < 400 ? (response.headers.get('location') ?? undefined) : undefined;
      if (location === undefined) {
        clearTimeout(timer);
        return await answer(response, url, { manifest, request, abort, streams: dependencies.streams });
      }
      const next = new URL(location, url);
      if (next.protocol !== 'https:' || !allowed.has(next.host)) {
        throw new Error(`${manifest.name}'s request was redirected to ${next.host}, which its network list does not declare`);
      }
      // The signed authorization is for the host the app named; a redirect elsewhere goes without it.
      if (next.host !== first.host) {
        headers.delete('authorization');
      }
      if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === 'POST')) {
        method = 'GET';
        body = undefined;
        headers.delete('content-type');
      }
      url = next;
    }
    throw new Error(`${manifest.name}'s request was redirected more than ${APP_NET_LIMITS.redirectsMax} times`);
  } finally {
    clearTimeout(timer);
  }
}

async function send(
  dependencies: AppNetDependencies,
  url: URL,
  init: { readonly method: string; readonly headers: Headers; readonly body: Blob | undefined; readonly signal: AbortSignal },
): Promise<Response> {
  try {
    return await dependencies.fetch(url.toString(), {
      method: init.method,
      headers: init.headers,
      ...(init.body === undefined ? {} : { body: init.body }),
      redirect: 'manual',
      credentials: 'omit',
      signal: init.signal,
    });
  } catch (error: unknown) {
    throw new Error(`${url.host} did not answer: ${error instanceof Error ? error.message : String(error)}`.slice(0, 300));
  }
}

interface Answering {
  readonly manifest: AppManifest;
  readonly request: AppNetRequest;
  readonly abort: AbortController;
  readonly streams: AppNetStreams;
}

async function answer(response: Response, url: URL, { manifest, request, abort, streams }: Answering): Promise<AppNetResponse> {
  const head = { status: response.status, url: url.toString(), headers: passedHeaders(response) };
  const download = new NetDownload(response.body?.getReader(), abort, APP_NET_LIMITS.timeoutMs);
  if (request.reply === 'stream') {
    return { ...head, body: '', encoding: 'base64', next: streams.keep(manifest.id, download) };
  }
  const { bytes, done } = await download.first();
  if (!done) {
    return { ...head, body: Buffer.from(bytes).toString('base64'), encoding: 'base64', next: streams.keep(manifest.id, download) };
  }
  const text = textOf(bytes);
  return text === undefined ? { ...head, body: Buffer.from(bytes).toString('base64'), encoding: 'base64' } : { ...head, body: text, encoding: 'utf8' };
}

function passedHeaders(response: Response): Record<string, string> {
  const headers: Record<string, string> = {};
  let count = 0;
  response.headers.forEach((value, name) => {
    const lower = name.toLowerCase();
    // Cookies stay out of an app's hands, as they stay out of its requests.
    if (lower === 'set-cookie' || lower === 'set-cookie2' || count >= APP_NET_LIMITS.headersMax * 4) {
      return;
    }
    headers[lower] = value.slice(0, APP_NET_LIMITS.headerCharsMax);
    count += 1;
  });
  return headers;
}

function textOf(bytes: Uint8Array): string | undefined {
  if (bytes.includes(0)) {
    return undefined;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}
