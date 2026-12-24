// Goal: the headless server starts with no window, no display and no Electron, opens the project it was given,
// answers a page's calls for it, and sends every connected page the same events; it refuses a caller without the
// launch's session; and it stops in order when asked.
// Method: the built entry as a child process of plain Node on a small project folder, with a data folder of its own
// and its secret key in a file (so neither the person's settings nor their keyring is touched). The suite is the
// page: it signs in with the launch link, opens two sockets and edits a file on disk. Nothing waits on a clock.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'vite-plus/test';
import { decodeWire } from '#dist/shared/ipc/wireCodec.js';
import { openWirePage } from '../../helpers/wirePage.ts';

interface Running {
  readonly child: ChildProcess;
  readonly project: string;
  /** The launch link the server printed. */
  readonly url: URL;
  readonly handOffToken: string;
  /** Resolves with the exit code once the server has ended. */
  readonly exited: Promise<number | undefined>;
}

/** A folder that reads as an Astro project. No dependencies are installed: no preview is asked for here. */
function makeProject(root: string): string {
  const project = path.join(root, 'site');
  fs.mkdirSync(path.join(project, 'src', 'pages'), { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'site', dependencies: { astro: '^5' } }));
  fs.writeFileSync(path.join(project, 'astro.config.mjs'), 'export default {};\n');
  fs.writeFileSync(path.join(project, 'src', 'pages', 'index.astro'), '---\n---\n<h1>Home</h1>\n');
  return project;
}

async function startServer(context: TestContext): Promise<Running> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stacki-serve-'));
  const project = makeProject(root);
  const environment = { ...process.env };
  delete environment['ELECTRON_RUN_AS_NODE'];
  const child = spawn(
    process.execPath,
    [path.resolve('dist/electron/serve.js'), project, `--user-data=${path.join(root, 'data')}`, '--secret-key=file', '--port=0'],
    {
      env: environment,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let printed = '';
  let errors = '';
  let wake: () => void = () => undefined;
  child.stdout?.on('data', (chunk: Buffer) => {
    printed += chunk.toString('utf8');
    wake();
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    errors += chunk.toString('utf8');
  });
  const exited = new Promise<number | undefined>((resolve) => {
    child.once('exit', (code) => {
      resolve(code ?? undefined);
      wake();
    });
  });
  context.onTestFinished(async () => {
    child.kill('SIGKILL');
    await exited;
    fs.rmSync(root, { recursive: true, force: true });
  });
  // One pass per chunk of output; the ready line or the child's end is the bound.
  for (let ready = printed.includes('"stacki-ready"'); !ready; ready = printed.includes('"stacki-ready"')) {
    assert.ok(child.exitCode === null, `the server ended before it was ready:\n${errors}`);
    await new Promise<void>((resolve) => {
      wake = resolve;
    });
  }
  const line = printed.split('\n').find((candidate) => candidate.includes('"stacki-ready"')) ?? '';
  const ready: unknown = JSON.parse(line);
  assert.ok(typeof ready === 'object' && ready !== null);
  const url: unknown = Reflect.get(ready, 'url');
  const handOffToken: unknown = Reflect.get(ready, 'handOffToken');
  assert.ok(typeof url === 'string' && typeof handOffToken === 'string');
  return { child, project, url: new URL(url), handOffToken, exited };
}

/** Signs in with the launch link and answers the session cookie, `name=value`. */
async function signIn(url: URL): Promise<string> {
  const answer = await fetch(url, { redirect: 'manual' });
  assert.equal(answer.status, 303);
  const cookie = (answer.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  assert.match(cookie, /^stacki-session-\d+=/);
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
  const block = /<script type="application\/json" id="stacki-boot">(.*?)<\/script>/s.exec(page)?.[1];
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
