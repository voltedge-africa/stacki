// One launch, from the click to the window, in the process that then ends.
//
// Why the launcher does not stay: a resident one is a second JavaScript runtime, about 28 MB of the 300 MB the whole app
// may use, to do three things that are covered without it. The server notices the window going, by its socket closing
// (`desktop/bridge/shellSession.ts`). The guard notices the server going (guard.mts). A second launch finds the server by
// its lock file.
//
// Until the hand-over is complete this process owns what it has started: a signal, or anything going wrong, stops the
// server and the window and gives the lock back.

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { lockFileIn } from '../bridge/instanceRecord.ts';
import { formatShellAddress, type LaunchRequest, type ServerReady } from '../bridge/launchProtocol.ts';
import { isRunning, referenceTo, stopProcessGroup, type ProcessReference } from '../bridge/processes.ts';
import { failure, success, type Result } from '../bridge/shellResult.ts';
import { fitBounds, readWindowState, type Rectangle, type WindowState } from '../bridge/windowState.ts';
import { clearCrashedInstance } from './afterServer.mts';
import { applyStagedUpdate } from './applyUpdate.mts';
import type { AppFolder } from '../bridge/appFolder.ts';
import { graphicsDriverVariables, readGraphicsFacts } from './graphicsDriver.mts';
import { startGuard } from './guard.mts';
import { handOff } from './handOff.mts';
import { removeStaleLock, tryTakeLock, updateLock } from './instanceLock.mts';
import { readScreens } from './screens.mts';
import { scriptEngineVariables } from './scriptEngine.mts';
import { hasStarted, READY_MS_MAX, startServer } from './serverProcess.mts';
import { inspectorPort, writeShellBundle } from './shellBundle.mts';
import { chooseShell, readShellFacts } from './shellChoice.mts';

const LOCK_POLL_MS = 50;
/** A server that does not answer may be on its way out: the person closed the window and started Webstudio again at once. */
const LEAVING_MS_MAX = 3_000;
/** What is left to wait for the list of screens once the server is ready. */
const SCREENS_EXTRA_MS_MAX = 300;

export type LaunchOutcome =
  /** The window is on its way, and the server and the window look after each other. */
  | { readonly kind: 'started'; readonly server: ProcessReference }
  /** Webstudio was already running and has the request. */
  | { readonly kind: 'handedOff' }
  /** The app folder now holds a new version, whose own launcher has to do the launch. */
  | { readonly kind: 'updated' }
  /** A signal ended the launch; what it had started has been stopped. */
  | { readonly kind: 'interrupted'; readonly exitCode: number }
  | { readonly kind: 'failed'; readonly reason: string };

const pause = (durationMs: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, durationMs));

/** Starts Webstudio, or gives the request to the one that runs. */
export async function launch(app: AppFolder, dataFolder: string, request: LaunchRequest): Promise<LaunchOutcome> {
  fs.mkdirSync(dataFolder, { recursive: true, mode: 0o700 });
  const lock = await takeLock(dataFolder, request);
  if (lock !== 'taken') {
    return lock;
  }
  // Only with the lock held: replacing the folder under a Webstudio that runs would pull its files away.
  if (applyStagedUpdate(app.folder) === 'applied') {
    fs.rmSync(lockFileIn(dataFolder), { force: true });
    return { kind: 'updated' };
  }
  return await start(app, dataFolder, request);
}

async function takeLock(dataFolder: string, request: LaunchRequest): Promise<'taken' | LaunchOutcome> {
  const deadlineMs = performance.now() + READY_MS_MAX;
  const launcher = referenceTo(process.pid);
  while (performance.now() < deadlineMs) {
    const attempt = tryTakeLock(dataFolder, { state: 'starting', launcher });
    switch (attempt.kind) {
      case 'taken':
        return 'taken';
      case 'starting':
        await pause(LOCK_POLL_MS);
        break;
      case 'running':
        if ((await handOff(attempt.record.origin, attempt.record.handOffToken, request)) === 'accepted') {
          return { kind: 'handedOff' };
        }
        // Not two servers on one data folder: the one that hangs is stopped, and its lock is stale on the next turn.
        if (!(await endsWithin(attempt.record.server, LEAVING_MS_MAX))) {
          await stopProcessGroup(attempt.record.server);
        }
        break;
      case 'stale':
        await clearCrashedInstance(attempt.record);
        removeStaleLock(dataFolder, attempt.text);
        break;
      default: {
        const exhaustive: never = attempt;
        return exhaustive;
      }
    }
  }
  return { kind: 'failed', reason: 'another launch of Webstudio has not finished' };
}

async function endsWithin(server: ProcessReference, durationMs: number): Promise<boolean> {
  const deadlineMs = performance.now() + durationMs;
  while (isRunning(server) && performance.now() < deadlineMs) {
    await pause(LOCK_POLL_MS);
  }
  return !isRunning(server);
}

async function start(app: AppFolder, dataFolder: string, request: LaunchRequest): Promise<LaunchOutcome> {
  const started: ProcessReference[] = [];
  let signaled: NodeJS.Signals | undefined = undefined;
  const signals = ['SIGTERM', 'SIGINT', 'SIGHUP'] as const;
  // Only notes it, and ends what the start is waiting for. The start itself then sees it and undoes everything: undone
  // from here, a window that was being started at that moment would be missed.
  const leave = (name: NodeJS.Signals): void => {
    signaled = name;
    void Promise.all(started.map(stopProcessGroup));
  };
  for (const name of signals) {
    process.on(name, leave);
  }
  let outcome: Result<ProcessReference, string> = failure('it was interrupted');
  try {
    outcome = await startBoth(app, dataFolder, request, {
      onStarted: (reference) => started.push(reference),
      isInterrupted: () => signaled !== undefined,
    });
  } finally {
    if (!outcome.ok || signaled !== undefined) {
      await Promise.all(started.map(stopProcessGroup));
      fs.rmSync(lockFileIn(dataFolder), { force: true });
    }
    for (const name of signals) {
      process.removeListener(name, leave);
    }
  }
  if (signaled !== undefined) {
    return { kind: 'interrupted', exitCode: 128 + os.constants.signals[signaled] };
  }
  return outcome.ok ? { kind: 'started', server: outcome.value } : { kind: 'failed', reason: outcome.error };
}

interface StartWatch {
  readonly onStarted: (reference: ProcessReference) => void;
  /** Asked after every wait: from then on nothing more is started. */
  readonly isInterrupted: () => boolean;
}

const INTERRUPTED = failure('it was interrupted');

async function startBoth(app: AppFolder, dataFolder: string, request: LaunchRequest, watch: StartWatch): Promise<Result<ProcessReference, string>> {
  const launcher = [...app.launcherCommand, `--app-folder=${app.folder}`, `--data-folder=${dataFolder}`];
  const guard = startGuard(launcher);
  const screens = readScreens();
  // The server keeps its settings where this launch keeps its lock: one data folder, named by the launcher, so two
  // copies side by side (a test's, a person's) never read each other's.
  const mark = randomBytes(16).toString('hex');
  const server = await startServer([...app.serverCommand, `--user-data=${dataFolder}`, `--app-folder=${app.folder}`], dataFolder, guard, mark);
  guard.destroy();
  if (!server.ok) {
    return failure(`the server did not start: ${server.error}`);
  }
  watch.onStarted(server.value.process);
  const ready = await server.value.ready;
  if (!ready.ok) {
    return ready;
  }
  const window = startingWindow(readWindowState(dataFolder), await Promise.race([screens, pause(SCREENS_EXTRA_MS_MAX).then(() => [])]));
  const port = await freePort();
  if (watch.isInterrupted()) {
    return INTERRUPTED;
  }
  const shell = await startShell(app, dataFolder, ready.value, { port, window });
  if (!shell.ok) {
    return failure(`the window did not start: ${shell.error}`);
  }
  watch.onStarted(shell.value);
  if (watch.isInterrupted()) {
    return INTERRUPTED;
  }
  const { origin } = new URL(ready.value.url);
  updateLock(dataFolder, { state: 'running', server: server.value.process, shell: shell.value, origin, handOffToken: ready.value.handOffToken, mark });
  server.value.input.end(formatShellAddress({ port, shell: shell.value, dataFolder, window, launcher }));
  if (request.kind !== 'focus' && (await handOff(origin, ready.value.handOffToken, request)) === 'silent') {
    // The app is up and can open it by hand, so this is a line in the log and not a failed launch.
    console.error('The server did not take what this launch was asked to open.');
  }
  return success(server.value.process);
}

/** The saved window on the screens there are now. */
function startingWindow(saved: WindowState, screens: readonly Rectangle[]): WindowState {
  return { ...saved, bounds: saved.bounds === undefined ? undefined : fitBounds(saved.bounds, screens) };
}

/**
 * A window on another computer's server (the settings file's `server`): nothing is started here but the window, which
 * shows the address it is given and ends when it is closed. That server's page is a browser's tab to it.
 */
export async function openRemoteWindow(app: AppFolder, dataFolder: string, url: string): Promise<LaunchOutcome> {
  fs.mkdirSync(path.join(dataFolder, 'logs'), { recursive: true, mode: 0o700 });
  const window = startingWindow(readWindowState(dataFolder), await Promise.race([readScreens(), pause(SCREENS_EXTRA_MS_MAX).then(() => [])]));
  const shell = await startShell(app, dataFolder, { url }, { port: await freePort(), window, owner: 'window' });
  return shell.ok ? { kind: 'handedOff' } : { kind: 'failed', reason: `the window did not start: ${shell.error}` };
}

async function startShell(
  app: AppFolder,
  dataFolder: string,
  ready: Pick<ServerReady, 'url'>,
  place: { readonly port: number; readonly window: WindowState; readonly owner?: 'window' },
): Promise<Result<ProcessReference, string>> {
  const inspectPort = inspectorPort(process.env);
  const bundleFolder = writeShellBundle(dataFolder, app.shellConfigFile, app.iconFile, {
    ...place,
    url: ready.url,
    version: app.version,
    inspector: inspectPort === undefined ? 'off' : 'on',
  });
  const shell = chooseShell(app.shellProgram, readShellFacts(app.shellProgram, process.env));
  const log = fs.openSync(path.join(dataFolder, 'logs', place.owner === 'window' ? 'shell-remote.log' : 'shell.log'), 'w', 0o600);
  fs.writeSync(log, `${shell.line}\n`);
  const child = spawn(shell.program, [`--path=${bundleFolder}`], {
    cwd: os.homedir(),
    detached: true,
    env: {
      ...process.env,
      // Only the driver that draws is loaded, where that can be known (graphicsDriver.mts).
      ...graphicsDriverVariables(readGraphicsFacts(), process.env),
      // The page's scripts run by the interpreter alone, which holds far less (scriptEngine.mts).
      ...scriptEngineVariables(process.platform, process.env),
      // WebKitGTK serves its inspector on this address when the page allows inspection. Loopback only, like the page.
      ...(inspectPort === undefined ? {} : { WEBKIT_INSPECTOR_HTTP_SERVER: `127.0.0.1:${String(inspectPort)}` }),
    },
    stdio: ['ignore', log, log],
  });
  fs.closeSync(log);
  const started = await hasStarted(child);
  child.unref();
  return started.ok ? success(referenceTo(started.value)) : started;
}

/** A port nobody listens on now. Neutralino cannot say which one it was given, so it is told. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => (typeof address === 'object' && address !== null ? resolve(address.port) : reject(new Error('no free port'))));
    });
  });
}
