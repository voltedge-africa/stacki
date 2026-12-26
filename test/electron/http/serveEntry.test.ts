// Goal: the headless server starts with no window, no display and no Electron, opens the project it was given,
// answers a page's calls for it, and sends every connected page the same events; it refuses a caller without the
// launch's session; and it stops in order when asked. Started again on the same port and data folder, it still
// knows the page that was signed in, tells it that it is another launch, and answers its calls; a caller that was
// never signed in, and one that signed out, it does not know.
// Method: the built entry as a child process of plain Node on a small project folder, with a data folder of its own
// and its secret key in a file (so neither the person's settings nor their keyring is touched). The suite is the
// page: it signs in with the launch link, opens two sockets and edits a file on disk. Nothing waits on a clock.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'vite-plus/test';
import { decodeWire } from '#dist/shared/ipc/wireCodec.js';
import { startServeProcess, type ServeProcess } from '../../helpers/serveProcess.ts';
import { openWirePage } from '../../helpers/wirePage.ts';

/** A folder that reads as an Astro project. No dependencies are installed: no preview is asked for here. */
function makeProject(root: string): string {
  const project = path.join(root, 'site');
  fs.mkdirSync(path.join(project, 'src', 'pages'), { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'site', dependencies: { astro: '^5' } }));
  fs.writeFileSync(path.join(project, 'astro.config.mjs'), 'export default {};\n');
  fs.writeFileSync(path.join(project, 'src', 'pages', 'index.astro'), '---\n---\n<h1>Home</h1>\n');
  return project;
}

async function startServer(context: TestContext): Promise<ServeProcess & { readonly project: string }> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-serve-'));
  const project = makeProject(root);
  return { ...(await startServeProcess(context, { root, project })), project };
}

/** Signs in with the launch link and answers the session cookie, `name=value`. */
async function signIn(url: URL): Promise<string> {
  const answer = await fetch(url, { redirect: 'manual' });
  assert.equal(answer.status, 303);
  const cookie = (answer.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  assert.match(cookie, /^webstudio-session-\d+=/);
  return cookie;
}

test('started on a project from a terminal, it prints a loopback address and answers calls for that project', async (context) => {
  const { url, project, handOffToken } = await startServer(context);
  assert.equal(url.hostname, '127.0.0.1');
  assert.match(url.searchParams.get('token') ?? '', /^[0-9a-f]{64}$/);
  assert.match(handOffToken, /^[0-9a-f]{64}$/);
  assert.notEqual(handOffToken, url.searchParams.get('token'));

  // Without the link: nothing.
  assert.equal((await fetch(url.origin, { redirect: 'manual' })).status, 403);
  const cookie = await signIn(url);
  // The link worked once.
  assert.ok((await fetch(url, { redirect: 'manual' })).headers.get('set-cookie') === null);

  const page = await (await fetch(url.origin, { headers: { cookie } })).text();
  const block = /<script type="application\/json" id="webstudio-boot">(.*?)<\/script>/s.exec(page)?.[1];
  assert.ok(block !== undefined, 'the interface carries the boot block');
  const boot: unknown = decodeWire(block);
  assert.ok(typeof boot === 'object' && boot !== null);
  assert.equal(Reflect.get(boot, 'platform'), process.platform);
  const seed: unknown = Reflect.get(boot, 'seed');
  assert.ok(typeof seed === 'object' && seed !== null);
  assert.equal(Reflect.get(seed, 'pendingProject'), project, 'the page opens the project the server was started on');

  const tab = await openWirePage({ port: Number(url.port), path: '/socket', cookie });
  context.onTestFinished(() => tab.close());
  const pending = await tab.invoke('project:pending');
  assert.deepStrictEqual(pending, { kind: 'result', id: 1, ok: true, value: project });
  const settings = await tab.invoke('settings:get');
  assert.ok(settings.ok);
  assert.equal(typeof settings.value, 'object');
  // The handler's own parser reads the payload: a path that is not text is refused there, as under Electron.
  const refused = await tab.invoke('page:read', 42);
  assert.equal(refused.ok, false);
  // A file outside the open project is not read.
  const outside = await tab.invoke('page:read', path.join(project, '..', 'elsewhere.astro'));
  assert.equal(outside.ok, false);
});

test('two pages see the same project: a file changed on disk is told to both', async (context) => {
  const { url, project } = await startServer(context);
  const cookie = await signIn(url);
  const first = await openWirePage({ port: Number(url.port), path: '/socket', cookie });
  const second = await openWirePage({ port: Number(url.port), path: '/socket', cookie });
  context.onTestFinished(() => {
    first.close();
    second.close();
  });
  const watching = await first.invoke('watch:start', project);
  assert.ok(watching.ok);
  const file = path.join(project, 'src', 'pages', 'about.astro');
  const told = (message: { readonly kind: string; readonly channel?: string }): boolean => message.kind === 'event' && message.channel === 'fs:changed';
  const heard = Promise.all([first.waitFor(told), second.waitFor(told)]);
  fs.writeFileSync(file, '---\n---\n<h1>About</h1>\n');
  const [atFirst, atSecond] = await heard;
  assert.deepStrictEqual(atFirst, atSecond, 'the same event, to each page');
});

test('asked to stop, it ends in order', async (context) => {
  const { child, exited } = await startServer(context);
  child.kill('SIGTERM');
  assert.equal(await exited, 0);
});

/** A port nothing listens on now: the system's choice, given back at once so the server can take it, twice. */
async function freePort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const address = probe.address();
  assert.ok(address !== null && typeof address === 'object');
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return address.port;
}

test('started again on the same port and data folder, it still knows the signed-in page and answers its calls, without a new link', async (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-serve-'));
  context.onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = makeProject(root);
  const port = await freePort();
  const first = await startServeProcess(context, { root, project, port, folder: 'kept' });
  assert.equal(Number(first.url.port), port);
  const cookie = await signIn(first.url);
  const origin = first.url.origin;
  const tab = await openWirePage({ port, path: '/socket?page=kept-open', cookie });
  const waiting = tab.invoke('settings:get');
  assert.ok((await waiting).ok);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(path.join(root, 'data', 'session-secret.json')).mode & 0o777, 0o600);
  }

  // The server ends under the page: its socket closes.
  first.child.kill('SIGTERM');
  assert.equal(await first.exited, 0);
  await tab.closed;
  await assert.rejects(fetch(origin, { headers: { cookie } }), 'nothing answers on the port meanwhile');

  // Another launch: the same port and data folder, and no project named, as a launch from the desktop's icon has none.
  const second = await startServeProcess(context, { root, port, folder: 'kept' });
  assert.notEqual(second.url.searchParams.get('token'), first.url.searchParams.get('token'), 'the launch link is this launch’s own');
  assert.notEqual(second.handOffToken, first.handOffToken);
  // What the page asks before it dials again (src/ipc/transport/browserBridge.ts): the server knows its session.
  assert.equal((await fetch(origin, { method: 'HEAD', headers: { cookie } })).status, 200);
  assert.equal((await fetch(origin, { redirect: 'manual' })).status, 403, 'a browser that was never signed in still has nothing');
  assert.ok((await fetch(first.url, { redirect: 'manual' })).headers.get('set-cookie') === null, 'and the earlier launch’s link gives nothing');

  const back = await openWirePage({ port, path: '/socket?page=kept-open&again=', cookie });
  context.onTestFinished(() => back.close());
  // Told that this is another launch, not to start over.
  assert.deepStrictEqual(await back.waitFor(() => true), { kind: 'restarted' });
  assert.equal((await back.invoke('settings:get')).ok, true, 'a call is answered again');
  // The new launch holds no project until the page opens it there again, which is what `restarted` asks of it.
  const file = `${origin}/asset${path.join(project, 'src', 'pages', 'index.astro').split(path.sep).join('/')}`;
  assert.equal((await fetch(file, { headers: { cookie } })).status, 403);
  assert.equal((await back.invoke('studio:status', project)).ok, false);
  assert.equal((await back.invoke('watch:start', project)).ok, true);
  assert.equal((await fetch(file, { headers: { cookie } })).status, 200, 'and the project’s files are served again');
  assert.equal((await back.invoke('studio:status', project)).ok, true);

  // Signed out, the page is not known any more, now or after the next restart.
  const out = await fetch(`${origin}/session/end`, { method: 'POST', headers: { cookie, origin } });
  assert.equal(out.status, 204);
  await back.closed;
  assert.equal((await fetch(origin, { method: 'HEAD', headers: { cookie } })).status, 403);
  second.child.kill('SIGTERM');
  assert.equal(await second.exited, 0);
  const third = await startServeProcess(context, { root, port, folder: 'kept' });
  assert.equal((await fetch(origin, { method: 'HEAD', headers: { cookie } })).status, 403, 'the secret that was replaced is not on the disk');
  const cookieAgain = await signIn(third.url);
  assert.notEqual(cookieAgain, cookie);
  assert.equal((await fetch(origin, { method: 'HEAD', headers: { cookie: cookieAgain } })).status, 200);
});
