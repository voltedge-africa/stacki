// Goal: a page is pictured and measured in a browser found on this computer, everything that can go wrong is a value,
// and however the work ends no browser process and no profile folder is left.
// Method: finding is tested on made-up folders. The rest starts a real browser on pages this suite serves; it is
// skipped where there is none (set WEBSTUDIO_BROWSER to a Chromium-family program to choose one), and fails instead under
// WEBSTUDIO_REQUIRE_BROWSER=1. What is left behind is
// looked for among the system's processes, by the profile folder's name, which every process of the browser is given.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { test, type TestContext } from 'vite-plus/test';
import { findBrowser, type BrowserHost } from '#dist/electron/host/node/browserFinder.js';
import { createHeadlessCapture, type CaptureTimes } from '#dist/electron/host/node/headlessCapture.js';
import { requireBrowser } from '../../../helpers/browserPage.ts';
import { longTemporaryFolder } from '../../../helpers/longTemporaryFolder.ts';
import { repoPath } from '../../../helpers/sources.ts';
import { waitFor } from '../../../helpers/waitFor.mts';

const posix = process.platform !== 'win32';
const here: BrowserHost = { platform: process.platform, environment: process.env, homeDirectory: os.homedir(), temporaryDirectory: os.tmpdir() };
const installed = findBrowser(here);
/** A test that needs the browser: skipped with the reason where there is none, failed instead under WEBSTUDIO_REQUIRE_BROWSER=1. */
function browserTest(name: string, body: (context: TestContext) => Promise<void>): void {
  test(name, async (context) => {
    requireBrowser(context);
    await body(context);
  });
}
const TIMES: CaptureTimes = { loadMs: 10_000, pictureSettleMs: 50, measureSettleMs: 300, totalMs: 25_000 };

function temporary(context: TestContext): string {
  const folder = longTemporaryFolder('webstudio-capture-');
  context.onTestFinished(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
}

/** Serves each page by its path; one whose text is undefined never answers. `requested` is told of each path asked for. */
async function serve(
  context: TestContext,
  pages: Readonly<Record<string, string | undefined>>,
  requested: (path: string) => void = () => undefined,
): Promise<string> {
  const server = http.createServer((request, response) => {
    requested(request.url ?? '');
    const page = pages[request.url ?? ''];
    if (page !== undefined) {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html>${page}`);
    } else if (!((request.url ?? '') in pages)) {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  context.onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  const bound = server.address();
  assert.equal(typeof bound, 'object');
  return `http://127.0.0.1:${typeof bound === 'object' ? bound?.port : ''}`;
}

/** What is left of the browsers a process started: their processes, and their profiles. */
function leftBy(processId: number): readonly string[] {
  const mark = `webstudio-browser-${processId}-`;
  const listed = posix ? execFileSync('ps', ['-axww', '-o', 'pid=,args='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }) : '';
  const processes = listed.split('\n').filter((line) => line.includes(mark));
  const profiles = installed.ok ? fs.readdirSync(installed.value.profileParent).filter((name) => name.startsWith(mark)) : [];
  return [...processes, ...profiles];
}

// ───────────────────────────── Finding ─────────────────────────────

test.runIf(posix)('the browser named by WEBSTUDIO_BROWSER is used and no other, else the first one found', (context) => {
  const home = temporary(context);
  const program = (...parts: readonly string[]): string => {
    const file = path.join(home, ...parts);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '', { mode: 0o755 });
    return file;
  };
  const find = (environment: Readonly<Record<string, string>>) =>
    findBrowser({ platform: 'linux', environment, homeDirectory: home, temporaryDirectory: '/somewhere' });
  const brave = program('bin/brave');
  const chromium = program('bin/chromium');
  const bin = path.join(home, 'bin');
  assert.deepEqual(find({ PATH: bin, WEBSTUDIO_BROWSER: brave }), { ok: true, value: { program: brave, profileParent: '/somewhere' } });
  assert.deepEqual(find({ PATH: '/nowhere', WEBSTUDIO_BROWSER: '/missing' }), { ok: false, error: { looked: ['/missing'] } });
  const found = find({ PATH: `relative:${bin}`, WEBSTUDIO_BROWSER: '' });
  // One of this computer's own may come first by name; of the two made here, Chromium does.
  assert.equal(found.ok && found.value.program !== brave, true);
  assert.equal(found.ok && (found.value.program === chromium || !found.value.program.startsWith(home)), true);
  const flatpak = program('.local/share/flatpak/exports/bin/com.google.Chrome');
  assert.deepEqual(find({ WEBSTUDIO_BROWSER: flatpak }), {
    ok: true,
    value: { program: flatpak, profileParent: path.join(home, '.var/app/com.google.Chrome/cache') },
  });
});

test('on macOS and Windows the usual places are looked in, and are told when there is nothing', () => {
  const mac = findBrowser({ platform: 'darwin', environment: {}, homeDirectory: '/Users/nobody', temporaryDirectory: '/tmp' });
  if (!mac.ok) {
    assert.equal(mac.error.looked.includes('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'), true);
    assert.equal(mac.error.looked.includes('/Users/nobody/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'), true);
  }
  const environment = { ProgramFiles: 'X:\\Programs', 'ProgramFiles(x86)': 'X:\\Programs (x86)' };
  const windows = findBrowser({ platform: 'win32', environment, homeDirectory: 'X:\\', temporaryDirectory: 'X:\\' });
  assert.equal(!windows.ok && windows.error.looked.includes('X:\\Programs (x86)\\Microsoft\\Edge\\Application\\msedge.exe'), true);
});

test('without a browser the answer is that there is none', async () => {
  const capture = createHeadlessCapture({ host: { ...here, environment: { WEBSTUDIO_BROWSER: '/missing' } } });
  const nothing = { ok: false, error: { kind: 'no-browser', looked: ['/missing'] } };
  assert.deepEqual(await capture.picture({ url: 'http://127.0.0.1:1/', imageWidth: 720 }), nothing);
  assert.deepEqual(await capture.measure({ url: 'http://127.0.0.1:1/', report: '1' }), nothing);
});

// ───────────────────────────── A real browser ─────────────────────────────

browserTest('a picture shows the top of the page at the width asked for, without a scrollbar', async (context) => {
  const url = await serve(context, {
    '/': `<style>body{margin:0;overflow-y:scroll;scroll-behavior:smooth}section{height:900px;background:rgb(0,128,0)}main{height:4000px;background:red}</style>
          <section></section><main></main>
          <script>alert('stop'); addEventListener('load', () => scrollTo(0, 3000));</script>`,
  });
  const picture = await createHeadlessCapture({ times: TIMES }).picture({ url: `${url}/`, imageWidth: 720 });
  assert.equal(picture.ok, true, JSON.stringify(picture));
  const image = sharp(picture.ok ? picture.value : Buffer.alloc(0));
  const { format, width, height } = await image.metadata();
  assert.deepEqual([format, width, height], ['png', 720, 450]);
  const { channels } = await image.stats();
  // Green to every edge: nothing of the red below it, and no bar beside it.
  assert.deepEqual(
    channels.slice(0, 3).map((channel) => [channel.min, channel.max]),
    [
      [0, 0],
      [128, 128],
      [0, 0],
    ],
  );
  assert.deepEqual(leftBy(process.pid), []);
});

browserTest('a measurement holds what the page painted, shifted and blocked, and the caller’s own report', async (context) => {
  const url = await serve(context, {
    '/': `<body style="margin:0"><div id="late"></div><h1 style="font-size:80px">The largest text on the page</h1>
          <script>
            window.early = window.watched;
            requestAnimationFrame(() => requestAnimationFrame(() => {
              document.getElementById('late').style.height = '300px';
              const until = performance.now() + 120; while (performance.now() < until) {}
            }));
          </script>`,
  });
  const report = 'Promise.resolve({ early: window.early, width: innerWidth, visible: document.visibilityState })';
  const measured = await createHeadlessCapture({ times: TIMES }).measure({ url: `${url}/`, atStart: 'window.watched = 7', report });
  assert.equal(measured.ok, true, JSON.stringify(measured));
  if (measured.ok) {
    const { paint } = measured.value;
    assert.deepEqual(measured.value.report, { early: 7, width: 1_366, visible: 'visible' });
    assert.equal(paint.lcpMs !== undefined && paint.lcpMs > 0, true, JSON.stringify(paint));
    assert.equal(paint.cls > 0.05 && paint.cls < 1, true, JSON.stringify(paint));
    assert.equal(paint.blockingMs >= 50, true, JSON.stringify(paint));
  }
  assert.deepEqual(leftBy(process.pid), []);
});

browserTest('a page that sends the browser on is measured where it ends', async (context) => {
  const url = await serve(context, {
    '/': `<script>location.replace('/en')</script>`,
    '/en': '<h1>English</h1>',
  });
  const measured = await createHeadlessCapture({ times: TIMES }).measure({ url: `${url}/`, report: 'location.pathname' });
  assert.equal(measured.ok ? measured.value.report : measured.error.kind, '/en');
});

browserTest('a page that cannot be opened, never loads, throws or crashes is a value, and leaves nothing', async (context) => {
  const url = await serve(context, { '/': '<h1>Here</h1>', '/never': undefined });
  const capture = createHeadlessCapture({ times: { ...TIMES, loadMs: 1_000 } });
  const failure = async (address: string, report: string): Promise<readonly [string, string]> => {
    const measured = await capture.measure({ url: address, report });
    assert.equal(measured.ok, false);
    return measured.ok || measured.error.kind === 'no-browser' ? ['', ''] : [measured.error.kind, measured.error.detail];
  };
  // Asked for together, and done one after the other.
  const [refused, never, thrown, crashed] = await Promise.all([
    failure('http://127.0.0.1:1/', '1'),
    failure(`${url}/never`, '1'),
    failure(`${url}/`, `Promise.reject(new Error('no report'))`),
    failure('chrome://crash/', '1'),
  ]);
  assert.equal(refused[0], 'page');
  assert.match(refused[1], /ERR_/);
  assert.deepEqual(never, ['page', 'The page did not finish loading.']);
  assert.match(thrown[1], /no report/);
  assert.equal(crashed[0], 'page');
  assert.deepEqual(leftBy(process.pid), []);
});

browserTest('work that is out of time ends with its browser', async (context) => {
  const url = await serve(context, { '/': '<h1>Here</h1>' });
  const capture = createHeadlessCapture({ times: { ...TIMES, totalMs: 1_500 } });
  const measured = await capture.measure({ url: `${url}/`, report: 'new Promise(() => undefined)' });
  assert.equal(measured.ok ? '' : measured.error.kind, 'timeout');
  assert.deepEqual(leftBy(process.pid), []);
});

test.runIf(posix)('a program that is no browser, or never answers, is a value and is ended', async (context) => {
  // Told from any other `sleep` on the computer, another run of this suite's included.
  const seconds = String(100_000_000 + process.pid);
  const folder = temporary(context);
  const script = (name: string, body: string): string => {
    const file = path.join(folder, name);
    fs.writeFileSync(file, `#!${process.execPath}\n${body}`, { mode: 0o755 });
    return file;
  };
  const kind = async (program: string): Promise<string> => {
    const host = { ...here, environment: { WEBSTUDIO_BROWSER: program }, temporaryDirectory: folder };
    const picture = await createHeadlessCapture({ host, times: { ...TIMES, totalMs: 2_000 } }).picture({ url: 'http://127.0.0.1:1/', imageWidth: 72 });
    return picture.ok ? '' : `${picture.error.kind}: ${picture.error.kind === 'no-browser' ? '' : picture.error.detail}`;
  };
  assert.match(await kind(script('fails', `console.error('No usable sandbox!'); process.exitCode = 1;`)), /^launch: .*No usable sandbox!/s);
  const deaf = script(
    'deaf',
    `require('node:child_process').spawn('sleep', ['${seconds}'], { stdio: 'ignore' }); process.on('SIGTERM', () => undefined); setInterval(() => undefined, 1000);`,
  );
  assert.match(await kind(deaf), /^timeout: /);
  const running = execFileSync('ps', ['-axww', '-o', 'args='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  assert.equal(running.includes(`sleep ${seconds}`) || running.includes(deaf), false);
  assert.deepEqual(fs.readdirSync(folder).sort(), ['deaf', 'fails']);
});

for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
  (posix ? browserTest : test.skip)(`a server ended by ${signal} takes its browser with it`, async (context: TestContext) => {
    const asked = new Set<string>();
    const url = await serve(context, { '/': '<h1>Here</h1>' }, (page) => asked.add(page));
    const script = path.join(temporary(context), 'server.cjs');
    fs.writeFileSync(
      script,
      `const { createHeadlessCapture } = require(${JSON.stringify(repoPath('dist/electron/host/node/headlessCapture.js'))});
       void createHeadlessCapture().measure({ url: ${JSON.stringify(`${url}/`)}, report: 'fetch("/reached"), new Promise(() => undefined)' });`,
    );
    const server = spawn(process.execPath, [script], { stdio: 'inherit' });
    const processId = server.pid;
    assert.equal(typeof processId, 'number');
    if (processId === undefined) {
      return;
    }
    await waitFor({ what: 'the page to run its report', read: () => asked.has('/reached'), until: (reached) => reached });
    assert.equal(leftBy(processId).length >= 2, true); // A process and the profile.
    const ended = new Promise((resolve) => {
      server.once('exit', (_code, by) => resolve(by));
    });
    server.kill(signal);
    // It ends as the signal would have ended it without a browser.
    assert.equal(await ended, signal);
    const left = await waitFor({
      what: 'every process of the browser to end',
      read: () => leftBy(processId),
      until: (found) => found.every((line) => line.startsWith('webstudio-browser-')),
    });
    // Nothing can be done after SIGKILL: that profile is removed by the next browser started, once it is old enough.
    assert.equal(left.length, signal === 'SIGTERM' ? 0 : 1, left.join('\n'));
    if (installed.ok) {
      const profile = path.join(installed.value.profileParent, left[0] ?? 'none');
      if (signal === 'SIGKILL') {
        fs.utimesSync(profile, 1, 1);
        await createHeadlessCapture({ times: { ...TIMES, totalMs: 1_000 } }).picture({ url: 'http://127.0.0.1:1/', imageWidth: 72 });
        assert.equal(fs.existsSync(profile), false);
      }
    }
  });
}

// A program that stops itself in order on SIGTERM keeps that stop while it has a browser running: the signal is not
// raised again over its own handler, even one registered with `once`, which is gone by the time this module hears it.
test.runIf(posix)('a signal while a browser runs does not take the place of the program’s own stop', async (context) => {
  requireBrowser(context);
  const program = `
    const { findBrowser } = require(${JSON.stringify(repoPath('dist/electron/host/node/browserFinder.js'))});
    const { withHeadlessPage } = require(${JSON.stringify(repoPath('dist/electron/host/node/headlessBrowser.js'))});
    const os = require('node:os');
    const found = findBrowser({ platform: process.platform, environment: process.env, homeDirectory: os.homedir(), temporaryDirectory: os.tmpdir() });
    // An orderly stop takes a few turns of the event loop: a signal raised again would end the program before them.
    process.once('SIGTERM', () => setImmediate(() => setImmediate(() => process.exit(0))));
    withHeadlessPage({ browser: found.value, viewport: { width: 100, height: 100 }, timeoutMs: 60000 }, () => {
      process.stdout.write('held');
      return new Promise(() => {});
    });
  `;
  const child = spawn(process.execPath, ['-e', program], { stdio: ['ignore', 'pipe', 'inherit'] });
  context.onTestFinished(() => void child.kill('SIGKILL'));
  const ended = new Promise<{ readonly code: number | undefined; readonly signal: NodeJS.Signals | undefined }>((resolve) =>
    child.once('exit', (code, signal) => resolve({ code: code ?? undefined, signal: signal ?? undefined })),
  );
  await new Promise<void>((resolve) => child.stdout.once('data', () => resolve()));
  child.kill('SIGTERM');
  assert.deepEqual(await ended, { code: 0, signal: undefined });
});
