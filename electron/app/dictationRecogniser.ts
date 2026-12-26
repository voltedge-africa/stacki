// The server's speech recogniser: one process (dictationRecogniserChild.ts) that holds Whisper, started by the first request
// and ended a minute after the last, so that dictation costs the server nothing while nobody dictates (openspec
// browser-parity 7.1; the limits of docs/plans/thin-client.md are read at idle).
//
//   nothing ──first load──▶ a process, loading ──▶ loaded ──transcribe…──▶ loaded
//   loaded ──a minute with no request──▶ nothing
//   a process ──it ended by itself, or a request outlived its bound──▶ nothing, and what waited fails as a value
//
// Every failure is an answer (shared/properties/voice/serverRecogniser.ts): the page shows the same sentence it
// shows when its own worker fails that way. Another model than the one loaded gets a new process, which frees the
// first model: one process never holds two.
//
// The clock and the way a process is started are given, so a suite can run the minute out by hand over a process
// that is real.
import os from 'node:os';
import { assert } from '../../shared/core/assert';
import { DICTATION_LIMITS } from '../../shared/properties/voice/dictationLimits';
import type { DetectReply, LoadReply, RecogniserReply, TranscribeReply } from '../../shared/properties/voice/serverRecogniser';
import type { DictationLanguage, WhisperModelId } from '../../shared/properties/voice/whisperModels';
import type { WorkerFailure } from '../../shared/properties/voice/whisperWorkerProtocol';
import { nodeUtility } from '../host/node/utilityFork';
import { parseFromRecogniser, type ToRecogniser } from './dictationRecogniserProtocol';

/** How long the process outlives its last request: a pause between two sentences, not a coffee. */
export const RECOGNISER_IDLE_MS = 60_000;

/** The recogniser's process, as little of it as this needs. */
export interface RecogniserProcess {
  /** The process's number, for a log line and for a suite that looks whether it is gone. */
  readonly pid: number | undefined;
  readonly send: (message: ToRecogniser) => void;
  readonly onMessage: (listener: (message: unknown) => void) => void;
  /** Called once, when the process has ended, however it ended. */
  readonly onExit: (listener: () => void) => void;
  readonly kill: () => void;
}

export interface RecogniserClock {
  /** Calls `task` after `delayMs`; the result takes the call back. */
  readonly setTimer: (task: () => void, delayMs: number) => () => void;
}

export interface SpeechRecogniserOptions {
  readonly start: () => RecogniserProcess;
  /** The folder of every model, read at each load: the data folder is known before any model is there. */
  readonly modelRoot: () => string;
  readonly clock: RecogniserClock;
  readonly idleMs?: number;
}

export interface SpeechRecogniser {
  readonly load: (model: WhisperModelId) => Promise<LoadReply>;
  /** One window of audio, decoded by `model`, which is loaded first when it is not the one held. */
  readonly transcribe: (request: {
    readonly model: WhisperModelId;
    readonly audio: Float32Array;
    readonly language: DictationLanguage;
  }) => Promise<TranscribeReply>;
  /** The voice detector over whole windows of one session's audio; the model's folder holds it beside Whisper. */
  readonly detect: (request: { readonly model: WhisperModelId; readonly audio: Float32Array; readonly state: Float32Array }) => Promise<DetectReply>;
  /** Whether a process is alive now. */
  readonly running: () => boolean;
  /** Ends the process now: the server is stopping. */
  readonly end: () => void;
}

interface Running {
  readonly process: RecogniserProcess;
  model: WhisperModelId | undefined;
  loading: { readonly model: WhisperModelId; readonly done: Promise<LoadReply> } | undefined;
  /** What waits for an answer, by request number, with what it is told if none comes. Ends: answered, or the process ends. */
  readonly pending: Map<number, { readonly settle: (reply: RecogniserReply) => void; readonly kind: ToRecogniser['kind']; readonly cancelBound: () => void }>;
}

/** The threads the runtime may use: the page's own bound (dictationEngine.ts `workerThreads`), one core left for the rest. */
function threads(): number {
  return Math.max(1, Math.min(DICTATION_LIMITS.threadsMax, os.availableParallelism() - 1));
}

export function createSpeechRecogniser(options: SpeechRecogniserOptions): SpeechRecogniser {
  const idleMs = options.idleMs ?? RECOGNISER_IDLE_MS;
  let running: Running | undefined = undefined;
  let nextId = 0;
  let cancelIdle: () => void = () => undefined;

  const failed = (kind: ToRecogniser['kind'], failure: WorkerFailure, detail: string): RecogniserReply => ({ kind: `${kind}Failed` as const, failure, detail });

  /** Lets go of `gone` and fails what waited on it. Does nothing for a process already let go of. */
  const letGo = (gone: Running, failure: WorkerFailure, detail: string): void => {
    if (running === gone) {
      running = undefined;
      cancelIdle();
    }
    const waiting = [...gone.pending.values()];
    gone.pending.clear();
    for (const { settle, kind, cancelBound } of waiting) {
      cancelBound();
      settle(failed(kind, failure, detail));
    }
  };

  const end = (failure: WorkerFailure, detail: string): void => {
    const ending = running;
    if (ending !== undefined) {
      letGo(ending, failure, detail);
      ending.process.kill();
    }
  };

  /** Starts the minute over, when nothing is waited for; a request that arrives takes the timer back. */
  const rest = (): void => {
    cancelIdle();
    if (running !== undefined && running.pending.size === 0) {
      cancelIdle = options.clock.setTimer(() => end('failed', 'idle'), idleMs);
    }
  };

  const started = (): Running => {
    if (running !== undefined) {
      return running;
    }
    const process = options.start();
    const made: Running = { process, model: undefined, loading: undefined, pending: new Map() };
    process.onMessage((message) => {
      let parsed: ReturnType<typeof parseFromRecogniser>;
      try {
        parsed = parseFromRecogniser(message);
      } catch (error: unknown) {
        // Not an answer of ours: the process is not the recogniser this server was built with.
        console.warn('[recogniser] ended a process that answered what could not be read:', error instanceof Error ? error.message : String(error));
        letGo(made, 'failed', 'unreadable answer');
        process.kill();
        return;
      }
      const waiting = made.pending.get(parsed.requestId);
      if (waiting !== undefined) {
        made.pending.delete(parsed.requestId);
        waiting.cancelBound();
        waiting.settle(parsed.reply);
        if (running === made) {
          rest();
        }
      }
    });
    // Out of memory, a fault in the runtime, or killed from outside: everything waiting fails, and the next request starts another.
    process.onExit(() => letGo(made, 'failed', 'the recogniser ended'));
    running = made;
    return made;
  };

  /** Sends one request and resolves with its answer, or with a failure when the process ends or the bound passes first. */
  const ask = (target: Running, message: ToRecogniser, boundMs: number): Promise<RecogniserReply> => {
    cancelIdle();
    return new Promise((resolve) => {
      const cancelBound = options.clock.setTimer(() => {
        // Stuck: the process is ended, which fails this request and every other with it.
        if (running === target) {
          end('failed', 'the recogniser did not answer in time');
        } else {
          letGo(target, 'failed', 'the recogniser did not answer in time');
        }
      }, boundMs);
      target.pending.set(message.requestId, { settle: resolve, kind: message.kind, cancelBound });
      target.process.send(message);
    });
  };

  const requestId = (): number => {
    nextId = nextId >= Number.MAX_SAFE_INTEGER ? 0 : nextId + 1;
    return nextId;
  };

  const load = (model: WhisperModelId): Promise<LoadReply> => {
    if (running?.model === model && running.loading === undefined) {
      rest();
      return Promise.resolve({ kind: 'loaded', loadMs: 0 });
    }
    if (running?.loading?.model === model) {
      return running.loading.done;
    }
    if (running !== undefined && (running.model !== undefined || running.loading !== undefined)) {
      // Another model is held or on its way: a new process frees it.
      end('failed', 'another model was asked for');
    }
    const target = started();
    const done = ask(
      target,
      { kind: 'load', requestId: requestId(), modelRoot: options.modelRoot(), model, threads: threads() },
      DICTATION_LIMITS.modelLoadMsMax,
    ).then((reply): LoadReply => {
      assert(reply.kind === 'loaded' || reply.kind === 'loadFailed', 'dictationRecogniser: a load is answered as a load');
      target.loading = undefined;
      if (reply.kind === 'loaded') {
        target.model = model;
      } else if (running === target) {
        // A process that could not load holds nothing worth a minute.
        end('failed', 'the model did not load');
      }
      return reply;
    });
    target.loading = { model, done };
    return done;
  };

  return {
    load,
    transcribe: async ({ model, audio, language }) => {
      // A session may hold a silence longer than the minute, or name a model another page replaced: the model is loaded
      // again for it, and the page never has to know when this process comes and goes.
      // A model that is held is sent its window in this same turn: no minute may run out between a request and its send.
      if (running?.model !== model || running.loading !== undefined) {
        const ready = await load(model);
        if (ready.kind === 'loadFailed') {
          return { kind: 'transcribeFailed', failure: ready.failure, detail: ready.detail };
        }
      }
      const target = running;
      if (target === undefined || target.model !== model) {
        // Ended, or given another model, between the load's answer and this line: the page asks again.
        return { kind: 'transcribeFailed', failure: 'failed', detail: 'the recogniser was replaced' };
      }
      const reply = await ask(target, { kind: 'transcribe', requestId: requestId(), audio, language }, DICTATION_LIMITS.decodeMsMax);
      assert(reply.kind === 'transcribed' || reply.kind === 'transcribeFailed', 'dictationRecogniser: a transcribe is answered as one');
      return reply;
    },
    detect: async ({ model, audio, state }) => {
      const message = { kind: 'detect', requestId: requestId(), modelRoot: options.modelRoot(), model, audio, state } as const;
      // The first call loads the detector, so it is given the time a load is.
      const reply = await ask(started(), message, DICTATION_LIMITS.modelLoadMsMax);
      assert(reply.kind === 'detected' || reply.kind === 'detectFailed', 'dictationRecogniser: a detect is answered as one');
      return reply;
    },
    running: () => running !== undefined,
    end: () => end('failed', 'the server is stopping'),
  };
}

/** The real process: the built child, forked as the server's other helpers are (host/node/utilityFork.ts). */
export function forkRecogniser(module: string): RecogniserProcess {
  const child = nodeUtility.fork(module, [], { serviceName: 'Webstudio Dictation', stdio: 'inherit' });
  return {
    pid: child.pid,
    send: (message) => child.postMessage(message),
    onMessage: (listener) => void child.on('message', listener),
    onExit: (listener) => void child.once('exit', () => listener()),
    kill: () => void child.kill(),
  };
}

/** A clock on the system's timers. The timer does not keep the server alive by itself. */
export const systemRecogniserClock: RecogniserClock = {
  setTimer: (task, delayMs) => {
    const timer = setTimeout(task, delayMs);
    timer.unref();
    return () => clearTimeout(timer);
  },
};
