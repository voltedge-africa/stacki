// Goal: the editor's server gives its interface, its socket and its files to the page that holds a session a
// launch link gave and to nobody else, and each route serves exactly what the scheme it replaces served: a project's
// own files, an app's files by a signed address, an uploaded file by its path, an installed speech model's files, a
// later launch's folder. Signing out ends every session at once.
// Method: the server from the build on a free port, over a stand-in interface folder and project folder, with
// requests written header for header as a browser, another site's page and another program would send them.
import { parseLinkAnswer } from '../../../desktop/bridge/launchProtocol.ts';
import { createRestKeeper } from '#dist/electron/app/restKeeper.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http, { type IncomingHttpHeaders } from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'vite-plus/test';
import { parseHandOff, startEditorServer, withBootBlock, type EditorServer, type HandOff } from '#dist/electron/http/editorServer.js';
import type { SpeechRecogniser } from '#dist/electron/app/dictationRecogniser.js';
import { createPageChannels } from '#dist/electron/http/pageChannels.js';
import { DICTATION_ROUTES, parseRecogniserReply, WINDOW_BYTES_MAX } from '#dist/shared/properties/voice/serverRecogniser.js';
import { decodeWire } from '#dist/shared/ipc/wireCodec.js';
import { VERIFIED_FILE } from '#dist/electron/app/dictationDownload.js';
import { modelDirectory } from '#dist/electron/app/dictationStore.js';
import { WHISPER_MODELS } from '#dist/shared/properties/voice/whisperModels.js';
import { BOOT_ELEMENT_ID, PAGE_ROUTES, parseBootBlock, parseUploadReply } from '#dist/shared/ipc/wireProtocol.js';
import { openWirePage } from '../../helpers/wirePage.ts';

const INDEX =
  '<!doctype html><html><head><meta charset="UTF-8" /><script type="module" src="./assets/index-abc.js"></script></head><body><div id="root"></div></body></html>';

interface World {
  readonly server: EditorServer;
  readonly project: string;
  readonly uploads: string;
  readonly handOffs: HandOff[];
  /** The session cookie, as a signed-in page sends it. */
  readonly cookie: string;
  /** How many launch links have been used. */
  readonly linksUsed: () => number;
  readonly settings: unknown[];
  /** Where the server looks for downloaded speech models. */
  readonly modelRoot: string;
}

async function world(
  context: TestContext,
  extra: Pick<Parameters<typeof startEditorServer>[0], 'recogniser' | 'publicName' | 'https' | 'clientKey'> = {},
): Promise<World> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-editor-server-'));
  context.onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));
  const rendererRoot = path.join(root, 'renderer');
  const project = path.join(root, 'project');
  const uploads = path.join(root, 'uploads');
  fs.mkdirSync(path.join(rendererRoot, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(project, 'public'), { recursive: true });
  fs.mkdirSync(uploads);
  fs.writeFileSync(path.join(rendererRoot, 'index.html'), INDEX);
  fs.writeFileSync(path.join(rendererRoot, 'assets', 'index-abc.js'), 'console.log("interface");');
  fs.writeFileSync(path.join(root, 'secret.txt'), 'outside the interface and the project');
  fs.writeFileSync(path.join(project, 'public', 'photo.png'), Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]));
  const handOffs: HandOff[] = [];
  const settings: unknown[] = [];
  let used = 0;
  const channels = createPageChannels({
    toPage: (text) => text,
    toServer: (text) => text,
    beforeSend: () => undefined,
    onBootSave: () => undefined,
    onFirstFrame: () => undefined,
    onPagesChanged: () => undefined,
  });
  channels.handle('settings:get', (_caller, input) => {
    settings.push(input);
    return { sound: false };
  });
  const server = await startEditorServer({
    rest: createRestKeeper(),
    rendererRoot,
    appFrameScript: '/* the app frame script */',
    preferredPort: 0,
    channels,
    bootSeed: () => ({ pendingProject: project, snapshots: [], note: '</script><script>alert(1)</script>' }),
    preferences: () => ({ 'webstudio.panel.width.left': '300' }),
    platform: 'linux',
    openProject: () => project,
    inOpenProject: (file) => file.startsWith(project + path.sep),
    modelRoot: () => path.join(root, 'models'),
    uploadsRoot: uploads,
    onHandOff: (request) => handOffs.push(request),
    onLinkUsed: () => (used += 1),
    ...extra,
  });
  context.onTestFinished(() => server.close());
  const signedIn = await ask(server, `/?token=${server.access.linkToken()}`, {});
  assert.equal(signedIn.status, 303);
  const cookie = (signedIn.headers['set-cookie'] ?? []).map((one) => one.split(';')[0]).join('; ');
  return { server, project, uploads, handOffs, cookie, linksUsed: () => used, settings, modelRoot: path.join(root, 'models') };
}

/** The interim statuses a hand-off is answered with before its final one. */
function informed(server: EditorServer, headers: Readonly<Record<string, string>>): Promise<readonly number[]> {
  return new Promise((resolve, reject) => {
    const statuses: number[] = [];
    const request = http.request(
      { host: '127.0.0.1', port: server.port, path: '/shell/open', method: 'POST', headers: { host: `127.0.0.1:${String(server.port)}`, ...headers } },
      (response) => {
        response.resume();
        response.on('end', () => resolve(statuses));
      },
    );
    request.on('information', (interim) => statuses.push(interim.statusCode));
    request.on('error', reject);
    request.end('{"kind":"focus"}');
  });
}

interface Answer {
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  readonly body: Buffer;
}

/** One request, header for header. `host` defaults to the server's own. */
function ask(
  server: EditorServer,
  target: string,
  headers: Readonly<Record<string, string>>,
  send: { readonly method?: string; readonly body?: string | Buffer } = {},
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const request = http.request(
      { host: '127.0.0.1', port: server.port, path: target, method: send.method ?? 'GET', headers: { host: `127.0.0.1:${String(server.port)}`, ...headers } },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks) }));
      },
    );
    request.on('error', reject);
    request.end(send.body);
  });
}

test('the launch link gives the session once, and the page is sent on without the token', async (context) => {
  const fresh = await world(context);
  assert.equal(fresh.linksUsed(), 1);
  assert.match(fresh.cookie, /^webstudio-session-\d+=[0-9a-f]{64}; webstudio-client-\d+=tab$/);
  // The link that was used: no cookie a second time, in this browser or any other.
  const again = await ask(fresh.server, `/?token=${'0'.repeat(64)}`, {});
  assert.equal(again.status, 303);
  assert.equal(again.headers['set-cookie'], undefined);
  assert.equal(fresh.linksUsed(), 1);
  // The next link is another one, and works for another browser.
  const next = await ask(fresh.server, `/?token=${fresh.server.access.linkToken()}`, {});
  assert.match(String(next.headers['set-cookie']), /HttpOnly; SameSite=Strict/);
  assert.equal(next.headers.location, '/');
});

test('without the session nothing is served, and the page says what is missing', async (context) => {
  const { server } = await world(context);
  for (const target of ['/', '/index.html', '/assets/index-abc.js', '/model/whisper/x', '/app/heat-map/']) {
    const answer = await ask(server, target, {});
    assert.equal(answer.status, 403, target);
  }
  assert.match((await ask(server, '/', {})).body.toString('utf8'), /needs the link Webstudio printed/);
  assert.equal(
    (await ask(server, '/', { cookie: `webstudio-session-${String(server.port)}=${'f'.repeat(64)}` })).status,
    403,
    "a cookie that is not this launch's",
  );
});

test('the interface is served to the session, with what the page must know before its first render in it', async (context) => {
  const { server, cookie, project } = await world(context);
  const page = await ask(server, '/', { cookie, 'sec-fetch-site': 'none' });
  assert.equal(page.status, 200);
  assert.equal(page.headers['cache-control'], 'no-store');
  const html = page.body.toString('utf8');
  const block = new RegExp(`<script type="application/json" id="${BOOT_ELEMENT_ID}">(.*?)</script>`, 's').exec(html)?.[1];
  assert.ok(block !== undefined, 'the boot block is in the page');
  // Text in the seed cannot end the block: no `<` survives in it, and the block comes before the first real script.
  assert.equal(block.includes('<'), false);
  assert.ok(html.indexOf(BOOT_ELEMENT_ID) < html.indexOf('type="module"'));
  // Read as the page reads it (src/ipc/transport/browserBridge.ts).
  assert.deepStrictEqual(parseBootBlock(decodeWire(block)), {
    seed: { pendingProject: project, snapshots: [], note: '</script><script>alert(1)</script>' },
    platform: 'linux',
    client: 'tab',
    preferences: { 'webstudio.panel.width.left': '300' },
  });
  const script = await ask(server, '/assets/index-abc.js', { cookie, 'sec-fetch-site': 'same-origin' });
  assert.equal(script.body.toString('utf8'), 'console.log("interface");');
  assert.match(String(script.headers['content-type']), /^text\/javascript/);
  assert.match(String(script.headers['cache-control']), /immutable/);
  assert.equal((await ask(server, '/assets/missing.js', { cookie })).status, 404);
  // Only the interface's own folder: a path that climbs out of it is not followed.
  assert.notEqual((await ask(server, '/..%2Fsecret.txt', { cookie })).status, 200);
  assert.notEqual((await ask(server, '/%2e%2e/secret.txt', { cookie })).status, 200);
});

test("another site's page, another name for this computer, and the previewed site are refused even with the cookie", async (context) => {
  const { server, cookie } = await world(context);
  const own = `http://127.0.0.1:${String(server.port)}`;
  assert.equal((await ask(server, '/', { cookie, origin: own, 'sec-fetch-site': 'same-origin' })).status, 200);
  const refused: readonly Readonly<Record<string, string>>[] = [
    { cookie, origin: 'https://evil.example' },
    { cookie, 'sec-fetch-site': 'cross-site' },
    { cookie, host: `evil.example:${String(server.port)}` },
    { cookie, host: '127.0.0.1' },
    // The previewed site: another port of this host. The browser sends it our cookie, so the cookie proves nothing.
    { cookie, origin: `http://127.0.0.1:${String(server.port + 1)}`, 'sec-fetch-site': 'same-site' },
    { cookie, 'sec-fetch-site': 'same-site' },
  ];
  for (const headers of refused) {
    assert.equal((await ask(server, '/', headers)).status, 403, JSON.stringify({ ...headers, cookie: 'ours' }));
  }
  // A change must say where it comes from: a POST without an Origin is refused before its route is looked at.
  assert.equal((await ask(server, '/upload?name=a.txt', { cookie }, { method: 'POST', body: 'x' })).status, 403);
});

test('a file of the open project is served, whole or by range, and no other file is', async (context) => {
  const { server, cookie, project } = await world(context);
  const photo = `/asset${path.join(project, 'public', 'photo.png')}`;
  const whole = await ask(server, photo, { cookie });
  assert.equal(whole.status, 200);
  assert.deepEqual([...whole.body], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(whole.headers['content-type'], 'image/png');
  assert.equal(whole.headers['access-control-allow-origin'], '*');
  const part = await ask(server, photo, { cookie, range: 'bytes=2-4' });
  assert.equal(part.status, 206);
  assert.deepEqual([...part.body], [3, 4, 5]);
  assert.equal(part.headers['content-range'], 'bytes 2-4/10');
  assert.deepEqual([...(await ask(server, photo, { cookie, range: 'bytes=-3' })).body], [8, 9, 10]);
  assert.equal((await ask(server, photo, { cookie, range: 'bytes=10-' })).status, 416);
  // A picture in the canvas's frame: another port of this host, which this one route is opened to.
  assert.equal((await ask(server, photo, { cookie, 'sec-fetch-site': 'same-site' })).status, 200);
  assert.equal((await ask(server, photo, { cookie, 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await ask(server, photo, {})).status, 403, 'no session');
  assert.equal((await ask(server, `/asset${path.join(project, '..', 'secret.txt')}`, { cookie })).status, 403, 'outside the project');
  assert.equal((await ask(server, `/asset${path.join(project, 'public', 'missing.png')}`, { cookie })).status, 404);
});

test("an app's frame is sent on to an address signed for that app, which needs no cookie and opens no other app", async (context) => {
  const { server, cookie } = await world(context);
  const entry = await ask(server, '/app/heat-map/index.html?panel=1', { cookie, 'sec-fetch-dest': 'iframe' });
  assert.equal(entry.status, 302);
  const signed = String(entry.headers.location);
  assert.equal(signed, `/signed-app/${server.access.signApp('heat-map')}/heat-map/index.html?panel=1`);
  // No such app in this project: the signed route answers as the scheme did, with nothing, and still without a cookie.
  assert.equal((await ask(server, signed, { origin: 'null', 'sec-fetch-site': 'cross-site' })).status, 404);
  assert.equal((await ask(server, signed.replace('/heat-map/', '/other-app/'), {})).status, 403, "one app's signature is not another's");
  assert.equal((await ask(server, '/signed-app/wrong/heat-map/index.html', {})).status, 403);
  assert.equal((await ask(server, '/app/heat-map/index.html', {})).status, 403, 'the entry needs the session');
});

test('the files of one dropped folder are kept together, each in its place, and answer the folder', async (context) => {
  const { server, uploads, cookie } = await world(context);
  const tree = 'ab'.repeat(8);
  const headers = { cookie, origin: `http://127.0.0.1:${String(server.port)}` };
  const send = (name: string, rest = ''): ReturnType<typeof ask> =>
    ask(server, `/upload?tree=${tree}&name=${encodeURIComponent(name)}${rest}`, headers, { method: 'POST', body: Buffer.from(name) });
  const first = await send('site/src/pages/index.astro');
  await send('site/public/a b.txt');
  await send('site/empty', '&kind=folder');
  assert.equal(uploadedPath(first.body), path.join(uploads, tree, 'site'));
  assert.equal(fs.readFileSync(path.join(uploads, tree, 'site', 'src', 'pages', 'index.astro'), 'utf8'), 'site/src/pages/index.astro');
  assert.equal(fs.readFileSync(path.join(uploads, tree, 'site', 'public', 'a b.txt'), 'utf8'), 'site/public/a b.txt');
  assert.ok(fs.statSync(path.join(uploads, tree, 'site', 'empty')).isDirectory());
  for (const name of ['../out.txt', 'site/../../out.txt', '/etc/out.txt', 'site//a']) {
    assert.equal((await send(name)).status, 400, name);
  }
  assert.equal((await ask(server, '/upload?tree=../../x&name=a', headers, { method: 'POST', body: Buffer.from('a') })).status, 400);
});

test('a file the page sends is kept whole and answered with its path', async (context) => {
  const { server, cookie, uploads } = await world(context);
  const own = `http://127.0.0.1:${String(server.port)}`;
  const bytes = Buffer.alloc(3 * 1024 * 1024, 7);
  const sent = await ask(server, `/upload?name=${encodeURIComponent('../../hero image.png')}`, { cookie, origin: own }, { method: 'POST', body: bytes });
  assert.equal(sent.status, 200);
  const file = uploadedPath(sent.body);
  // The name is the file's own name and nothing of the folders it claimed.
  assert.equal(path.basename(file), 'hero image.png');
  assert.ok(file.startsWith(uploads + path.sep));
  assert.ok(fs.readFileSync(file).equals(bytes));
  const second = await ask(server, '/upload?name=hero%20image.png', { cookie, origin: own }, { method: 'POST', body: 'other' });
  assert.notEqual(uploadedPath(second.body), file, 'two files of one name do not meet');
  assert.equal((await ask(server, '/upload?name=..', { cookie, origin: own }, { method: 'POST', body: 'x' })).status, 400);
  assert.equal((await ask(server, '/upload?name=a.txt', { origin: own }, { method: 'POST', body: 'x' })).status, 403, 'no session');
});

test('webstudio connect is given a sign-in link for one more browser, and only with the hand-off token', async (context) => {
  const { server } = await world(context);
  assert.equal((await ask(server, '/shell/link', {}, { method: 'POST' })).status, 401);
  assert.equal((await ask(server, '/shell/link', { authorization: 'Bearer wrong' }, { method: 'POST' })).status, 401);
  assert.equal((await ask(server, '/shell/link', { authorization: `Bearer ${server.access.handOffToken}` })).status, 401, 'a GET is refused');
  const answer = await ask(server, '/shell/link', { authorization: `Bearer ${server.access.handOffToken}` }, { method: 'POST' });
  assert.equal(answer.status, 200);
  const link = parseLinkAnswer(answer.body.toString('utf8'));
  assert.ok(link !== undefined, 'the answer is a link to this computer');
  const url = new URL(link);
  assert.equal(url.origin, server.origin);
  // The link signs a browser in, as the one printed at the start does, and works once.
  const first = await ask(server, `${url.pathname}${url.search}`, {});
  assert.ok((first.headers['set-cookie'] ?? []).length > 0, 'the first browser to open it is given the session');
  const second = await ask(server, `${url.pathname}${url.search}`, {});
  assert.equal((second.headers['set-cookie'] ?? []).length, 0, 'the next one is not');
});

test("another computer's desktop app is given a link by the server's public name, for the key it was given", async (context) => {
  const { server } = await world(context, { publicName: 'workstation.example.ts.net', https: true, clientKey: 'the key' });
  const named = { host: `workstation.example.ts.net:${String(server.port)}` };
  assert.equal(server.origin, `https://workstation.example.ts.net:${String(server.port)}`);
  assert.equal((await ask(server, '/shell/link', { ...named, authorization: 'Bearer another key' }, { method: 'POST' })).status, 401);
  assert.equal(
    (await ask(server, '/shell/link', { host: `evil.example:${String(server.port)}`, authorization: 'Bearer the key' }, { method: 'POST' })).status,
    403,
  );
  const answer = await ask(server, '/shell/link', { ...named, authorization: 'Bearer the key' }, { method: 'POST' });
  assert.equal(answer.status, 200);
  const link = parseLinkAnswer(answer.body.toString('utf8'));
  assert.ok(link !== undefined);
  assert.equal(new URL(link).origin, server.origin, 'the link names the server as other computers do');
  const { pathname, search } = new URL(link);
  const signedIn = await ask(server, `${pathname}${search}`, named);
  assert.ok((signedIn.headers['set-cookie'] ?? []).length > 0, 'and signs the window in');
});

test('a later launch hands over a folder or a link with the hand-off token, and nothing without it', async (context) => {
  const { server, handOffs, cookie } = await world(context);
  const bearer = { authorization: `Bearer ${server.access.handOffToken}` };
  const post = (headers: Readonly<Record<string, string>>, body: string): Promise<Answer> => ask(server, '/shell/open', headers, { method: 'POST', body });
  assert.equal((await post(bearer, '{"kind":"folder","folder":"/home/me/site"}')).status, 204);
  assert.equal((await post(bearer, '{"kind":"link","link":"webstudio://open?x=1"}')).status, 204);
  assert.equal((await post(bearer, '{"kind":"focus"}')).status, 204);
  assert.equal((await post(bearer, '{"kind":"folder"}')).status, 400);
  assert.equal((await post(bearer, 'not json')).status, 400);
  assert.equal((await post({}, '{"kind":"focus"}')).status, 401);
  assert.equal((await post({ cookie }, '{"kind":"focus"}')).status, 401, 'a page is not a launcher');
  assert.equal((await post({ authorization: `Bearer ${server.access.linkToken()}` }, '{"kind":"focus"}')).status, 401);
  assert.deepStrictEqual(handOffs, [{ kind: 'folder', folder: '/home/me/site' }, { kind: 'link', link: 'webstudio://open?x=1' }, { kind: 'focus' }]);
  // The launcher is told the request arrived before anything is done with it; a stranger is told nothing of the kind.
  assert.deepEqual(await informed(server, bearer), [102]);
  assert.deepEqual(await informed(server, {}), []);
  assert.equal(parseHandOff('{"kind":"link","link":""}'), undefined);
  assert.equal(parseHandOff('null'), undefined);
});

/** The path the server answered an upload with. */
function uploadedPath(body: Buffer): string {
  const answer: unknown = JSON.parse(body.toString('utf8'));
  return parseUploadReply(answer);
}

/** The first line of the answer to a WebSocket handshake written by hand. */
function handshake(server: EditorServer, target: string, headers: Readonly<Record<string, string>>): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(server.port, '127.0.0.1');
    let answer = '';
    socket.on('connect', () => {
      const lines = Object.entries({
        host: `127.0.0.1:${String(server.port)}`,
        upgrade: 'websocket',
        connection: 'Upgrade',
        'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
        'sec-websocket-version': '13',
        ...headers,
      });
      socket.write(`GET ${target} HTTP/1.1\r\n${lines.map(([name, value]) => `${name}: ${value}`).join('\r\n')}\r\n\r\n`);
    });
    socket.on('data', (chunk: Buffer) => {
      answer += chunk.toString('latin1');
      if (answer.includes('\r\n')) {
        socket.destroy();
        resolve(answer.split('\r\n')[0] ?? '');
      }
    });
    socket.on('error', reject);
  });
}

test('the socket opens for the page that holds the session, and for no other', async (context) => {
  const { server, cookie } = await world(context);
  const own = `http://127.0.0.1:${String(server.port)}`;
  assert.match(await handshake(server, PAGE_ROUTES.socket, { cookie, origin: own }), / 101 /);
  const refusals: readonly (readonly [string, string, Readonly<Record<string, string>>])[] = [
    ['no session', PAGE_ROUTES.socket, { origin: own }],
    ["another site's page", PAGE_ROUTES.socket, { cookie, origin: 'https://evil.example' }],
    ['the previewed site', PAGE_ROUTES.socket, { cookie, origin: `http://127.0.0.1:${String(server.port + 1)}` }],
    ['a sandboxed frame', PAGE_ROUTES.socket, { cookie, origin: 'null' }],
    ['another name for this computer', PAGE_ROUTES.socket, { cookie, origin: own, host: `evil.example:${String(server.port)}` }],
    ['another path', '/other', { cookie, origin: own }],
  ];
  for (const [what, target, headers] of refusals) {
    assert.match(await handshake(server, target, headers), / 403 /, what);
  }
});

test('a call over the socket reaches the services and is answered', async (context) => {
  const { server, cookie, settings } = await world(context);
  const tab = await openWirePage({ port: server.port, path: PAGE_ROUTES.socket, cookie });
  context.onTestFinished(() => tab.close());
  assert.deepStrictEqual(await tab.invoke('settings:get'), { kind: 'result', id: 1, ok: true, value: { sound: false } });
  assert.deepStrictEqual(settings, [undefined]);
});

test('signing out takes the cookie back, ends the open sockets and every session, and the next link signs in again', async (context) => {
  const { server, cookie } = await world(context);
  const own = `http://127.0.0.1:${String(server.port)}`;
  const tab = await openWirePage({ port: server.port, path: PAGE_ROUTES.socket, cookie });
  context.onTestFinished(() => tab.close());

  // Only the signed-in page, from its own origin, by a request that changes something.
  assert.equal((await ask(server, PAGE_ROUTES.signOut, { origin: own }, { method: 'POST' })).status, 403, 'no session');
  assert.equal((await ask(server, PAGE_ROUTES.signOut, { cookie, origin: 'https://evil.example' }, { method: 'POST' })).status, 403, "another site's page");
  assert.equal((await ask(server, PAGE_ROUTES.signOut, { cookie }, { method: 'POST' })).status, 403, 'a request that does not say where it comes from');
  assert.equal((await ask(server, '/', { cookie })).status, 200, 'none of them signed anybody out');

  const out = await ask(server, PAGE_ROUTES.signOut, { cookie, origin: own }, { method: 'POST' });
  assert.equal(out.status, 204);
  assert.deepEqual(out.headers['set-cookie'], [
    `webstudio-session-${String(server.port)}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`,
    `webstudio-client-${String(server.port)}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`,
  ]);
  await tab.closed;
  assert.equal((await ask(server, '/', { cookie })).status, 403, 'the old cookie is worth nothing');
  assert.match(await handshake(server, PAGE_ROUTES.socket, { cookie, origin: own }), / 403 /);

  const again = await ask(server, `/?token=${server.access.linkToken()}`, {});
  const next = (again.headers['set-cookie'] ?? []).map((one) => one.split(';')[0]).join('; ');
  assert.notEqual(next, cookie);
  assert.equal((await ask(server, '/', { cookie: next })).status, 200);
});

test('a page sends one window of speech and is answered its words; a server with no recogniser says so', async (context) => {
  const asked: { readonly model: string; readonly language: string; readonly audio: Float32Array }[] = [];
  const loads: string[] = [];
  let ended = 0;
  const recogniser: SpeechRecogniser = {
    load: async (model) => {
      loads.push(model);
      return model === 'small' ? { kind: 'loadFailed', failure: 'modelMissing', detail: 'not on this disk' } : { kind: 'loaded', loadMs: 12 };
    },
    transcribe: async (request) => {
      asked.push(request);
      return { kind: 'transcribed', text: 'Hello there.', language: 'en', decodeMs: 40 };
    },
    detect: async (request) => ({ kind: 'detected', values: [request.audio[0] ?? 0], state: Array.from(request.state) }),
    running: () => true,
    end: () => {
      ended += 1;
    },
  };
  const { server, cookie } = await world(context, { recogniser });
  const own = `http://127.0.0.1:${String(server.port)}`;
  const page = { cookie, origin: own };
  const replyOf = (answer: Answer): unknown => parseRecogniserReply(JSON.parse(answer.body.toString('utf8')));

  // Whether this server recognises speech at all: the one question a page asks before it chooses.
  assert.equal((await ask(server, DICTATION_ROUTES.offer, { cookie })).status, 204);

  const loaded = await ask(server, `${DICTATION_ROUTES.load}?model=base`, page, { method: 'POST' });
  assert.equal(loaded.status, 200);
  assert.equal(loaded.headers['cache-control'], 'no-store');
  assert.deepEqual(replyOf(loaded), { kind: 'loaded', loadMs: 12 });
  // A failure is an answer too, with the reason the page has a sentence for.
  assert.deepEqual(replyOf(await ask(server, `${DICTATION_ROUTES.load}?model=small`, page, { method: 'POST' })), {
    kind: 'loadFailed',
    failure: 'modelMissing',
    detail: 'not on this disk',
  });
  assert.deepEqual(loads, ['base', 'small']);

  // The samples as a typed array holds them, sent from the middle of a larger buffer, arrive as the same floats.
  const larger = new Float32Array([9, 0.5, -0.25, 0.125, 1, -1, 9]);
  const spoken = larger.subarray(1, 6);
  const body = Buffer.from(spoken.buffer, spoken.byteOffset, spoken.byteLength);
  const heard = await ask(server, `${DICTATION_ROUTES.transcribe}?model=base&language=auto`, page, { method: 'POST', body });
  assert.deepEqual(replyOf(heard), { kind: 'transcribed', text: 'Hello there.', language: 'en', decodeMs: 40 });
  assert.equal(asked.length, 1);
  assert.deepEqual([asked[0]?.model, asked[0]?.language], ['base', 'auto']);
  assert.deepEqual([...(asked[0]?.audio ?? [])], [0.5, -0.25, 0.125, 1, -1]);

  // What is not one window of samples in a language of a known model never reaches the recogniser.
  const refusals: readonly (readonly [string, string, Buffer, number])[] = [
    ['no model', `${DICTATION_ROUTES.transcribe}?language=en`, body, 400],
    ['a model that is not one', `${DICTATION_ROUTES.transcribe}?model=huge&language=en`, body, 400],
    ['a language that is not one', `${DICTATION_ROUTES.transcribe}?model=base&language=klingon`, body, 400],
    ['no language', `${DICTATION_ROUTES.transcribe}?model=base`, body, 400],
    ['no samples', `${DICTATION_ROUTES.transcribe}?model=base&language=en`, Buffer.alloc(0), 400],
    ['half a sample', `${DICTATION_ROUTES.transcribe}?model=base&language=en`, Buffer.alloc(6), 400],
    ['more than the model reads at a time', `${DICTATION_ROUTES.transcribe}?model=base&language=en`, Buffer.alloc(WINDOW_BYTES_MAX + 4), 413],
  ];
  for (const [what, target, sent, status] of refusals) {
    assert.equal((await ask(server, target, page, { method: 'POST', body: sent })).status, status, what);
  }
  // Exactly one window is taken: thirty seconds, the longest the model reads.
  assert.equal(
    (await ask(server, `${DICTATION_ROUTES.transcribe}?model=base&language=en`, page, { method: 'POST', body: Buffer.alloc(WINDOW_BYTES_MAX) })).status,
    200,
  );
  assert.equal(
    (await ask(server, `${DICTATION_ROUTES.load}?model=base`, { cookie })).status,
    405,
    'a load is asked for by a request that says where it comes from',
  );
  assert.equal(asked.length, 2);

  // Nobody but this server's own signed-in page.
  assert.equal((await ask(server, DICTATION_ROUTES.offer, {})).status, 403, 'no session');
  assert.equal((await ask(server, `${DICTATION_ROUTES.load}?model=base`, { origin: own }, { method: 'POST' })).status, 403, 'no session');
  assert.equal(
    (await ask(server, `${DICTATION_ROUTES.transcribe}?model=base&language=en`, { cookie, origin: 'https://evil.example' }, { method: 'POST', body })).status,
    403,
    "another site's page",
  );
  assert.equal(
    (
      await ask(
        server,
        `${DICTATION_ROUTES.transcribe}?model=base&language=en`,
        { cookie, origin: `http://127.0.0.1:${String(server.port + 1)}` },
        { method: 'POST', body },
      )
    ).status,
    403,
    'the previewed site',
  );
  assert.equal(asked.length, 2);

  // The voice detector: its state, then whole windows.
  const sentToDetector = new Float32Array(256 + 512).fill(0.5);
  const detected = await ask(server, `${DICTATION_ROUTES.detect}?model=base`, page, { method: 'POST', body: Buffer.from(sentToDetector.buffer) });
  assert.deepEqual(replyOf(detected), { kind: 'detected', values: [0.5], state: Array.from({ length: 256 }, () => 0.5) });
  for (const samples of [256, 256 + 100, 256 + 512 * 32]) {
    const refused = await ask(server, `${DICTATION_ROUTES.detect}?model=base`, page, { method: 'POST', body: Buffer.alloc(samples * 4) });
    assert.ok(refused.status === 400 || refused.status === 413, `${String(samples)} samples: ${String(refused.status)}`);
  }

  // The server stops: so does the recogniser's process.
  await server.close();
  assert.equal(ended, 1);

  // A server that recognises nothing answers 501 on every route, and the page keeps to its own engine.
  const without = await world(context);
  for (const [target, method] of [
    [DICTATION_ROUTES.offer, 'GET'],
    [`${DICTATION_ROUTES.load}?model=base`, 'POST'],
    [`${DICTATION_ROUTES.transcribe}?model=base&language=en`, 'POST'],
  ] as const) {
    const sent = method === 'POST' ? { cookie: without.cookie, origin: `http://127.0.0.1:${String(without.server.port)}` } : { cookie: without.cookie };
    assert.equal((await ask(without.server, target, sent, { method, ...(method === 'POST' ? { body } : {}) })).status, 501, target);
  }
});

test('the model route serves an installed model’s manifest files to the session, as the model scheme did, and nothing else', async (context) => {
  const { server, cookie, modelRoot } = await world(context);
  const model = WHISPER_MODELS.small;
  const smallest = [...model.files].sort((left, right) => left.sizeBytes - right.sizeBytes)[0];
  assert.ok(smallest !== undefined);
  const base = `/model/whisper/${model.id}/${model.revision}/`;
  assert.equal((await ask(server, `${base}${smallest.path}`, { cookie })).status, 404, 'not installed yet');
  // Installed: every file at its manifest size (sparse, so nothing is written) and the marker naming the pinned hashes.
  const directory = modelDirectory(modelRoot, model);
  for (const file of model.files) {
    const target = path.join(directory, ...file.path.split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.closeSync(fs.openSync(target, 'w'));
    fs.truncateSync(target, file.sizeBytes);
  }
  fs.writeFileSync(
    path.join(directory, VERIFIED_FILE),
    JSON.stringify({ id: model.id, revision: model.revision, files: model.files.map(({ path: file, sha256 }) => ({ path: file, sha256 })) }),
  );
  const served = await ask(server, `${base}${smallest.path}`, { cookie });
  assert.equal(served.status, 200);
  assert.equal(served.body.length, smallest.sizeBytes);
  assert.equal(served.headers['cache-control'], 'no-store');
  for (const target of [
    `${base}secret.txt`,
    `/model/whisper/${model.id}/${'b'.repeat(40)}/${smallest.path}`,
    `/model/whisper/large/x/${smallest.path}`,
    `/model/other/tiny/${smallest.path}`,
    `${base}${encodeURIComponent('../../../secret.txt')}`,
  ]) {
    assert.equal((await ask(server, target, { cookie })).status, 404, target);
  }
  assert.equal((await ask(server, `${base}${smallest.path}`, {})).status, 403, 'not without the session');
});

test('the boot block refuses a page with no script to come before', () => {
  assert.throws(() => withBootBlock('<html><body>nothing</body></html>', { seed: {}, platform: 'linux', client: 'tab', preferences: {} }), /no script/);
});
