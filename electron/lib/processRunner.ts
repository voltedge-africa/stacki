// The main process's child processes, and the only place their lifetime is decided (AGENTS.md §18).
//
// A run is a scoped effect: acquiring it spawns the program (on macOS and Linux in its own process group), and the
// finalizer stops the whole tree — SIGTERM, a bounded grace, then SIGKILL; `taskkill /T /F` on Windows — on success,
// failure, timeout, interruption, cancellation and quit alike. A run settles only once that has happened, so a caller
// may put a folder back the moment it does. Only a process spawned here is ever signalled, and only its own group.
//
// `stopAllProcesses` is the app-wide lifetime: `project:close` and quitting end every run that is under way, except a
// run that asked for a lifetime of its own (`lifetime: 'run'`), which only its own time limit and caller can end.
// Effects stay inside main: callers that speak Promise use `runProcessResult`, or `runToResult` for any effect.
import { spawn, type ChildProcess } from 'node:child_process';
import { Cause, Data, Effect, Exit, Schedule } from 'effect';

import { assert } from '../../shared/core/assert';
import { err, ok, type Result } from '../../shared/core/result';
import { stopProcessTree } from './nodeTools';

export const PROCESS_LIMITS = {
  /** How long a tree gets to end after SIGTERM before it is killed. */
  graceMs: 5_000,
  /** How long a killed tree gets to go. */
  killWaitMs: 3_000,
  /** How often the group is asked whether anything of it is left. */
  pollMs: 25,
  /** How long the output pipes may stay open after the program exited: a straggler holding them is stopped after it. */
  drainMs: 1_000,
  /** How long quitting waits for the trees before killing what is left. */
  quitWaitMs: 4_000,
  /** The most often one run is tried again. */
  retriesMax: 5,
} as const satisfies Record<string, number>;

export interface ProcessInput {
  readonly write: (text: string) => void;
}

export interface ProcessSpec {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly shell?: boolean;
  readonly windowsVerbatimArguments?: boolean;
  /** `open`: a pipe written through `onStart`. Otherwise the program reads nothing. */
  readonly input: 'open' | 'none';
  readonly timeoutMs: number;
  /**
   * The most of each output kept, the newest end. A bound is right here: this is what a program printed, not user
   * content, and only its end says why it failed.
   */
  readonly outputCharsMax: number;
  readonly onOutput?: (text: string, stream: 'stdout' | 'stderr') => void;
  readonly onStart?: (input: ProcessInput) => void;
  /** Tries again after a failure that was not a cancel. */
  readonly retry?: { readonly timesMax: number; readonly delayMs: number };
  /**
   * Who may end the run besides its time limit. `app` (the default): the caller, a closed project and a quit. `run`:
   * the caller alone, for work that carries on after its project is closed; quitting neither waits for it nor stops it.
   */
  readonly lifetime?: 'app' | 'run';
  /**
   * What happens to programs it leaves running. `stop` (the default): the whole tree is stopped however the run ends,
   * and pipes held after the exit are waited for only briefly. `keep`: for a program that may start a helper meant to
   * outlive it. The run settles when the pipes close, within its time limit, and what has let go of them by then is
   * left alone. A time limit, a cancel or an interruption still stops the tree.
   */
  readonly leftovers?: 'stop' | 'keep';
  /** How long a tree that is being stopped gets after SIGTERM before it is killed; 0 kills it at once. */
  readonly graceMs?: number;
}

export interface ProcessOutput {
  readonly stdout: string;
  readonly stderr: string;
  /** Both streams, as they arrived. */
  readonly output: string;
}

/** How the program itself ended. `exitCode` is undefined when a signal ended it. */
export interface ProgramExit {
  readonly exitCode: number | undefined;
}

/** The program could not be started at all. `code` is Node's (`ENOENT`, `EINVAL`), when it gave one. */
export class ProcessSpawnError extends Data.TaggedError('ProcessSpawnError')<{
  readonly command: string;
  readonly code: string | undefined;
  readonly message: string;
}> {}

/** The program ran and ended badly. `exitCode` is undefined when a signal ended it. */
export class ProcessExitError extends Data.TaggedError('ProcessExitError')<
  ProcessOutput & { readonly command: string; readonly exitCode: number | undefined }
> {}

export class ProcessTimeoutError extends Data.TaggedError('ProcessTimeoutError')<
  ProcessOutput & {
    readonly command: string;
    readonly timeoutMs: number;
    /** Set when the program itself had ended and only something it left behind held the pipes past the limit. */
    readonly exited: ProgramExit | undefined;
  }
> {}

/** Stopped on purpose: the caller's signal, a closed project or a quit. */
export class ProcessCancelledError extends Data.TaggedError('ProcessCancelledError')<ProcessOutput & { readonly command: string }> {}

export type ProcessError = ProcessSpawnError | ProcessExitError | ProcessTimeoutError | ProcessCancelledError;

interface Live {
  readonly child: ChildProcess;
  readonly released: Promise<void>;
}

// Every tree under way. Its size is what callers start, each of which bounds its own runs.
const live = new Set<Live>();
let lifetime = new AbortController();

/** The process trees running now. */
export function processesRunning(): number {
  return live.size;
}

/**
 * Stops every run under way (they end as cancelled) and resolves once their trees are gone. After `waitMs` whatever is
 * left is killed, so a quit never hangs on a program that will not end. Runs started later are not affected.
 */
export async function stopAllProcesses(options: { readonly waitMs: number } = { waitMs: PROCESS_LIMITS.quitWaitMs }): Promise<void> {
  const ending = lifetime;
  lifetime = new AbortController();
  // Taken before the abort: a run started after this call belongs to the new lifetime, so a late stop must not reach it.
  const stopping = [...live];
  const released = stopping.map((entry) => entry.released);
  ending.abort();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'late'>((resolve) => {
    timer = setTimeout(() => resolve('late'), options.waitMs);
  });
  const outcome = await Promise.race([Promise.all(released).then(() => 'gone' as const), late]);
  clearTimeout(timer);
  if (outcome === 'late') {
    for (const entry of stopping) {
      if (live.has(entry)) {
        signalTree(entry.child, 'SIGKILL');
      }
    }
  }
}

/** Kills every tree at once, without waiting: for `app.exit`, after which nothing would be left to do it. */
export function killAllProcessesNow(): void {
  for (const { child } of live) {
    signalTree(child, 'SIGKILL');
  }
}

/** Runs the program to its end. Interrupting the effect stops the tree too. */
export function runProcess(spec: ProcessSpec, options: { readonly signal?: AbortSignal } = {}): Effect.Effect<ProcessOutput, ProcessError> {
  assert(spec.timeoutMs > 0, 'runProcess: every run has a time limit');
  assert(spec.outputCharsMax > 0, 'runProcess: captured output is bounded');
  const retry = spec.retry;
  if (retry === undefined) {
    return runOnce(spec, options.signal);
  }
  assert(Number.isSafeInteger(retry.timesMax), 'runProcess: retries are counted');
  assert(retry.timesMax <= PROCESS_LIMITS.retriesMax, 'runProcess: retries are bounded');
  return Effect.retry(runOnce(spec, options.signal), {
    schedule: Schedule.spaced(retry.delayMs).pipe(Schedule.upTo({ times: retry.timesMax })),
    while: (error: ProcessError) => error._tag !== 'ProcessCancelledError',
  });
}

/** `runProcess` for Promise callers: an expected failure is a value, a defect (§9) still throws. */
export function runProcessResult(spec: ProcessSpec, options: { readonly signal?: AbortSignal } = {}): Promise<Result<ProcessOutput, ProcessError>> {
  return runToResult(runProcess(spec, options));
}

/** The Promise edge of an effect: its expected failure is a value, a defect (§9) still throws. */
export async function runToResult<Value, Failure>(effect: Effect.Effect<Value, Failure>): Promise<Result<Value, Failure>> {
  const exit = await Effect.runPromiseExit(effect);
  if (Exit.isSuccess(exit)) {
    return ok(exit.value);
  }
  const failure = Cause.findErrorOption(exit.cause);
  if (failure._tag === 'Some') {
    return err(failure.value);
  }
  throw Cause.squash(exit.cause);
}

/** The Promise edge for a caller that expects a throw: the failure becomes the error `toError` makes of it. */
export async function runOrThrow<Value, Failure>(effect: Effect.Effect<Value, Failure>, toError: (failure: Failure) => Error): Promise<Value> {
  const result = await runToResult(effect);
  if (result.ok) {
    return result.value;
  }
  throw toError(result.error);
}

/** A captured run that did not succeed, told as Node's `execFile` tells it, which the callers' classifiers read. */
export class ProcessCaptureFailure extends Data.TaggedError('ProcessCaptureFailure')<{
  /** The exit code; `ENOENT` and the like when it could not start; `ERR_CHILD_PROCESS_STDIO_MAXBUFFER` past `bytesMax`. */
  readonly code: number | string | undefined;
  /** It was stopped at its time limit. */
  readonly killed: boolean;
  /** Node's own words when the program could not be started. */
  readonly reason: string | undefined;
  readonly stdout: string;
  readonly stderr: string;
}> {}

/**
 * Runs a program for its output, kept whole up to `bytesMax` bytes of UTF-8 for each stream. As with `execFile`, a program that exited
 * cleanly has succeeded, though a helper it left behind held the output until the time limit.
 */
export const captureProcess = Effect.fnUntraced(function* (
  spec: Omit<ProcessSpec, 'onOutput' | 'outputCharsMax' | 'retry'>,
  bytesMax: number,
): Effect.fn.Return<{ readonly stdout: string; readonly stderr: string }, ProcessCaptureFailure> {
  const printed: Readonly<Record<'stdout' | 'stderr', { readonly chunks: string[]; bytes: number }>> = {
    stdout: { chunks: [], bytes: 0 },
    stderr: { chunks: [], bytes: 0 },
  };
  const overflow = new AbortController();
  const keep = (text: string, stream: 'stdout' | 'stderr'): void => {
    const kept = printed[stream];
    // The stream's decoder joins a character split between reads, so each piece's bytes are counted whole.
    kept.bytes += Buffer.byteLength(text, 'utf8');
    if (kept.bytes > bytesMax) {
      overflow.abort();
    } else {
      kept.chunks.push(text);
    }
  };
  // The runner's own copy is not read.
  const run = runProcess({ ...spec, outputCharsMax: 1, onOutput: keep }, { signal: overflow.signal });
  const failed = yield* run.pipe(Effect.match({ onSuccess: () => undefined, onFailure: (failure: ProcessError) => capturedFailure(failure) }));
  const streams = { stdout: printed.stdout.chunks.join(''), stderr: printed.stderr.chunks.join('') };
  if (failed === undefined) {
    return streams;
  }
  return yield* new ProcessCaptureFailure({ ...failed, ...streams });
});

// Absent when the program succeeded after all.
function capturedFailure(
  failure: ProcessError,
): { readonly code: number | string | undefined; readonly killed: boolean; readonly reason: string | undefined } | undefined {
  switch (failure._tag) {
    case 'ProcessSpawnError':
      return { code: failure.code, killed: false, reason: failure.message };
    case 'ProcessExitError':
      return { code: failure.exitCode, killed: false, reason: undefined };
    case 'ProcessTimeoutError':
      return failure.exited?.exitCode === 0 ? undefined : { code: failure.exited?.exitCode, killed: true, reason: undefined };
    case 'ProcessCancelledError':
      // A captured run is cancelled by nobody else: the cancel is its own, for too much output.
      return { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', killed: false, reason: undefined };
    default: {
      const exhaustive: never = failure;
      return exhaustive;
    }
  }
}

// What a run printed, the newest end of each stream.
class Capture {
  private stdout = '';
  private stderr = '';
  private output = '';

  constructor(private readonly charsMax: number) {}

  add(stream: 'stdout' | 'stderr', text: string): void {
    if (stream === 'stdout') {
      this.stdout = (this.stdout + text).slice(-this.charsMax);
    } else {
      this.stderr = (this.stderr + text).slice(-this.charsMax);
    }
    this.output = (this.output + text).slice(-this.charsMax);
  }

  read(): ProcessOutput {
    return { stdout: this.stdout, stderr: this.stderr, output: this.output };
  }
}

function runOnce(spec: ProcessSpec, signal: AbortSignal | undefined): Effect.Effect<ProcessOutput, ProcessError> {
  return Effect.suspend(() => {
    const capture = new Capture(spec.outputCharsMax);
    const app = spec.lifetime === 'run' ? [] : [lifetime.signal];
    const signals = signal === undefined ? app : [...app, signal];
    const cancelled = (): ProcessCancelledError => new ProcessCancelledError({ command: spec.command, ...capture.read() });
    if (signals.some((each) => each.aborted)) {
      return Effect.fail(cancelled()); // Cancelled before it began: nothing is started.
    }
    // Filled when the program ends, so a time limit reached afterwards can still say how it ended.
    let exited: ProgramExit | undefined;
    const noteExit = (exit: ProgramExit): void => {
      exited = exit;
    };
    const run = Effect.scoped(toEnd(spec, capture, noteExit)).pipe(
      Effect.timeoutOrElse({
        duration: spec.timeoutMs,
        orElse: () => Effect.fail(new ProcessTimeoutError({ command: spec.command, timeoutMs: spec.timeoutMs, exited, ...capture.read() })),
      }),
    );
    const stop = aborted(signals).pipe(Effect.flatMap(() => Effect.fail(cancelled())));
    // The loser is interrupted and its finalizer awaited, so a cancel settles only once the tree is gone.
    return Effect.raceFirst(run, stop);
  });
}

function aborted(signals: readonly AbortSignal[]): Effect.Effect<void> {
  return Effect.callback<void>((resume) => {
    const onAbort = (): void => resume(Effect.void);
    for (const signal of signals) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
    return Effect.sync(() => {
      for (const signal of signals) {
        signal.removeEventListener('abort', onAbort);
      }
    });
  });
}

interface Started {
  readonly child: ChildProcess;
  readonly entry: Live;
  readonly release: () => void;
  readonly ended: Promise<ProgramExit | ProcessSpawnError>;
  readonly closed: Promise<void>;
  /** Whether `close` has happened: the program ended and nothing holds its pipes. */
  readonly isClosed: () => boolean;
}

const toEnd = Effect.fnUntraced(function* (spec: ProcessSpec, capture: Capture, noteExit: (exit: ProgramExit) => void) {
  const stopping = { leftovers: spec.leftovers ?? 'stop', graceMs: spec.graceMs ?? PROCESS_LIMITS.graceMs } as const;
  const started = yield* Effect.acquireRelease(start(spec, capture), (running) => stop(running, stopping));
  const ended = yield* Effect.promise(() => started.ended);
  if (ended instanceof ProcessSpawnError) {
    return yield* ended;
  }
  noteExit(ended);
  // `close` follows once everything that inherited the pipes has ended. A run that stops its leftovers waits briefly and
  // lets the finalizer stop whatever holds them; one that keeps them waits, within the run's time limit.
  const closed = Effect.promise(() => started.closed);
  yield* spec.leftovers === 'keep' ? closed : closed.pipe(Effect.timeoutOrElse({ duration: PROCESS_LIMITS.drainMs, orElse: () => Effect.void }));
  if (ended.exitCode === 0) {
    return capture.read();
  }
  return yield* new ProcessExitError({ command: spec.command, exitCode: ended.exitCode, ...capture.read() });
});

function start(spec: ProcessSpec, capture: Capture): Effect.Effect<Started, ProcessSpawnError> {
  return Effect.try({
    try: () => startChild(spec, capture),
    catch: (error: unknown) => spawnError(spec.command, error),
  });
}

function startChild(spec: ProcessSpec, capture: Capture): Started {
  const child = spawn(spec.command, [...spec.args], {
    ...(spec.cwd === undefined ? {} : { cwd: spec.cwd }),
    env: { ...spec.env },
    shell: spec.shell ?? false,
    // Its own group, so the whole tree can be stopped. Windows has none: taskkill walks the tree instead.
    detached: process.platform !== 'win32',
    windowsHide: true,
    windowsVerbatimArguments: spec.windowsVerbatimArguments ?? false,
    stdio: [spec.input === 'open' ? 'pipe' : 'ignore', 'pipe', 'pipe'],
  });
  const keep = (stream: 'stdout' | 'stderr') => (text: string) => {
    capture.add(stream, text);
    spec.onOutput?.(text, stream);
  };
  child.stdout?.setEncoding('utf8').on('data', keep('stdout'));
  child.stderr?.setEncoding('utf8').on('data', keep('stderr'));
  // A program that ends before it reads what is written to it breaks the pipe; its exit says what happened.
  child.stdin?.on('error', () => undefined);
  const ended: Started['ended'] = new Promise((resolve) => {
    child.on('error', (error) => {
      // Without an id it never started; an `error` on a running one (a failed kill) is not its end.
      if (child.pid === undefined) {
        resolve(spawnError(spec.command, error));
      }
    });
    child.once('exit', (code) => resolve({ exitCode: code ?? undefined }));
  });
  let hasClosed = false;
  const closed = new Promise<void>((resolve) => {
    child.once('close', () => {
      hasClosed = true;
      resolve();
    });
  });
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const entry: Live = { child, released };
  if (child.pid !== undefined) {
    // A run with its own lifetime is not the app's to stop, count or wait for.
    if (spec.lifetime !== 'run') {
      live.add(entry);
    }
    spec.onStart?.({ write: (text) => child.stdin?.write(text) });
  }
  return { child, entry, release, ended, closed, isClosed: () => hasClosed };
}

function spawnError(command: string, error: unknown): ProcessSpawnError {
  const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' ? error.code : undefined;
  return new ProcessSpawnError({ command, code, message: error instanceof Error ? error.message : String(error) });
}

// The finalizer: asked, waited for, killed, waited for. Bounded at every step.
const stop = Effect.fnUntraced(function* (started: Started, stopping: { readonly leftovers: 'stop' | 'keep'; readonly graceMs: number }) {
  const { child } = started;
  if (child.pid !== undefined) {
    // Kept leftovers have let go of the pipes; before that, the run has not ended and the tree is stopped like any other.
    const keeps = stopping.leftovers === 'keep' && started.isClosed();
    if (!keeps && treeRuns(child)) {
      const asked = stopping.graceMs > 0 ? yield* askToEnd(child, stopping.graceMs) : ('running' as const);
      if (asked === 'running') {
        signalTree(child, 'SIGKILL');
        yield* gone(child, PROCESS_LIMITS.killWaitMs);
      }
    }
    // A program that left its group can still hold the pipes; they are dropped rather than waited for.
    child.stdout?.destroy();
    child.stderr?.destroy();
    live.delete(started.entry);
  }
  started.release();
});

function askToEnd(child: ChildProcess, graceMs: number) {
  signalTree(child, 'SIGTERM');
  return gone(child, graceMs);
}

const gone = Effect.fnUntraced(function* (child: ChildProcess, waitMs: number) {
  const asks = Math.ceil(waitMs / PROCESS_LIMITS.pollMs);
  for (let ask = 0; ask < asks; ask += 1) {
    if (!treeRuns(child)) {
      return 'gone' as const;
    }
    yield* Effect.sleep(PROCESS_LIMITS.pollMs);
  }
  return 'running' as const;
});

// Whether anything of the tree is left. The group outlives its leader, so it is asked, not the process; its id is not
// given to anyone else while a member remains. Windows can only ask about the process itself.
function treeRuns(child: ChildProcess): boolean {
  const processId = child.pid;
  if (processId === undefined) {
    return false;
  }
  if (process.platform === 'win32') {
    return child.exitCode === null && child.signalCode === null;
  }
  try {
    process.kill(-processId, 0);
    return true;
  } catch {
    return false;
  }
}

function signalTree(child: ChildProcess, signal: 'SIGTERM' | 'SIGKILL'): void {
  const processId = child.pid;
  if (processId === undefined) {
    return;
  }
  if (process.platform === 'win32') {
    stopProcessTree(child); // `taskkill /T /F`, for a process that has not ended.
    return;
  }
  try {
    process.kill(-processId, signal);
  } catch {
    /* the group is gone */
  }
}
