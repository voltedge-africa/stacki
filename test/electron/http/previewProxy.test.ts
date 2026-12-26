// Goal: a page in a browser can frame the project's own dev server through the proxy, and only that: a site that
// forbids framing is framable, a site with a strict script policy runs the frame script and nothing else it did not
// allow, the site's server sees its own address and never the editor's session, live-reload sockets pass, a frame
// that cannot load is reported, and a request that does not name the proxy is refused.
// Method: real stand-in site servers on loopback, the proxy from the build in front of them, and requests written
// as a browser's frame writes them. No clock: each step awaits the answer it is about.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import http, { type IncomingHttpHeaders } from 'node:http';
import net from 'node:net';
import type { Duplex } from 'node:stream';
import { test, type TestContext } from 'vite-plus/test';
import { createPreviewProxy, type PreviewProxy } from '#dist/electron/http/previewProxy.js';
import type { SiteAddresses } from '#dist/shared/ipc/wireProtocol.js';

const FRAME_SCRIPT = 'window.__webstudioFrame = true;';
const SCRIPT_DIGEST = `sha256-${createHash('sha256').update(FRAME_SCRIPT).digest('base64')}`;
/** The element a framed document starts with: the frame script by its address on the proxy. */
const SCRIPT_ELEMENT = new RegExp(`<script src="(/\\.webstudio/frame-[0-9a-f]{32}\\.js)" integrity="${SCRIPT_DIGEST.replaceAll('+', '\\+')}"></script>`);
const SESSION_COOKIE = 'webstudio-session-47610';
const PAGE = '<!DOCTYPE html>\n<html><head><title>Site</title></head><body><h1>Site</h1></body></html>';

interface Site {
  readonly origin: string;
  /** The headers of each request the site's server received, newest last. */
  readonly seen: IncomingHttpHeaders[];
}

async function listenOn(server: http.Server, context: TestContext): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  context.onTestFinished(() => {
    server.closeAllConnections();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object');
  return address.port;
}

/** A site whose every page carries `headers`. `/moved` redirects to its own `/about/`; `/broken` fails to render. */
async function site(context: TestContext, headers: Readonly<Record<string, string | string[]>>): Promise<Site> {
  const seen: IncomingHttpHeaders[] = [];
  let origin = '';
  const server = http.createServer((request, response) => {
    seen.push(request.headers);
    if (request.url === '/moved') {
      response.writeHead(302, { Location: `${origin}/about/` }).end();
    } else if (request.url === '/broken') {
      response.writeHead(500, { 'Content-Type': 'text/html' }).end('<!DOCTYPE html><p>render failed</p>');
    } else if (request.url === '/data.json') {
      response.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '11' }).end('{"ok":true}');
    } else {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': String(Buffer.byteLength(PAGE)), ...headers }).end(PAGE);
    }
  });
  origin = `http://127.0.0.1:${String(await listenOn(server, context))}`;
  return { origin, seen };
}

interface Proxied {
  readonly proxy: PreviewProxy;
  /** The proxy's origin for the site. */
  readonly origin: string;
  readonly failures: string[];
  /** What the page was told of the sites' own addresses, in order. */
  readonly sites: SiteAddresses[];
}

async function proxyFor(context: TestContext, upstream: string): Promise<Proxied> {
  const failures: string[] = [];
  const sites: SiteAddresses[] = [];
  const proxy = createPreviewProxy({
    frameScript: FRAME_SCRIPT,
    sessionCookieName: SESSION_COOKIE,
    firstPort: 0,
    onFrameFailure: (address) => failures.push(address),
    onSites: (told) => sites.push(told),
    readPicture: async (address) => (address === 'https://cdn.example/a.png' ? { mediaType: 'image/png', body: Buffer.from('png') } : undefined),
  });
  context.onTestFinished(() => proxy.close());
  const opening = proxy.sync([upstream]);
  assert.ok(opening !== undefined, 'a new site has a proxy to open');
  await opening;
  assert.equal(proxy.sync([upstream]), undefined, 'nothing more to open for a site that has its proxy');
  const origin = proxy.toPage(upstream);
  assert.notEqual(origin, upstream);
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(proxy.toServer(`${origin}/about/`), `${upstream}/about/`);
  return { proxy, origin, failures, sites };
}

interface Answer {
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

/** A request written header for header, which `fetch` does not allow (Host, Origin, Sec-Fetch-Dest are its own). */
function ask(origin: string, path: string, headers: Readonly<Record<string, string>>): Promise<Answer> {
  const url = new URL(origin);
  return new Promise((resolve, reject) => {
    const request = http.request({ host: url.hostname, port: url.port, path, headers: { host: url.host, ...headers } }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    request.on('error', reject);
    request.end();
  });
}

const FRAME = { 'sec-fetch-dest': 'iframe' } as const;

test('a site that forbids framing is framed, with the frame script first in its document', async (context) => {
  const forbidding = await site(context, { 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "frame-ancestors 'none'" });
  const { origin } = await proxyFor(context, forbidding.origin);
  const framed = await ask(origin, '/', FRAME);
  assert.equal(framed.status, 200);
  assert.equal(framed.headers['x-frame-options'], undefined);
  assert.equal(framed.headers['content-security-policy'], undefined, 'nothing is left of a policy that only forbade framing');
  assert.equal(
    framed.body.replace(SCRIPT_ELEMENT, '[script]'),
    '<!DOCTYPE html>[script]\n<html><head><title>Site</title></head><body><h1>Site</h1></body></html>',
  );
  // The length the site declared no longer holds, so it is not passed on.
  assert.equal(framed.headers['content-length'], undefined);
});

test('the frame script is served once, by a name of its own that a browser may keep, and the page learns the site’s real address', async (context) => {
  const plain = await site(context, {});
  const { origin, sites } = await proxyFor(context, plain.origin);
  const address = SCRIPT_ELEMENT.exec((await ask(origin, '/', FRAME)).body)?.[1];
  assert.ok(address !== undefined);
  const script = await ask(origin, address, { 'sec-fetch-dest': 'script' });
  assert.equal(script.body, FRAME_SCRIPT);
  assert.match(String(script.headers['cache-control']), /immutable/);
  assert.match(String(script.headers['content-type']), /^text\/javascript/);
  assert.deepEqual(sites, [[{ framed: origin, own: plain.origin }]]);
});

test('a public picture is read for a script of the framed page, and for nobody else', async (context) => {
  const plain = await site(context, {});
  const { origin } = await proxyFor(context, plain.origin);
  const path = `/.webstudio/file?address=${encodeURIComponent('https://cdn.example/a.png')}`;
  const own = await ask(origin, path, { 'sec-fetch-site': 'same-origin' });
  assert.deepEqual([own.status, own.headers['content-type'], own.body], [200, 'image/png', 'png']);
  assert.match(String(own.headers['content-security-policy']), /sandbox/);
  assert.equal((await ask(origin, path, { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await ask(origin, path, {})).status, 403);
  assert.equal((await ask(origin, '/.webstudio/file?address=x', { 'sec-fetch-site': 'same-origin' })).status, 404);
  assert.equal(plain.seen.length, 0, 'the site’s own server is never asked');
});

test('a site that goes by a nonce has its own nonce on the frame script', async (context) => {
  const strict = await site(context, { 'Content-Security-Policy': "script-src 'nonce-r4nd0m' 'strict-dynamic'" });
  const { origin } = await proxyFor(context, strict.origin);
  assert.match((await ask(origin, '/', FRAME)).body, /<script src="[^"]+" integrity="[^"]+" nonce="r4nd0m"><\/script>/);
});

test('a site with a strict script policy allows the frame script by its address and hash, and nothing more', async (context) => {
  const strict = await site(context, { 'Content-Security-Policy': "default-src 'self'; script-src 'self'; frame-ancestors 'self'" });
  const { origin } = await proxyFor(context, strict.origin);
  const framed = await ask(origin, '/', FRAME);
  const address = SCRIPT_ELEMENT.exec(framed.body)?.[1];
  assert.equal(framed.headers['content-security-policy'], `default-src 'self'; script-src 'self' ${origin}${String(address)} '${SCRIPT_DIGEST}'`);
});

test('the same page opened in a tab of its own, and everything that is not a framed document, passes untouched', async (context) => {
  const plain = await site(context, { 'X-Frame-Options': 'SAMEORIGIN', 'Content-Security-Policy': "script-src 'self'" });
  const { origin } = await proxyFor(context, plain.origin);
  const tab = await ask(origin, '/', { 'sec-fetch-dest': 'document' });
  assert.equal(tab.body, PAGE);
  assert.equal(tab.headers['content-security-policy'], "script-src 'self'");
  assert.equal(tab.headers['content-length'], String(Buffer.byteLength(PAGE)));
  // Framing is still allowed: the header that forbids it is the browser's to obey, and the canvas is what frames.
  assert.equal(tab.headers['x-frame-options'], undefined);
  const data = await ask(origin, '/data.json', FRAME);
  assert.equal(data.body, '{"ok":true}');
  assert.equal(data.headers['content-length'], '11');
});

test("the site's server sees its own address, a loopback origin, and never the editor's session", async (context) => {
  const watched = await site(context, {});
  const { origin } = await proxyFor(context, watched.origin);
  await ask(origin, '/', {
    ...FRAME,
    origin,
    referer: `${origin}/about/`,
    cookie: `theme=dark; ${SESSION_COOKIE}=secret; cart=3`,
    'accept-encoding': 'gzip, br',
  });
  const headers = watched.seen.at(-1);
  assert.ok(headers !== undefined);
  assert.equal(headers.host, new URL(watched.origin).host);
  assert.equal(headers.origin, watched.origin);
  assert.equal(headers.referer, `${watched.origin}/about/`);
  assert.equal(headers.cookie, 'theme=dark; cart=3');
  // The document is read to put the script in, so it is asked for uncompressed.
  assert.equal(headers['accept-encoding'], 'identity');

  await ask(origin, '/', { cookie: `${SESSION_COOKIE}=secret` });
  assert.equal(watched.seen.at(-1)?.cookie, undefined, 'a request whose only cookie was the session carries none');
  // Another page's origin is passed as it came, so the site's own guard still sees who is asking.
  await ask(origin, '/', { origin: 'https://evil.example' });
  assert.equal(watched.seen.at(-1)?.origin, 'https://evil.example');
});

test("a redirect to the site's own address comes back as the proxy's", async (context) => {
  const moving = await site(context, {});
  const { origin } = await proxyFor(context, moving.origin);
  const moved = await ask(origin, '/moved', FRAME);
  assert.equal(moved.status, 302);
  assert.equal(moved.headers.location, `${origin}/about/`);
});

test('a request that does not name the proxy is refused before the site hears of it', async (context) => {
  const guarded = await site(context, {});
  const { origin } = await proxyFor(context, guarded.origin);
  const before = guarded.seen.length;
  for (const host of ['evil.example', `evil.example:${new URL(origin).port}`, new URL(guarded.origin).host, 'localhost']) {
    assert.equal((await ask(origin, '/', { host })).status, 403, host);
  }
  assert.equal(guarded.seen.length, before);
});

test("a frame's document that fails to render, or cannot be had at all, is reported by the site's own address", async (context) => {
  const failing = await site(context, {});
  const { proxy, origin, failures } = await proxyFor(context, failing.origin);
  const broken = await ask(origin, '/broken', FRAME);
  assert.equal(broken.status, 500);
  assert.ok(broken.body.includes('render failed'), 'the error page is still shown under the notice');
  assert.deepEqual(failures, [`${failing.origin}/broken`]);
  // The same failure outside a frame is nobody's canvas.
  await ask(origin, '/broken', {});
  assert.equal(failures.length, 1);

  // A server that has gone: nothing listens where the proxy sends.
  const gone = http.createServer();
  const port = await listenOn(gone, context);
  await new Promise<void>((resolve) => gone.close(() => resolve()));
  const dead = `http://127.0.0.1:${String(port)}`;
  await proxy.sync([failing.origin, dead]);
  const answer = await ask(proxy.toPage(dead), '/page', FRAME);
  assert.equal(answer.status, 502);
  assert.deepEqual(failures.at(-1), `${dead}/page`);
});

test('a live-reload socket is passed through to the site, both ways', async (context) => {
  const upgraded: IncomingHttpHeaders[] = [];
  const server = http.createServer();
  server.on('upgrade', (request: http.IncomingMessage, socket: Duplex) => {
    upgraded.push(request.headers);
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    // What the site's end says after the upgrade is its own protocol: here, every chunk back in capitals.
    socket.on('data', (chunk: Buffer) => socket.write(chunk.toString('utf8').toUpperCase()));
    context.onTestFinished(() => {
      socket.destroy();
    });
  });
  const upstream = `http://127.0.0.1:${String(await listenOn(server, context))}`;
  const { origin } = await proxyFor(context, upstream);
  const url = new URL(origin);
  const socket = net.connect(Number(url.port), url.hostname);
  context.onTestFinished(() => {
    socket.destroy();
  });
  let received = '';
  let wake: () => void = () => undefined;
  socket.on('data', (chunk: Buffer) => {
    received += chunk.toString('utf8');
    wake();
  });
  const until = async (text: string): Promise<void> => {
    // Ends when the text has arrived; the test's own timeout is the bound if it never does.
    for (let found = received.includes(text); !found; found = received.includes(text)) {
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
    }
  };
  await new Promise<void>((resolve) => socket.on('connect', () => resolve()));
  socket.write(
    `GET /_hmr HTTP/1.1\r\nHost: ${url.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nOrigin: ${origin}\r\nCookie: ${SESSION_COOKIE}=secret\r\nSec-WebSocket-Protocol: vite-hmr\r\n\r\n`,
  );
  await until('101 Switching Protocols');
  socket.write('ping from the page');
  await until('PING FROM THE PAGE');
  const headers = upgraded[0];
  assert.ok(headers !== undefined);
  assert.equal(headers.host, new URL(upstream).host);
  assert.equal(headers.origin, upstream);
  assert.equal(headers.upgrade, 'websocket');
  assert.equal(headers['sec-websocket-protocol'], 'vite-hmr');
  assert.equal(headers.cookie, undefined);
});

test('a site that is no longer run loses its proxy, and only loopback servers ever get one', async (context) => {
  const first = await site(context, {});
  const { proxy, origin } = await proxyFor(context, first.origin);
  assert.equal(
    proxy.sync(['https://example.com', 'http://192.168.1.20:4321', 'not an address', first.origin]),
    undefined,
    'none of the others is a local server',
  );
  assert.equal(proxy.toPage('https://example.com/x'), 'https://example.com/x');
  assert.equal(proxy.sync([]), undefined);
  assert.equal(proxy.toPage(first.origin), first.origin, 'the address is no longer swapped');
  assert.equal(proxy.toServer(origin), origin);
  await assert.rejects(ask(origin, '/', {}), 'nothing listens there any more');
});

test('a site whose server starts again keeps to the first ports, which a person may have opened to another computer', async (context) => {
  // Three free ports in a row, found by asking for one and trying the two after it.
  const probe = http.createServer();
  const first = await listenOn(probe, context);
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  const sites: SiteAddresses[] = [];
  const proxy = createPreviewProxy({
    frameScript: FRAME_SCRIPT,
    sessionCookieName: SESSION_COOKIE,
    firstPort: first,
    onFrameFailure: () => undefined,
    onSites: (told) => sites.push(told),
    readPicture: async () => undefined,
  });
  context.onTestFinished(() => proxy.close());
  const portOf = (upstream: string): number => Number(new URL(proxy.toPage(upstream)).port);
  await proxy.sync(['http://127.0.0.1:4321']);
  assert.equal(portOf('http://127.0.0.1:4321'), first);
  // The site's server started again on another port: a new origin, and the same proxy port.
  await proxy.sync(['http://127.0.0.1:4322']);
  assert.equal(portOf('http://127.0.0.1:4322'), first, 'the port the first proxy gave back');
  await proxy.sync(['http://127.0.0.1:4323']);
  assert.equal(portOf('http://127.0.0.1:4323'), first, 'and again, however often it starts');
  // A second site beside it takes the next one, and the lower one is the first to be given out again.
  await proxy.sync(['http://127.0.0.1:4323', 'http://127.0.0.1:4400']);
  assert.equal(portOf('http://127.0.0.1:4400'), first + 1);
  await proxy.sync(['http://127.0.0.1:4400']);
  await proxy.sync(['http://127.0.0.1:4400', 'http://127.0.0.1:4500']);
  assert.equal(portOf('http://127.0.0.1:4500'), first);
});
