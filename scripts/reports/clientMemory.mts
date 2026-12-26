// What the built interface costs a browser: opens dist/renderer in headless Chromium and reports, for the start screen
// and for a window that opens a project, the JavaScript heap, the web process's memory, and the scripts fetched.
//
//   vp build && node scripts/reports/clientMemory.mts [--renderer <folder>] [--runs <count>] [--shot <folder>]
//
// Method. A small loopback server hands out the build. `window.avb` is a stand-in: a subscription returns its
// unsubscribe, and a call the screen needs answered is answered (ANSWERS); every other call stays pending, as a slow
// server's would. So "project open" is the real shell drawn from a boot snapshot, with its reads still on the way: the
// code it evaluates is exact, the project's own data is not in it. Each run is a fresh browser and profile. After the
// page has been quiet for SETTLE_MS the heap is collected and read over the DevTools protocol; the web process's
// proportional memory comes from /proc (Linux only). Chromium is not the system webview: read these numbers as
// before and after, never as the webview's own.
//
// Chromium comes from WEBSTUDIO_CHROMIUM, or from Playwright's download (studio's `npx playwright install chromium`). The
// protocol is spoken directly over Node's own WebSocket, so the root package needs no browser library for this.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { assert } from '../policy/assert.mts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
/** Longer than every delay after which the interface loads something by itself (startupMarks.ts, panelPrefetch.ts). */
const SETTLE_MS = 6_000;
const START_WAIT_MS_MAX = 15_000;
const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
};

type Screen = 'start' | 'project';

// The page's side of the stand-in. Text, because it runs in the page before its first script.
function standIn(screen: Screen): string {
  const projectPath = '/tmp/webstudio-measured-site';
  const page = (name: string) => ({ name, path: `${projectPath}/src/pages/${name}.astro`, route: name === 'index' ? '/' : `/${name}` });
  const snapshot = {
    version: 1,
    projectPath,
    scan: { pages: [page('index'), page('about')], pageFolders: [], layouts: [], components: [] },
    openPage: undefined,
    leftTab: 'navigator',
  };
  const seed = screen === 'project' ? { version: 1, pendingProject: projectPath, snapshots: [snapshot] } : { version: 1, snapshots: [] };
  return `(() => {
    const ANSWERS = { getRecents: [], recentProjects: [], pendingProject: ${JSON.stringify(screen === 'project' ? projectPath : undefined) ?? 'undefined'} };
    const called = (window.__called = new Set());
    window.avb = new Proxy({ platform: 'linux' }, {
      get(target, name) {
        if (typeof name !== 'string' || name === 'then') return undefined;
        if (name in target) return target[name];
        if (/^on[A-Z]/.test(name)) return () => () => undefined;
        return () => {
          called.add(name);
          return name in ANSWERS ? Promise.resolve(ANSWERS[name]) : new Promise(() => undefined);
        };
      },
    });
    window.webstudioBoot = { seed: ${JSON.stringify(seed)}, save: () => undefined, firstFrame: () => { window.__firstFrameMs = performance.now(); } };
  })();`;
}

function serve(folder: string): Promise<{ readonly url: string; readonly close: () => void }> {
  const server = http.createServer((request, response) => {
    const asked = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
    const file = path.join(folder, asked === '/' ? 'index.html' : asked);
    if (!file.startsWith(folder + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'content-type': CONTENT_TYPES[path.extname(file)] ?? 'application/octet-stream' });
    fs.createReadStream(file).pipe(response);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      assert(typeof address === 'object', 'clientMemory: the server listens on a port, not a pipe');
      assert(address !== null, 'clientMemory: a listening server has an address');
      resolve({ url: `http://127.0.0.1:${address.port}/`, close: () => server.close() });
    });
  });
}

/** Chromium's binary: named by the environment, or the newest one Playwright downloaded. */
function chromiumBinary(): string {
  const named = process.env['WEBSTUDIO_CHROMIUM'];
  if (named !== undefined) {
    return named;
  }
  const cache = path.join(os.homedir(), '.cache/ms-playwright');
  const folders = fs.existsSync(cache) ? fs.readdirSync(cache).filter((name) => /^chromium-\d+$/.test(name)) : [];
  const newest = folders.sort((left, right) => Number(left.split('-')[1]) - Number(right.split('-')[1])).at(-1);
  const binary = ['chrome-linux64/chrome', 'chrome-linux/chrome'].map((inner) => path.join(cache, newest ?? '', inner)).find((file) => fs.existsSync(file));
  assert(binary !== undefined, 'clientMemory: a Chromium is needed: set WEBSTUDIO_CHROMIUM, or run `npx playwright install chromium` in studio/');
  return binary;
}

function field(value: unknown, name: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, name) : undefined;
}

/** One page's DevTools connection: `send` resolves with the method's result, and rejects with the protocol's error. */
async function connect(webSocketUrl: string): Promise<{ readonly send: (method: string, params?: object) => Promise<unknown>; readonly close: () => void }> {
  const socket = new WebSocket(webSocketUrl);
  const waiting = new Map<number, { readonly resolve: (result: unknown) => void; readonly reject: (error: Error) => void }>();
  let serial = 0;
  socket.addEventListener('message', (event) => {
    const message: unknown = JSON.parse(String(event.data));
    const id = field(message, 'id');
    const waiter = typeof id === 'number' ? waiting.get(id) : undefined;
    if (typeof id === 'number' && waiter !== undefined) {
      waiting.delete(id);
      const error = field(message, 'error');
      if (error === undefined) {
        waiter.resolve(field(message, 'result'));
      } else {
        waiter.reject(new Error(JSON.stringify(error)));
      }
    }
  });
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener('open', () => resolve());
    socket.addEventListener('error', () => reject(new Error('clientMemory: the DevTools socket did not open')));
  });
  return {
    send: (method, params = {}) =>
      new Promise((resolve, reject) => {
        serial += 1;
        waiting.set(serial, { resolve, reject });
        socket.send(JSON.stringify({ id: serial, method, params }));
      }),
    close: () => socket.close(),
  };
}

function pause(delayMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

/** The first answer `read` gives that is not undefined; ends at START_WAIT_MS_MAX. */
async function until<Value>(what: string, read: () => Promise<Value | undefined> | Value | undefined): Promise<Value> {
  const deadline = Date.now() + START_WAIT_MS_MAX;
  while (Date.now() < deadline) {
    const value = await read();
    if (value !== undefined) {
      return value;
    }
    await pause(50);
  }
  throw new Error(`clientMemory: ${what} did not happen within ${START_WAIT_MS_MAX} ms`);
}

/** Proportional memory of the browser's largest web process, in bytes; undefined where there is no /proc. */
function webProcessBytes(browserPid: number): number | undefined {
  if (process.platform !== 'linux') {
    return undefined;
  }
  const sizes = fs
    .readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name))
    .flatMap((pid) => {
      try {
        // Chromium rewrites a child's title into one string, so the flag is looked for in the text, not as an argument.
        const command = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
        const group = Number(fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]?.split(' ')[2]);
        if (group !== browserPid || !command.includes('--type=renderer')) {
          return [];
        }
        const size = /^Pss:\s+(\d+) kB/m.exec(fs.readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8'));
        return size === null ? [] : [Number(size[1]) * 1024];
      } catch {
        // The process ended between the listing and the read; it is not the page's.
        return [];
      }
    });
  return sizes.length === 0 ? undefined : Math.max(...sizes);
}

interface Measured {
  readonly heapBytes: number;
  readonly webProcessBytes: number | undefined;
  readonly firstFrameMs: number;
  readonly scripts: readonly { readonly name: string; readonly bytes: number }[];
  readonly calls: readonly string[];
}

async function stop(browser: ChildProcess): Promise<void> {
  const ended = new Promise((resolve) => browser.once('exit', resolve));
  browser.kill('SIGKILL');
  await ended;
}

async function measure(screen: Screen, url: string, shot: string | undefined): Promise<Measured> {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-client-memory-'));
  const browser = spawn(
    chromiumBinary(),
    // Unsandboxed so /proc lets this process read the web process's memory; the page is this repository's own build.
    ['--headless=new', '--no-sandbox', '--no-first-run', '--window-size=1440,900', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'],
    // A process group of its own, which is how webProcessBytes knows this browser's processes.
    { stdio: 'ignore', detached: true },
  );
  try {
    const portFile = path.join(profile, 'DevToolsActivePort');
    // The file exists a moment before its first line does, and an empty port would be asked for as port 80.
    const port = await until('the browser', () => (fs.existsSync(portFile) ? /^\d+/.exec(fs.readFileSync(portFile, 'utf8'))?.[0] : undefined));
    const target = await until('a page', async () => {
      const listed: unknown = await fetch(`http://127.0.0.1:${port}/json/list`).then((answer) => answer.json());
      const found: unknown = Array.isArray(listed) ? listed.find((entry: unknown) => field(entry, 'type') === 'page') : undefined;
      const address = field(found, 'webSocketDebuggerUrl');
      return typeof address === 'string' ? address : undefined;
    });
    const page = await connect(target);
    const evaluate = async (expression: string): Promise<unknown> =>
      field(field(await page.send('Runtime.evaluate', { expression, returnByValue: true }), 'result'), 'value');
    await page.send('Page.enable');
    await page.send('Performance.enable');
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: standIn(screen) });
    await page.send('Page.navigate', { url });
    const firstFrameMs = await until(`the ${screen} screen's first frame`, async () => {
      const at = await evaluate('window.__firstFrameMs');
      return typeof at === 'number' ? at : undefined;
    });
    await pause(SETTLE_MS);
    await page.send('HeapProfiler.collectGarbage');
    await page.send('HeapProfiler.collectGarbage');
    const metrics = field(await page.send('Performance.getMetrics'), 'metrics');
    const heap: unknown = Array.isArray(metrics) ? metrics.find((metric: unknown) => field(metric, 'name') === 'JSHeapUsedSize') : undefined;
    const heapBytes = field(heap, 'value');
    assert(typeof heapBytes === 'number', 'clientMemory: the browser reports its heap');
    const memory = webProcessBytes(browser.pid ?? 0);
    const fetched = await evaluate(
      `JSON.stringify(performance.getEntriesByType('resource').filter((entry) => /\\.m?js$/.test(entry.name)).map((entry) => ({ name: entry.name.split('/').pop(), bytes: entry.decodedBodySize })))`,
    );
    const calls = await evaluate(`[...window.__called].sort().join(' ')`);
    if (shot !== undefined) {
      const image = field(await page.send('Page.captureScreenshot', { format: 'png' }), 'data');
      fs.writeFileSync(path.join(shot, `${screen}.png`), Buffer.from(String(image), 'base64'));
    }
    page.close();
    const listed: unknown = JSON.parse(String(fetched));
    assert(Array.isArray(listed), 'clientMemory: the page lists its scripts');
    return {
      heapBytes,
      webProcessBytes: memory,
      firstFrameMs,
      scripts: listed.map((entry: unknown) => ({ name: String(field(entry, 'name')), bytes: Number(field(entry, 'bytes')) })),
      calls: String(calls).split(' '),
    };
  } finally {
    await stop(browser);
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

function median(values: readonly number[]): number {
  const middle = [...values].sort((left, right) => left - right)[Math.floor(values.length / 2)];
  assert(middle !== undefined, 'clientMemory: there is a value to take the median of');
  return middle;
}

function megabytes(bytes: number): string {
  return `${(bytes / 1_048_576).toFixed(1)} MB`;
}

function describe(screen: Screen, runs: readonly Measured[]): void {
  const last = runs.at(-1);
  assert(last !== undefined, 'clientMemory: at least one run was made');
  const processes = runs.flatMap((one) => (one.webProcessBytes === undefined ? [] : [one.webProcessBytes]));
  const scriptBytes = last.scripts.reduce((sum, script) => sum + script.bytes, 0);
  process.stdout.write(
    [
      `${screen} (median of ${runs.length})`,
      `  JavaScript heap    ${megabytes(median(runs.map((one) => one.heapBytes)))}`,
      `  web process (PSS)  ${processes.length === 0 ? 'not readable here' : megabytes(median(processes))}`,
      `  first frame        ${Math.round(median(runs.map((one) => one.firstFrameMs)))} ms`,
      `  scripts            ${Math.round(scriptBytes / 1000).toLocaleString('en')} KB in ${last.scripts.length}: ${last.scripts.map((script) => script.name).join(' ')}`,
      `  bridge calls       ${last.calls.join(' ')}`,
      '',
    ].join('\n'),
  );
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { renderer: { type: 'string', default: path.join(ROOT, 'dist/renderer') }, runs: { type: 'string', default: '3' }, shot: { type: 'string' } },
  });
  const runs = Number.parseInt(values.runs, 10);
  assert(Number.isSafeInteger(runs), 'clientMemory: --runs is a whole number');
  assert(runs > 0, 'clientMemory: --runs is at least one');
  assert(fs.existsSync(path.join(values.renderer, 'index.html')), `clientMemory: ${values.renderer} holds a built renderer (run \`vp build\`)`);
  const server = await serve(path.resolve(values.renderer));
  try {
    const measured: Record<Screen, Measured[]> = { start: [], project: [] };
    for (let run = 0; run < runs; run += 1) {
      // The two screens side by side, always the same two: most of a run is waiting for the page to go quiet, and
      // proportional memory splits shared libraries between the processes mapping them, so the company is kept constant.
      const [start, project] = await Promise.all([measure('start', server.url, values.shot), measure('project', server.url, values.shot)]);
      measured.start.push(start);
      measured.project.push(project);
    }
    for (const screen of ['start', 'project'] as const) {
      describe(screen, measured[screen]);
    }
  } finally {
    server.close();
  }
}

await main();
