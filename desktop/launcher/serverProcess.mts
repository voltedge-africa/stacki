// Starting the server and knowing when it can answer.
//
// The server outlives this process, so its output goes to a log file and not to a pipe of ours: with the reader gone, the
// server's next `console.log` would fail and take the server down. The ready line is read from that file as it grows.

import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Writable } from 'node:stream';
import { parseReadyLine, type ServerReady } from '../bridge/launchProtocol.ts';
import { referenceTo, SERVER_MARK_VARIABLE, type ProcessReference } from '../bridge/processes.ts';
import { allocatorVariables } from '../bridge/serverAllocator.ts';
import { failure, success, type Result } from '../bridge/shellResult.ts';

/** A healthy server is ready in a second or two. A loaded machine or a cold disk is slower, and still starts. */
export const READY_MS_MAX = 60_000;
const READY_POLL_MS = 10;
/** How much of the end of the log goes into the message about a server that did not start. */
const LOG_TAIL_LINES = 6;

// The runtime's own settings for the server, and for no process it starts: they are arguments, which nothing inherits.
// The server mostly waits on the disk and the network, so it trades peak speed for a smaller resident figure: compiled
// code that has not run lately is dropped and recompiled if wanted again, and the middle optimising compiler is off.
// Measured on the packaged app, project open and untouched 60 s: 139 to 140 MB without them, 127 to 129 MB with them,
// processor time 9 s to 11 to 13 s over that minute, and open-a-project inside the run to run spread (4.9 to 6.0 s).
// Not used: `--jitless` and `--lite-mode` take WebAssembly away, and the window can then not be reached; turning both
// optimising compilers off saves 9 MB on the start screen and takes three times the processor time.
export const SERVER_RUNTIME_FLAGS = ['--optimize-for-size', '--flush-baseline-code', '--no-maglev'] as const;

export interface StartedServer {
  readonly process: ProcessReference;
  /** Takes the shell's address, one line. */
  readonly input: Writable;
  readonly logFile: string;
  /** Settles when it is ready, or with what went wrong. */
  readonly ready: Promise<Result<ServerReady, string>>;
}

export function serverLogFile(dataFolder: string): string {
  return path.join(dataFolder, 'logs', 'server.log');
}

/** `mark` goes into the server's environment, for finding what it started should it crash (desktop/bridge/processes.ts). */
export async function startServer(
  command: readonly [string, ...string[]],
  dataFolder: string,
  guard: Writable,
  mark: string,
): Promise<Result<StartedServer, string>> {
  const logFile = serverLogFile(dataFolder);
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  // The last run's log is what explains a crash, so it is kept until the run after.
  if (fs.existsSync(logFile)) {
    fs.renameSync(logFile, `${logFile}.previous`);
  }
  const log = fs.openSync(logFile, 'a', 0o600);
  const [program, ...args] = command;
  // Entry 3 is the guard's pipe: the server holds it for as long as it lives, and has no other use for it (guard.mts).
  const child = spawn(program, [...SERVER_RUNTIME_FLAGS, ...args], {
    cwd: os.homedir(),
    detached: true,
    // The allocator's settings are read when the process starts, so they are given here (bridge/serverAllocator.ts).
    env: { ...process.env, ...allocatorVariables(process.platform, process.env), [SERVER_MARK_VARIABLE]: mark },
    stdio: ['pipe', log, log, guard],
    windowsHide: true,
  });
  fs.closeSync(log);
  const started = await hasStarted(child);
  if (!started.ok) {
    return started;
  }
  const input = child.stdin;
  if (input === null) {
    return failure('the server has no standard input');
  }
  // A server that ends early closes its input; its log, not this, says why.
  input.on('error', () => undefined);
  child.unref();
  return success({ process: referenceTo(started.value), input, logFile, ready: waitUntilReady(child, logFile) });
}

/** The pid of a program that was started, or why it could not be. */
export function hasStarted(child: ChildProcess): Promise<Result<number, string>> {
  return new Promise((resolve) => {
    child.once('error', (error) => resolve(failure(error.message)));
    child.once('spawn', () => resolve(child.pid === undefined ? failure('it has no process id') : success(child.pid)));
  });
}

async function waitUntilReady(child: ChildProcess, logFile: string): Promise<Result<ServerReady, string>> {
  const deadlineMs = performance.now() + READY_MS_MAX;
  const log = fs.openSync(logFile, 'r');
  const chunk = Buffer.alloc(64 * 1024);
  let unread = Buffer.alloc(0);
  try {
    while (performance.now() < deadlineMs) {
      const ended = child.exitCode !== null || child.signalCode !== null;
      const byteCount = fs.readSync(log, chunk);
      unread = Buffer.concat([unread, chunk.subarray(0, byteCount)]);
      const lines = unread.toString('utf8').split('\n');
      const ready = lines
        .slice(0, -1)
        .map(parseReadyLine)
        .find((line) => line !== undefined);
      if (ready !== undefined) {
        return success(ready);
      }
      // What follows the last line end may still be growing.
      unread = unread.subarray(unread.lastIndexOf('\n') + 1);
      if (ended && byteCount === 0) {
        return failure(`the server ended before it was ready\n${lastLines(logFile)}`);
      }
      if (byteCount === 0) {
        await new Promise((resolve) => setTimeout(resolve, READY_POLL_MS));
      }
    }
    return failure(`the server was not ready after ${READY_MS_MAX / 1000} seconds\n${lastLines(logFile)}`);
  } finally {
    fs.closeSync(log);
  }
}

function lastLines(logFile: string): string {
  return fs.readFileSync(logFile, 'utf8').trimEnd().split('\n').slice(-LOG_TAIL_LINES).join('\n');
}
