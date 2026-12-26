// One page in a browser of its own, without a window, for as long as one piece of work: Electron's hidden
// `BrowserWindow` on a browser that is already on the computer (browserFinder.ts).
//
// The browser is started for the work and ended after it. Kept running it would hold some 300 MB, which is the whole of
// what the app may use while idle, and starting takes under half a second.
//
// Nothing is left behind, however the work ends:
//   - done, failed or out of time: the browser is asked to close, then its whole process group is killed, and its
//     profile is removed. This is the release of an Effect scope, so no path goes around it. A Flatpak's portal starts
//     part of the browser outside the group; those processes are found by the profile's name, which no other has.
//   - this process exits or gets SIGTERM, SIGINT or SIGHUP: the same at once, from hooks that are there only while a
//     browser is.
//   - this process is killed: its end of the pipes closes, and the browser ends itself (devtoolsPipe.ts). Only the
//     profile's folder stays; it carries this process's number, and the next browser started removes it.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import type * as Scope from 'effect/Scope';
import { assert } from '../../../shared/core/assert';
import { err, ok, type Result } from '../../../shared/core/result';
import { toRecord } from '../../../shared/core/record';
import type { FoundBrowser } from './browserFinder';
import { DevtoolsPipe, type DevtoolsEvent, type DevtoolsParameters } from './devtoolsPipe';
import { hostWords } from '../hostWords';

export interface HeadlessPage {
  /** A script run in every document from now on, before any of the page's own. */
  readonly runAtStart: (script: string) => Promise<void>;
  /** Opens an address and resolves once it has loaded. Rejects when it cannot be reached or takes longer than `timeoutMs`. */
  readonly load: (url: string, options: { readonly timeoutMs: number }) => Promise<void>;
  /** An expression's value, awaited when it is a promise. It must survive JSON. Rejects with what the page threw. */
  readonly evaluate: (expression: string) => Promise<unknown>;
  /** What the page shows, as a PNG `width` pixels wide. */
  readonly picture: (options: { readonly width: number }) => Promise<Buffer>;
  /** The DevTools protocol itself, for what the members above do not say (input, frames, the console): a suite's driver. */
  readonly protocol: PageProtocol;
}

/** The page's DevTools session, and the browser's events. */
interface PageProtocol {
  /** The page's own session. */
  readonly session: string;
  /** Sends a command to the page's session, or to `session` when one is named (a frame's, once attached). */
  readonly send: (method: string, parameters?: DevtoolsParameters, session?: string) => Promise<DevtoolsParameters>;
  /** Every event of the browser, of the page and of what is attached to it. Returns the function that stops listening. */
  readonly onEvent: (listener: (event: DevtoolsEvent) => void) => () => void;
}

export interface Viewport {
  readonly width: number;
  readonly height: number;
}

/** `launch`: the browser would not start or answer. `page`: the page failed; `timeout`: the whole took too long. */
export interface BrowserFailure {
  readonly kind: 'launch' | 'page' | 'timeout';
  readonly detail: string;
}

export interface BrowserWork {
  readonly browser: FoundBrowser;
  readonly viewport: Viewport;
  /** For everything: starting, the work, and nothing of the clean-up, which has limits of its own. */
  readonly timeoutMs: number;
}

const LIMITS = {
  /** A browser that has not answered by now will not. A first start after an update is the slow case. */
  answerMs: 20_000,
  /** How long it gets to close by itself, which lets it finish its files, before it is killed. */
  closeMs: 2_000,
  /** How long the system takes, at the very most, to end a killed process. */
  killedMs: 3_000,
  pollMs: 20,
  /** What it printed last: enough to hold the reason it would not start. */
  printedCharsMax: 2_000,
  /** Older than any work can be, so a folder this old whose process has gone is nobody's. */
  abandonedMs: 10 * 60_000,
} as const satisfies Record<string, number>;

class BrowserStopped extends Data.TaggedError('BrowserStopped')<{ readonly failure: BrowserFailure }> {}

const stopped = (kind: BrowserFailure['kind'], detail: string): BrowserStopped => new BrowserStopped({ failure: { kind, detail } });
const wordsOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Starts a browser, gives `visit` a page in it, and ends it. Resolves only once the browser has gone. */
export function withHeadlessPage<Value>(work: BrowserWork, visit: (page: HeadlessPage) => Promise<Value>): Promise<Result<Value, BrowserFailure>> {
  assert(work.timeoutMs > 0, 'headlessBrowser: work has a time limit');
  const done = Effect.gen(function* () {
    const browser = yield* running(work.browser);
    const page = yield* Effect.tryPromise({
      // A browser that would not start ends before the last of what it printed has been read, and what it printed is
      // the reason: the failure is said once that has arrived (or the wait for it is over).
      try: () =>
        openPage(browser.pipe, work.viewport).catch(async (error: unknown) => {
          await browser.printedAll(LIMITS.closeMs);
          throw error;
        }),
      catch: (error: unknown) => launchFailure(browser, error),
    }).pipe(Effect.timeoutOrElse({ duration: LIMITS.answerMs, orElse: () => Effect.fail(launchFailure(browser, hostWords('error.server.browserNoAnswer'))) }));
    return yield* Effect.tryPromise({ try: () => visit(page), catch: (error: unknown) => stopped('page', wordsOf(error)) });
  });
  return Effect.runPromise(
    done.pipe(
      Effect.timeoutOrElse({
        duration: work.timeoutMs,
        orElse: () => Effect.fail(stopped('timeout', hostWords('error.server.browserTooSlow', { ms: work.timeoutMs }))),
      }),
      Effect.scoped,
      Effect.match({ onSuccess: (value): Result<Value, BrowserFailure> => ok(value), onFailure: (failure) => err(failure.failure) }),
    ),
  );
}

// What it printed says why: no sandbox on this system, a missing library, a profile it may not write.
function launchFailure(browser: RunningBrowser, error: unknown): BrowserStopped {
  const printed = browser.printed().trim();
  return stopped('launch', printed === '' ? wordsOf(error) : `${wordsOf(error)} ${printed}`);
}

// ───────────────────────────── The process ─────────────────────────────

interface RunningBrowser {
  readonly child: ChildProcess;
  readonly pipe: DevtoolsPipe;
  readonly profile: string;
  readonly printed: () => string;
  /** Resolves once everything it printed has been read, or after `limitMs`, whichever is first. */
  readonly printedAll: (limitMs: number) => Promise<void>;
}

// Starting is one synchronous step, so there is no moment at which a browser runs that nobody would end.
const running = (found: FoundBrowser): Effect.Effect<RunningBrowser, BrowserStopped, Scope.Scope> =>
  Effect.acquireRelease(Effect.try({ try: () => start(found), catch: (error: unknown) => stopped('launch', wordsOf(error)) }), (browser) =>
    Effect.promise(() => end(browser)),
  );

const PROFILE_PREFIX = 'webstudio-browser-';

function start(found: FoundBrowser): RunningBrowser {
  fs.mkdirSync(found.profileParent, { recursive: true });
  removeAbandonedProfiles(found.profileParent);
  const profile = fs.mkdtempSync(path.join(found.profileParent, `${PROFILE_PREFIX}${process.pid}-`));
  let child: ChildProcess;
  try {
    child = spawn(found.program, [...FLAGS, `--user-data-dir=${profile}`], {
      // A process group of its own, so that all its processes are killed as one. Windows has none; taskkill walks the tree.
      detached: process.platform !== 'win32',
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'],
    });
  } catch (error: unknown) {
    fs.rmSync(profile, { recursive: true, force: true });
    throw error;
  }
  let printed = '';
  child.stderr?.setEncoding('utf8').on('data', (text: string) => {
    printed = (printed + text).slice(-LIMITS.printedCharsMax);
  });
  const [, , , commands, answers] = child.stdio;
  assert(isWritable(commands), 'headlessBrowser: the fourth stream is written to');
  assert(isReadable(answers), 'headlessBrowser: the fifth stream is read from');
  const pipe = new DevtoolsPipe(commands, answers);
  // A program that could not be started says so in an event, after this returns.
  child.on('error', (error) => pipe.close(error.message));
  child.once('exit', () => pipe.close(hostWords('error.server.browserEnded')));
  const printedEnded = new Promise<void>((resolve) => {
    if (child.stderr === null) {
      resolve();
    } else {
      child.stderr.once('close', () => resolve());
    }
  });
  const printedAll = async (limitMs: number): Promise<void> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([printedEnded, new Promise<void>((resolve) => (timer = setTimeout(resolve, limitMs)))]);
    clearTimeout(timer);
  };
  const browser = { child, pipe, profile, printed: () => printed, printedAll };
  live.add(browser);
  watchThisProcess();
  return browser;
}

// Node types both of the extra streams as either kind; each is a socket that is both.
type ExtraStream = ChildProcess['stdio'][3];
const isWritable = (stream: ExtraStream): stream is Writable => stream !== undefined && stream !== null && 'write' in stream;
const isReadable = (stream: ExtraStream): stream is Readable => stream !== undefined && stream !== null && 'read' in stream;

const FLAGS = [
  '--headless=new',
  '--remote-debugging-pipe',
  '--no-startup-window',
  '--no-first-run',
  '--no-default-browser-check',
  // Nothing but the page: no extensions, updates, sync, sounds or messages home.
  '--disable-extensions',
  '--disable-component-update',
  '--disable-background-networking',
  '--disable-default-apps',
  '--disable-sync',
  '--disable-breakpad',
  '--disable-features=Translate,MediaRouter,OptimizationHints',
  '--no-pings',
  '--mute-audio',
  // It would otherwise ask the person to unlock their keyring or keychain for a profile that lasts seconds.
  '--password-store=basic',
  '--use-mock-keychain',
  // A page nobody sees runs at full speed, or its pictures and measurements would be of a sleeping page.
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
];

async function end(browser: RunningBrowser): Promise<void> {
  const { pipe, profile } = browser;
  pipe.send('Browser.close').catch(() => undefined);
  await goneWithin(browser, LIMITS.closeMs);
  pipe.close(hostWords('error.server.browserClosed'));
  killAll(browser);
  await goneWithin(browser, LIMITS.killedMs);
  await fs.promises.rm(profile, REMOVAL).catch(() => undefined);
  live.delete(browser);
  watchThisProcess();
}

/** Again a few times: on Windows a file is held a moment longer than the process that had it open. */
const REMOVAL = { recursive: true, force: true, maxRetries: 10, retryDelay: 50 } as const;

/** Whether nothing of the browser runs any more: on Linux and macOS its group, on Windows its first process. */
function hasGone({ child, profile }: RunningBrowser): boolean {
  if (child.pid === undefined) {
    return true;
  }
  if (process.platform === 'win32') {
    return child.exitCode !== null || child.signalCode !== null;
  }
  try {
    process.kill(-child.pid, 0);
    return false;
  } catch {
    return outsideGroup(profile).length === 0;
  }
}

async function goneWithin(browser: RunningBrowser, limitMs: number): Promise<void> {
  const started = performance.now();
  while (performance.now() - started < limitMs && !hasGone(browser)) {
    await new Promise((resolve) => setTimeout(resolve, LIMITS.pollMs));
  }
}

// Synchronous, because the last chance to do it is this process's `exit`.
function killAll(browser: RunningBrowser): void {
  const { child, profile } = browser;
  if (child.pid === undefined || hasGone(browser)) {
    return;
  }
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    return;
  }
  kill(-child.pid);
  // Twice: the portal may have been starting one when the first look was taken.
  for (let look = 0; look < 2; look += 1) {
    outsideGroup(profile).forEach(kill);
  }
}

function kill(processId: number): void {
  try {
    process.kill(processId, 'SIGKILL');
  } catch {
    // It went between the look and the kill.
  }
}

/** The processes on Linux that were given this profile, whoever started them. */
function outsideGroup(profile: string): readonly number[] {
  if (process.platform !== 'linux' || !fs.existsSync('/proc')) {
    return [];
  }
  return fs.readdirSync('/proc').flatMap((name) => {
    try {
      return /^\d+$/.test(name) && fs.readFileSync(`/proc/${name}/cmdline`, 'utf8').includes(profile) ? [Number(name)] : [];
    } catch {
      return []; // It ended meanwhile.
    }
  });
}

// A profile is removed with its browser, except when this process was killed. Its name says whose it was.
function removeAbandonedProfiles(parent: string): void {
  for (const name of fs.readdirSync(parent)) {
    const owner = name.startsWith(PROFILE_PREFIX) ? Number.parseInt(name.slice(PROFILE_PREFIX.length), 10) : Number.NaN;
    if (Number.isSafeInteger(owner) && !processExists(owner)) {
      const profile = path.join(parent, name);
      try {
        if (Date.now() - fs.lstatSync(profile).mtimeMs > LIMITS.abandonedMs) {
          fs.rmSync(profile, { recursive: true, force: true });
        }
      } catch {
        // Another person's, on a shared temporary folder.
      }
    }
  }
}

function processExists(processId: number): boolean {
  try {
    process.kill(processId, 0);
    return true;
  } catch (error: unknown) {
    return error instanceof Error && 'code' in error && error.code === 'EPERM';
  }
}

// ───────────────────────────── When this process ends first ─────────────────────────────

const live = new Set<RunningBrowser>();
const SIGNALS = ['SIGTERM', 'SIGINT', 'SIGHUP'] as const;
let isWatching = false;

// Hooks only while a browser runs: a listener for a signal takes away its default, which is to end the process.
function watchThisProcess(): void {
  if (live.size > 0 === isWatching) {
    return;
  }
  isWatching = live.size > 0;
  const change = isWatching ? 'on' : 'off';
  process[change]('exit', endAllNow);
  // First in line: a program's `once` handler is taken off before it is called, so one that ran before this module
  // could not be counted, and the signal raised again below would end the program in the middle of its own stop.
  SIGNALS.forEach((signal) => (isWatching ? process.prependListener(signal, endAllAndPassOn) : process.off(signal, endAllAndPassOn)));
}

function endAllNow(): void {
  for (const browser of live) {
    killAll(browser);
    try {
      fs.rmSync(browser.profile, REMOVAL);
    } catch {
      // The next browser started removes it.
    }
  }
  live.clear();
}

function endAllAndPassOn(signal: NodeJS.Signals): void {
  endAllNow();
  watchThisProcess();
  // With nobody else listening the signal does now what it would have done without this module.
  if (process.listenerCount(signal) === 0) {
    process.kill(process.pid, signal);
  }
}

// ───────────────────────────── The page ─────────────────────────────

async function openPage(pipe: DevtoolsPipe, viewport: Viewport): Promise<HeadlessPage> {
  await pipe.send('Browser.setDownloadBehavior', { behavior: 'deny' });
  const { targetId } = await pipe.send('Target.createTarget', { url: 'about:blank', ...viewport });
  const { sessionId } = await pipe.send('Target.attachToTarget', { targetId, flatten: true });
  assert(typeof sessionId === 'string', 'headlessBrowser: an attached page has a session');
  const send = (method: string, parameters?: Readonly<Record<string, unknown>>): ReturnType<DevtoolsPipe['send']> => pipe.send(method, parameters, sessionId);
  pipe.onEvent((event) => {
    if (event.session !== sessionId) {
      return;
    }
    if (event.method === 'Inspector.targetCrashed') {
      pipe.loseSession(sessionId, hostWords('error.server.pageCrashed'));
    }
    // `alert` stops the page until someone answers, and nobody is there.
    if (event.method === 'Page.javascriptDialogOpening') {
      send('Page.handleJavaScriptDialog', { accept: false }).catch(() => undefined);
    }
  });
  await Promise.all([
    send('Inspector.enable'),
    send('Page.enable'),
    send('Page.setLifecycleEventsEnabled', { enabled: true }),
    send('Emulation.setDeviceMetricsOverride', { ...viewport, deviceScaleFactor: 1, mobile: false }),
    // The page at its whole width, whatever its own styles say of scrollbars: `CANVAS_SCROLLBAR_CSS` of the canvas.
    send('Emulation.setScrollbarsHidden', { hidden: true }),
  ]);
  const { frameTree } = await send('Page.getFrameTree');
  const mainFrame = toRecord(toRecord(frameTree)?.['frame'])?.['id'];
  return {
    runAtStart: async (script) => {
      await send('Page.addScriptToEvaluateOnNewDocument', { source: script });
    },
    load: async (url, options) => {
      const loaded = nextLoad(pipe, sessionId, mainFrame, options.timeoutMs);
      try {
        // The browser answers this once the server has begun to, which for a stalled one is never: the load's own limit
        // ends the wait then.
        const navigated = send('Page.navigate', { url }).then(({ errorText }) => {
          if (typeof errorText === 'string' && errorText !== '') {
            throw new Error(hostWords('error.server.pageNotOpened', { reason: errorText }));
          }
        });
        // Both, never the first of them: a page that could not be opened is replaced by the browser's own error page,
        // which loads too, and its load can come before the answer that says the navigation failed. Taking the load
        // alone measured and pictured that error page as the site (headlessCapture.test.ts, a refused address).
        await Promise.all([navigated, loaded.done]);
      } finally {
        loaded.stop();
      }
    },
    evaluate: async (expression) => {
      const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
      const thrown = toRecord(exceptionDetails);
      if (thrown !== undefined) {
        const exception = toRecord(thrown['exception']);
        throw new Error(String(exception?.['description'] ?? exception?.['value'] ?? thrown['text']));
      }
      return toRecord(result)?.['value'];
    },
    picture: async ({ width }) => {
      assert(width > 0, 'headlessBrowser: a picture is at least one pixel wide');
      const { data } = await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, ...viewport, scale: width / viewport.width } });
      assert(typeof data === 'string', 'headlessBrowser: a picture is sent as text');
      return Buffer.from(data, 'base64');
    },
    protocol: {
      session: sessionId,
      send: (method, parameters, session) => pipe.send(method, parameters, session ?? sessionId),
      onEvent: (listener) => pipe.onEvent(listener),
    },
  };
}

// The next time the page itself, not a frame in it, has loaded. A page that sends the browser on before it has loaded
// (a language redirect) is waited for at its last stop, as it is the one that loads.
function nextLoad(pipe: DevtoolsPipe, session: string, frame: unknown, timeoutMs: number): { readonly done: Promise<void>; readonly stop: () => void } {
  let settle: (error?: Error) => void = () => undefined;
  const done = new Promise<void>((resolve, reject) => {
    settle = (error) => (error === undefined ? resolve() : reject(error));
  });
  // Its reader may already have failed for another reason.
  done.catch(() => undefined);
  const timer = setTimeout(() => settle(new Error(hostWords('error.server.pageNotFinished'))), timeoutMs);
  const unlisten = pipe.onEvent(({ method, session: from, parameters }) => {
    if (from !== session) {
      return;
    }
    if (method === 'Page.lifecycleEvent' && parameters['name'] === 'load' && parameters['frameId'] === frame) {
      settle();
    }
    if (method === 'Inspector.targetCrashed') {
      settle(new Error(hostWords('error.server.pageCrashed')));
    }
  });
  const stop = (): void => {
    clearTimeout(timer);
    unlisten();
  };
  return { done, stop };
}
