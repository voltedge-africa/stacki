// One launch of the desktop app for the resource report (scripts/reports/resourceReport.mts): the app folder started
// the way a click starts it, by its own launcher with its own runtime, on a display, with data folders that nothing
// else uses.
//
// The person's own Webstudio is not touched: the launch has its own settings, cache and webview data (the XDG folders),
// and keeps its secret key in a file instead of the keyring. The data home is a folder of links to the person's own,
// all but the webview's: tools that keep themselves there (a Node version manager a site's dev server is started
// through) still work, and the page's stored state is this launch's alone.

import { spawn, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { readAppFolder, type AppFolder } from '../../../desktop/bridge/appFolder.ts';
import { lockFileIn, parseInstanceRecord, type InstanceRecord } from '../../../desktop/bridge/instanceRecord.ts';
import { isFirstFrameLine } from '../../../desktop/bridge/launchProtocol.ts';
import { isRunning, stopProcessGroup } from '../../../desktop/bridge/processes.ts';
import { INSPECT_PORT_VARIABLE } from '../../../desktop/launcher/shellBundle.mts';
import { agentProgramPids, type AppIdentity } from './appProcesses.mts';

const POLL_MS = 5;
/** How long a launch may take before the report gives up on it: far over the limit, so a slow launch is measured, not lost. */
const LAUNCH_MS_MAX = 60_000;
const STOP_MS_MAX = 20_000;
/** The name the packaged shell runs under, which is its window's class and the webview's data folder (desktop/scripts/packageApp.mts). */
const SHELL_NAME = 'webstudio';

type Running = Extract<InstanceRecord, { state: 'running' }>;

export interface LaunchOptions {
  readonly app: AppFolder;
  /** The X display the window goes to, `:1`. */
  readonly display: string;
  /** A folder of this launch's own; its settings, cache and webview data go under it. */
  readonly workFolder: string;
  /**
   * The port the page's inspector is served on; undefined for the launch a person makes, which has no inspector. The
   * inspector costs the page's process about 25 MB, so what is measured for the idle limits is a launch without it.
   */
  readonly inspectPort: number | undefined;
  /** A folder or link to open at once, as the first launch's argument. */
  readonly open?: string;
}

export interface RunningApp {
  readonly identity: AppIdentity;
  /** When the launcher was started, on `performance.now()`'s clock: "process start" of the limits. */
  readonly startedAtMs: number;
  /** When the window was on the screen, and when the page said it had drawn its first frame. */
  readonly windowShownAtMs: number;
  readonly firstFrameAtMs: number;
  readonly dataFolder: string;
  /** What a message program was asked to show: a crash's notice. Empty while all is well. */
  readonly shownMessage: () => string;
  /** A later launch with a folder or a link, as a second click on the icon is. Returns when it was started. */
  readonly launchAgain: (target: string) => number;
  /** Stops the app in order and waits until nothing of it runs. Rejects when something is left. */
  readonly stop: () => Promise<void>;
}

const pause = (durationMs: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, durationMs));

/** Reads the app folder's manifest, or throws with what is wrong with it. */
export function requireAppFolder(folder: string): AppFolder {
  const app = readAppFolder(folder);
  if (!app.ok) {
    throw new Error(`${app.error}. Make the app first: bun run app:package`);
  }
  for (const part of [app.value.shellProgram, app.value.serverCommand[0], app.value.launcherCommand[0]]) {
    if (!fs.existsSync(part)) {
      throw new Error(`${part} is missing from the app folder: it was packaged without its server or its runtime (bun run app:package)`);
    }
  }
  return app.value;
}

export async function launchApp(options: LaunchOptions): Promise<RunningApp> {
  const configFolder = path.join(options.workFolder, 'config');
  const dataFolder = path.join(configFolder, 'Webstudio');
  const messageFile = path.join(options.workFolder, 'message.txt');
  const environment = launchEnvironment(options, configFolder, messageFile);
  const [program, ...launcherArgs] = options.app.launcherCommand;
  const launchOnce = (extra: readonly string[]): void => {
    // `cwd` is the home folder, as it is for a click in a desktop's menu: the app must not need the repository.
    const child = spawn(program, [...launcherArgs, ...extra], { cwd: os.homedir(), env: environment, stdio: 'ignore', detached: true });
    child.unref();
  };

  const startedAtMs = performance.now();
  launchOnce(options.open === undefined ? [] : [options.open]);
  const deadlineMs = startedAtMs + LAUNCH_MS_MAX;
  const record = await until(deadlineMs, 'the lock file to name a running server', () => runningRecord(dataFolder));
  const logFile = path.join(dataFolder, 'logs', 'server.log');
  let windowShownAtMs: number | undefined = undefined;
  let firstFrameAtMs: number | undefined = undefined;
  // Both are waited for together, each noted when it is first seen.
  await until(deadlineMs, 'the window to be shown and the page to draw its first frame', () => {
    if (firstFrameAtMs === undefined && hasFirstFrame(logFile)) {
      firstFrameAtMs = performance.now();
    }
    if (windowShownAtMs === undefined && isWindowShown(options.display, record.shell.pid)) {
      windowShownAtMs = performance.now();
    }
    return windowShownAtMs !== undefined && firstFrameAtMs !== undefined ? true : undefined;
  });
  if (windowShownAtMs === undefined || firstFrameAtMs === undefined) {
    throw new Error('launchApp: the launch ended its wait without both times');
  }

  return {
    // Read anew at each use: the server's log gains a line whenever it starts an agent's program.
    get identity(): AppIdentity {
      return { serverPid: record.server.pid, shellPid: record.shell.pid, mark: record.mark, dataFolder, agentProgramPids: agentProgramPids(readLog(logFile)) };
    },
    startedAtMs,
    windowShownAtMs,
    firstFrameAtMs,
    dataFolder,
    shownMessage: () => (fs.existsSync(messageFile) ? fs.readFileSync(messageFile, 'utf8') : ''),
    launchAgain: (target) => {
      const at = performance.now();
      launchOnce([target]);
      return at;
    },
    stop: async () => {
      if (isRunning(record.server)) {
        process.kill(record.server.pid, 'SIGTERM');
      }
      const stopBy = performance.now() + STOP_MS_MAX;
      // Ends when the server and the window have ended and the lock is given back, or at the deadline.
      while (performance.now() < stopBy && (isRunning(record.server) || isRunning(record.shell) || fs.existsSync(lockFileIn(dataFolder)))) {
        await pause(50);
      }
      if (isRunning(record.server) || isRunning(record.shell)) {
        await Promise.all([stopProcessGroup(record.server), stopProcessGroup(record.shell)]);
        throw new Error('the app did not stop in order within 20 seconds; it was ended');
      }
    },
  };
}

function launchEnvironment(options: LaunchOptions, configFolder: string, messageFile: string): NodeJS.ProcessEnv {
  const dataHome = path.join(options.workFolder, 'share');
  linkDataHome(dataHome);
  // A crash's notice is written down, not shown on the person's screen; the report reads it and fails.
  const programs = path.join(options.workFolder, 'programs');
  fs.mkdirSync(programs, { recursive: true });
  const recorder = `#!/bin/sh\nprintf '%s\\n' "$@" > ${JSON.stringify(messageFile)}\n`;
  for (const name of ['zenity', 'kdialog']) {
    fs.writeFileSync(path.join(programs, name), recorder, { mode: 0o755 });
  }
  return {
    ...process.env,
    DISPLAY: options.display,
    PATH: `${programs}${path.delimiter}${process.env['PATH'] ?? ''}`,
    XDG_CONFIG_HOME: configFolder,
    XDG_CACHE_HOME: path.join(options.workFolder, 'cache'),
    XDG_DATA_HOME: dataHome,
    WEBSTUDIO_SECRET_KEY: 'file',
    ...(options.inspectPort === undefined ? {} : { [INSPECT_PORT_VARIABLE]: String(options.inspectPort) }),
  };
}

/** A data home that holds a link to each entry of the person's own, except the webview's folder for this app. */
function linkDataHome(target: string): void {
  fs.mkdirSync(target, { recursive: true });
  const configured = process.env['XDG_DATA_HOME'];
  const own = configured !== undefined && path.isAbsolute(configured) ? configured : path.join(os.homedir(), '.local', 'share');
  let entries: readonly fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(own, { withFileTypes: true });
  } catch {
    return; // A computer without one: there is nothing a tool could have kept there.
  }
  for (const entry of entries) {
    if (entry.name !== SHELL_NAME && entry.name !== 'applications') {
      fs.symlinkSync(path.join(own, entry.name), path.join(target, entry.name));
    }
  }
}

function runningRecord(dataFolder: string): Running | undefined {
  try {
    const record = parseInstanceRecord(fs.readFileSync(lockFileIn(dataFolder), 'utf8'));
    return record?.state === 'running' ? record : undefined;
  } catch {
    return undefined;
  }
}

function hasFirstFrame(logFile: string): boolean {
  return readLog(logFile).split('\n').some(isFirstFrameLine);
}

/** The server's log so far; empty before the server has written any. */
function readLog(logFile: string): string {
  try {
    return fs.readFileSync(logFile, 'utf8');
  } catch {
    return '';
  }
}

/**
 * Whether a window of process `pid` is on the screen: mapped and viewable, as the X server says. Read from the X
 * server itself, so it holds with any window manager and with none.
 */
export function isWindowShown(display: string, pid: number): boolean {
  const environment = { ...process.env, DISPLAY: display };
  const tree = spawnSync('xwininfo', ['-root', '-tree'], { env: environment, encoding: 'utf8' });
  if (tree.status !== 0) {
    throw new Error(`xwininfo could not read display ${display}: ${tree.stderr.trim() || 'is it installed, and is the display there?'}`);
  }
  // Each window of the shell's class: `0x200003 "Webstudio": ("webstudio" "Webstudio")  1440x900+0+0  +80+50`.
  const candidates = tree.stdout.split('\n').flatMap((line) => {
    const found = /^\s*(0x[0-9a-f]+) .*\("webstudio" "[^"]*"\)\s+(\d+)x(\d+)/i.exec(line);
    // The shell also keeps a small window of its own that is never shown; the page's is far larger.
    return found !== null && Number(found[2]) >= 200 && Number(found[3]) >= 200 ? [String(found[1])] : [];
  });
  return candidates.some((id) => {
    const owner = spawnSync('xprop', ['-id', id, '_NET_WM_PID'], { env: environment, encoding: 'utf8' }).stdout;
    if (Number(/=\s*(\d+)/.exec(owner)?.[1]) !== pid) {
      return false;
    }
    return spawnSync('xwininfo', ['-id', id], { env: environment, encoding: 'utf8' }).stdout.includes('Map State: IsViewable');
  });
}

async function until<Value>(deadlineMs: number, what: string, read: () => Value | undefined): Promise<Value> {
  // Ends with a value or at the deadline.
  while (performance.now() < deadlineMs) {
    const value = read();
    if (value !== undefined) {
      return value;
    }
    await pause(POLL_MS);
  }
  throw new Error(`Waited ${String(LAUNCH_MS_MAX / 1000)} seconds for ${what}`);
}

export interface PrivateDisplay {
  readonly display: string;
  readonly close: () => void;
}

/** A display of the report's own (Xvfb), for a computer with none or one a person is using. It draws without a graphics card. */
export async function startPrivateDisplay(): Promise<PrivateDisplay> {
  // `-displayfd` makes the X server pick a free number and write it to the descriptor once it is listening.
  const server = spawn('Xvfb', ['-displayfd', '3', '-screen', '0', '1920x1080x24', '-nolisten', 'tcp'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe'] });
  const pipe = server.stdio[3];
  const display = await new Promise<string>((resolve, reject) => {
    server.once('error', () => reject(new Error('Xvfb could not be started: install it, or pass --display=<the display to use>')));
    server.once('exit', () => reject(new Error('Xvfb ended before it had a display')));
    pipe?.once('data', (chunk: Buffer) => resolve(`:${chunk.toString('utf8').trim()}`));
  });
  return { display, close: () => void server.kill() };
}
