#!/usr/bin/env node
// Runs the real window on this computer's screen, Linux only: `node desktop/scripts/smokeTest.mts [--measure-only]`. It is
// not in the gate: it needs a display that is awake, a window manager, `wmctrl`, and ImageMagick's `import`.
//
// It packages the app around the stub server (stubServer.mts), starts it the way a click does, in data folders of its own,
// and checks what only a real window can show: that it appears, that the bridge moves it and changes its title, that a second
// launch reaches the first, that closing it ends everything, and that a killed server takes its window with it. It prints how
// long the window took and what each process costs in memory (PSS: shared pages are divided among those that share them).
//
// A locked GNOME shows its lock screen over every window and leaves their sizes as they are, so what is on the screen and
// how large the window is cannot be checked then. Those checks are skipped, each one said, and the last line counts them.
// To run all of them meanwhile, give the test a display of its own with a window manager (desktop/README.md).

import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { lockFileIn, parseInstanceRecord, type InstanceRecord } from '../bridge/instanceRecord.ts';
import { isRunning } from '../bridge/processes.ts';
import { isRecord, parseJson } from '../bridge/shellResult.ts';
import { readWindowState } from '../bridge/windowState.ts';
import { packageApp, type PackagedApp } from './packageApp.mts';

const WAIT_MS_MAX = 15_000;
const POLL_MS = 10;
/** The webview goes on allocating for a moment after its first frame. */
const SETTLE_MS = 3_000;

const workFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-smoke-'));
const configFolder = path.join(workFolder, 'config');
// Where the launcher keeps its data when it is not told otherwise, as a menu entry does not.
const dataFolder = path.join(configFolder, 'Webstudio');
const messageFile = path.join(workFolder, 'message.txt');

type Running = Extract<InstanceRecord, { state: 'running' }>;

const pause = (durationMs: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, durationMs));

async function waitFor<T>(what: string, read: () => T | undefined): Promise<T> {
  const deadlineMs = performance.now() + WAIT_MS_MAX;
  while (performance.now() < deadlineMs) {
    const value = read();
    if (value !== undefined) {
      return value;
    }
    await pause(POLL_MS);
  }
  throw new Error(`waited too long for ${what}`);
}

/** Another program's folder comes first on the path, so that the message about a crash is written down and not shown. */
function environment(): NodeJS.ProcessEnv {
  const programs = path.join(workFolder, 'programs');
  fs.mkdirSync(programs, { recursive: true });
  const recorder = `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(messageFile)}, process.argv.slice(2).join('\\n'));\n`;
  fs.writeFileSync(path.join(programs, 'zenity'), recorder, { mode: 0o755 });
  return {
    ...process.env,
    PATH: `${programs}${path.delimiter}${process.env['PATH'] ?? ''}`,
    // The webview keeps its cookies and cache in these, under the program's name, and the desktop its menu entries.
    XDG_CONFIG_HOME: configFolder,
    XDG_DATA_HOME: path.join(workFolder, 'share'),
    XDG_CACHE_HOME: path.join(workFolder, 'cache'),
  };
}

function runLauncher(app: PackagedApp, ...args: readonly string[]): void {
  const launcher = path.join(app.appFolder, 'launcher', 'launcher.mjs');
  const outcome = spawnSync(process.execPath, [launcher, ...args], {
    env: environment(),
    encoding: 'utf8',
    timeout: WAIT_MS_MAX,
  });
  assert.equal(outcome.status, 0, `the launcher failed: ${outcome.stderr}`);
}

function reports(what: string): readonly unknown[] {
  const lines = fs
    .readFileSync(path.join(dataFolder, 'logs', 'server.log'), 'utf8')
    .split('\n')
    .map(parseJson);
  return lines.filter(isRecord).flatMap((line) => (line['stub'] === what ? [line['detail']] : []));
}

function runningInstance(): Running | undefined {
  const file = lockFileIn(dataFolder);
  const record = fs.existsSync(file) ? parseInstanceRecord(fs.readFileSync(file, 'utf8')) : undefined;
  return record?.state === 'running' ? record : undefined;
}

const skipped: string[] = [];

/** Whether the window manager of this display is GNOME's and the person's session is locked. */
function screenIsLocked(): boolean {
  const read = (program: string, ...args: readonly string[]): string => {
    try {
      return execFileSync(program, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      return ''; // A computer without it: nothing says the screen is locked.
    }
  };
  // A private display beside a locked session has a window manager of its own, and everything works on it.
  if (!read('wmctrl', '-m').includes('GNOME Shell')) {
    return false;
  }
  // The session logind calls the user's graphical one. GNOME's own screen saver service can answer "off" while locked.
  const session = read('loginctl', 'show-user', String(process.getuid?.()), '--property=Display', '--value');
  return session !== '' && read('loginctl', 'show-session', session, '--property=LockedHint', '--value') === 'yes';
}

/** True, and said, when `check` cannot be made because the screen is locked. */
function skipOnLockedScreen(check: string): boolean {
  if (!screenIsLocked()) {
    return false;
  }
  skipped.push(check);
  console.log(`SKIPPED, the screen is locked: ${check}`);
  return true;
}

/** The line `wmctrl` prints for the window of `pid`, once the window manager shows it. */
function windowLine(pid: number): string | undefined {
  const lines = execFileSync('wmctrl', ['-l', '-p', '-G', '-x'], { encoding: 'utf8' }).split('\n');
  return lines.find((line) => line.split(/\s+/)[2] === String(pid));
}

/**
 * Waits for the page's own background color in the middle of the window, read off the screen. Nothing else proves that a
 * person sees anything: an invisible window has a title, bounds and a page that says it draws.
 */
async function requirePixels(instance: Running): Promise<void> {
  if (skipOnLockedScreen("that the page's color is on the screen")) {
    return;
  }
  await waitFor('the page to be on the screen (is the display awake?)', () => {
    const [, , , x, y, width, height] = windowLine(instance.shell.pid)?.split(/\s+/) ?? [];
    // Low in the window, below the stub's heading. `wmctrl` counts a window's frame twice in its position, by a few pixels.
    const spot = `1x1+${Number(x) + Math.round(Number(width) / 2)}+${Number(y) + Math.round((Number(height) * 3) / 4)}`;
    const pixel = execFileSync('import', ['-window', 'root', '-crop', spot, '-depth', '8', 'rgb:-']);
    return pixel.equals(Buffer.from([0x11, 0x11, 0x11])) ? true : undefined;
  });
}

function windowIsMaximized(instance: Running): boolean {
  const id = String(windowLine(instance.shell.pid)?.split(/\s+/)[0]);
  return execFileSync('xprop', ['-id', id, '_NET_WM_STATE'], { encoding: 'utf8' }).includes('MAXIMIZED_VERT');
}

interface MemoryUse {
  readonly name: string;
  readonly pssMegabytes: number;
}

/** Every process in the groups the launcher made. */
function memoryOf(groups: readonly number[]): readonly MemoryUse[] {
  const rows = execFileSync('ps', ['-e', '-o', 'pid=,pgid=,comm='], { encoding: 'utf8', maxBuffer: Infinity }).trim().split('\n');
  return rows.flatMap((row) => {
    const [pid, group, ...name] = row.trim().split(/\s+/);
    if (!groups.includes(Number(group))) {
      return [];
    }
    try {
      const kilobytes = /^Pss:\s+(\d+)/m.exec(fs.readFileSync(`/proc/${String(pid)}/smaps_rollup`, 'utf8'))?.[1];
      return [{ name: name.join(' '), pssMegabytes: Number(kilobytes) / 1024 }];
    } catch {
      return []; // It ended since `ps` listed it.
    }
  });
}

function guardGroups(): readonly number[] {
  const rows = execFileSync('ps', ['-e', '-o', 'pid=,args='], { encoding: 'utf8', maxBuffer: Infinity }).trim().split('\n');
  return rows.filter((row) => row.includes('xargs') && row.includes(dataFolder)).map((row) => Number(row.trim().split(/\s+/)[0]));
}

function printMemory(uses: readonly MemoryUse[]): void {
  const total = uses.reduce((sum, use) => sum + use.pssMegabytes, 0);
  for (const use of uses) {
    console.log(`  ${use.name.padEnd(18)} ${use.pssMegabytes.toFixed(1).padStart(6)} MB`);
  }
  console.log(`  ${'all'.padEnd(18)} ${total.toFixed(1).padStart(6)} MB`);
}

async function start(app: PackagedApp, ...args: readonly string[]): Promise<Running> {
  const startedAtMs = Date.now();
  runLauncher(app, ...args);
  const launcherMs = Date.now() - startedAtMs;
  const instance = await waitFor('the lock file', runningInstance);
  await waitFor('the window', () => windowLine(instance.shell.pid));
  const windowMs = Date.now() - startedAtMs;
  const shown = await waitFor('the page to draw in the shown window', () => reports('shown')[0]);
  const drawnMs = isRecord(shown) ? Number(shown['atMs']) - startedAtMs : Number.NaN;
  console.log(`start: launcher ended after ${launcherMs} ms, window shown after ${windowMs} ms, page drawn after ${drawnMs} ms`);
  return instance;
}

async function requireGone(instance: Running): Promise<void> {
  await waitFor('every process to end', () =>
    isRunning(instance.server) || memoryOf([instance.server.pid, instance.shell.pid]).length > 0 ? undefined : 'gone',
  );
  await waitFor('the lock to be given back', () => (fs.existsSync(lockFileIn(dataFolder)) ? undefined : 'gone'));
  await waitFor('the guard to end', () => (guardGroups().length === 0 ? 'gone' : undefined));
}

async function moveWindow(instance: Running): Promise<void> {
  const response = await fetch(`${instance.origin}/window`, { method: 'POST', headers: { Authorization: `Bearer ${instance.handOffToken}` } });
  const steps: unknown = await response.json();
  console.log(`bridge: ${JSON.stringify(steps)}`);
  assert.ok(isRecord(steps));
  for (const [name, step] of Object.entries(steps)) {
    assert.ok(isRecord(step) && step['ok'] === true, `${name} failed`);
  }
  const line = await waitFor('the title to change', () => {
    const current = windowLine(instance.shell.pid);
    return current?.includes('Webstudio smoke test') === true ? current : undefined;
  });
  console.log(`window: ${line}`);
  if (skipOnLockedScreen('that the window takes the size it was given')) {
    return;
  }
  // The window manager moves the window after the call has been answered, so the bounds are asked for again.
  await waitFor('the window to be where it was put', () => (windowLine(instance.shell.pid)?.includes(' 1100 700 ') === true ? true : undefined));
}

async function main(): Promise<void> {
  const stub = path.join(import.meta.dirname, 'stubServer.mts');
  const app = await packageApp({ outputFolder: path.join(workFolder, 'app'), runtime: process.execPath, serverCommand: [process.execPath, stub, '--shell'] });

  const first = await start(app);
  await pause(SETTLE_MS);
  printMemory(memoryOf([first.server.pid, first.shell.pid, ...guardGroups()]));

  if (process.argv.includes('--measure-only')) {
    process.kill(first.server.pid, 'SIGTERM');
    await requireGone(first);
    return;
  }
  await requirePixels(first);
  assert.ok(windowIsMaximized(first), 'the first window opens maximized');

  await moveWindow(first);
  runLauncher(app, 'webstudio://open?folder=%2Fhome');
  assert.deepEqual(await waitFor('the link to arrive', () => reports('asked')[0]), { kind: 'link', link: 'webstudio://open?folder=%2Fhome' });
  // The way a browser or a terminal opens it: the system finds the program that is registered for the scheme.
  runLauncher(app, '--integrate');
  spawnSync('xdg-open', ['webstudio://open?folder=%2Ftmp&page=%2Fabout'], { env: environment(), stdio: 'ignore', timeout: WAIT_MS_MAX });
  assert.deepEqual(await waitFor('the link from xdg-open', () => reports('asked')[1]), { kind: 'link', link: 'webstudio://open?folder=%2Ftmp&page=%2Fabout' });
  console.log('links: a second launch and xdg-open both reached the running server');
  assert.equal(runningInstance()?.server.pid, first.server.pid, 'a second launch starts no second server');

  // Read back through the bridge by the server when it closes, and asserted there against what was asked for.
  execFileSync('wmctrl', ['-i', '-c', String(windowLine(first.shell.pid)?.split(/\s+/)[0])]);
  await requireGone(first);
  const remembered = readWindowState(dataFolder);
  console.log(`closed: nothing left running; remembered ${JSON.stringify(remembered)}`);
  if (skipOnLockedScreen('that the size is remembered')) {
    assert.equal(remembered.maximized, false);
  } else {
    assert.deepEqual(remembered, { bounds: { x: 120, y: 90, width: 1100, height: 700 }, maximized: false });
  }
  assert.equal(fs.existsSync(messageFile), false, 'closing in order shows no message');

  const second = await start(app);
  console.log(`window: ${String(windowLine(second.shell.pid))}`);
  await requirePixels(second);
  process.kill(second.server.pid, 'SIGKILL');
  await requireGone(second);
  console.log(
    `killed server: window closed, message: ${await waitFor('the message', () => (fs.existsSync(messageFile) ? fs.readFileSync(messageFile, 'utf8') : undefined))}`,
  );

  const third = await start(app);
  process.kill(third.shell.pid, 'SIGKILL');
  await requireGone(third);
  console.log('killed window: server stopped, nothing left running');
}

/** What a launcher that stayed would add: the same program with the same modules, doing nothing. */
async function printResidentLauncher(): Promise<void> {
  const launch = path.join(import.meta.dirname, '..', 'launcher', 'launch.mts');
  const child = spawn(process.execPath, ['-e', `import(${JSON.stringify(launch)}); setInterval(() => undefined, 1e6);`], { stdio: 'ignore' });
  await pause(SETTLE_MS);
  const memory = fs.readFileSync(`/proc/${String(child.pid)}/smaps_rollup`, 'utf8');
  const megabytes = (field: string): string => (Number(new RegExp(`^${field}:\\s+(\\d+)`, 'm').exec(memory)?.[1]) / 1024).toFixed(1);
  console.log(`a resident launcher would add ${megabytes('Pss')} MB PSS here, ${megabytes('Private_Dirty')} MB of it its own and unshared`);
  child.kill();
}

try {
  await main();
  await printResidentLauncher();
  console.log(skipped.length === 0 ? 'smoke test: passed' : `smoke test: passed, with ${skipped.length} checks SKIPPED because the screen is locked`);
} finally {
  const left = runningInstance();
  for (const reference of left === undefined ? [] : [left.server, left.shell]) {
    try {
      process.kill(-reference.pid, 'SIGKILL');
    } catch {
      // It has ended.
    }
  }
  fs.rmSync(workFolder, { recursive: true, force: true });
}
