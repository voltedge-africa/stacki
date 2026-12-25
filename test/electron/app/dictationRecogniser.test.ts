// Goal: the server's speech recogniser costs nothing while nobody dictates. Its process is started by the first
// request and by nothing before it, one process serves every request, and it is gone a minute after the last one,
// never while a request waits; a request within the minute keeps it. A process that ends by itself, answers what is
// not an answer, or outlives a request's time bound fails what waited on it as a value, and the next request starts
// another. Another model than the one held gets a process of its own, so one process never holds two.
// Method: the real manager and the real way it forks a process (the build's `forkRecogniser`), over a stand-in
// program that knows no speech (fixtures/dictation/standInRecogniser.ts), with the clock in the suite's hands: time
// passes only when the suite says so, and whether the process is alive is asked of the system by its number. Nothing
// waits on a real clock.
import assert from 'node:assert/strict';
import { test, type TestContext } from 'vite-plus/test';
import {
  createSpeechRecogniser,
  forkRecogniser,
  RECOGNISER_IDLE_MS,
  type RecogniserClock,
  type SpeechRecogniser,
} from '#dist/electron/app/dictationRecogniser.js';
import { DICTATION_LIMITS } from '#dist/shared/properties/voice/dictationLimits.js';
import { repoPath } from '../../helpers/sources.ts';

const STAND_IN = repoPath('test/fixtures/dictation/standInRecogniser.ts');

/** A clock that moves when told to. */
function handClock() {
  let nowMs = 0;
  const timers = new Set<{ readonly atMs: number; readonly task: () => void }>();
  const clock: RecogniserClock = {
    setTimer: (task, delayMs) => {
      const timer = { atMs: nowMs + delayMs, task };
      timers.add(timer);
      return () => void timers.delete(timer);
    },
  };
  return {
    clock,
    /** Lets `ms` pass: every timer due by then runs, in order. */
    pass: (ms: number): void => {
      nowMs += ms;
      // Each pass runs one due timer and takes it out; a timer set meanwhile is looked at in a later pass.
      for (let due = [...timers].filter((timer) => timer.atMs <= nowMs).sort((left, right) => left.atMs - right.atMs)[0]; due !== undefined;) {
        timers.delete(due);
        due.task();
        due = [...timers].filter((timer) => timer.atMs <= nowMs).sort((left, right) => left.atMs - right.atMs)[0];
      }
    },
    waiting: () => timers.size,
  };
}

interface World {
  readonly recogniser: SpeechRecogniser;
  readonly pass: (ms: number) => void;
  /** The numbers of the processes started so far, oldest first. */
  readonly started: number[];
  /** Resolves once the process with that number has ended. */
  readonly ended: (pid: number) => Promise<void>;
}

function world(context: TestContext): World {
  const hand = handClock();
  const started: number[] = [];
  const exits = new Map<number, Promise<void>>();
  const recogniser = createSpeechRecogniser({
    start: () => {
      const process = forkRecogniser(STAND_IN);
      assert.ok(process.pid !== undefined, 'the stand-in started');
      started.push(process.pid);
      exits.set(process.pid, new Promise((resolve) => process.onExit(resolve)));
      return process;
    },
    modelRoot: () => repoPath('test/fixtures/dictation'),
    clock: hand.clock,
  });
  context.onTestFinished(() => recogniser.end());
  return {
    recogniser,
    pass: hand.pass,
    started,
    ended: (pid) => exits.get(pid) ?? Promise.reject(new Error(`no process ${String(pid)} was started`)),
  };
}

/** Whether the system still has a process of that number. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const window = (samples: number, first = 0.25): Float32Array => new Float32Array(samples).fill(first);

test('no process before the first request, one for every request after it, and none a minute after the last', async (context) => {
  const { recogniser, pass, started, ended } = world(context);
  // Nothing is started for a server that nobody dictates to, however long it runs.
  pass(10 * RECOGNISER_IDLE_MS);
  assert.deepEqual(started, []);
  assert.equal(recogniser.running(), false);

  assert.deepEqual(await recogniser.load('base'), { kind: 'loaded', loadMs: 7 });
  const [pid] = started;
  assert.ok(pid !== undefined && alive(pid));
  // The samples arrive as they were sent, as floats, and the answer is the process's own.
  assert.deepEqual(await recogniser.transcribe({ model: 'base', audio: window(1_600, 0.5), language: 'auto' }), {
    kind: 'transcribed',
    text: '1600 samples from 0.5',
    language: 'en',
    decodeMs: 3,
  });
  assert.deepEqual(await recogniser.load('base'), { kind: 'loaded', loadMs: 0 }, 'a model that is held is not loaded again');
  assert.deepEqual(started, [pid], 'one process for all of it');

  // A second short of the minute it is still there; a request then starts the minute over.
  pass(RECOGNISER_IDLE_MS - 1);
  assert.ok(recogniser.running() && alive(pid));
  assert.equal((await recogniser.transcribe({ model: 'base', audio: window(160), language: 'en' })).kind, 'transcribed');
  pass(RECOGNISER_IDLE_MS - 1);
  assert.ok(recogniser.running() && alive(pid), 'the minute is counted from the last request');

  pass(1);
  assert.equal(recogniser.running(), false);
  await ended(pid);
  assert.equal(alive(pid), false, 'the process is gone from the system');
  assert.deepEqual(started, [pid]);

  // The next request starts another, and loads the model for it without being asked to.
  assert.equal((await recogniser.transcribe({ model: 'base', audio: window(320), language: 'en' })).kind, 'transcribed');
  assert.equal(started.length, 2);
});

test('the minute does not run while a request waits', async (context) => {
  const { recogniser, pass, started } = world(context);
  await recogniser.load('base');
  // `fr` is the stand-in's decode that never ends: time passes under it, short of the decode's own bound.
  const stuck = recogniser.transcribe({ model: 'base', audio: window(160), language: 'fr' });
  pass(DICTATION_LIMITS.decodeMsMax - 1);
  const [pid] = started;
  assert.ok(pid !== undefined && alive(pid) && recogniser.running(), 'a process that is working is not ended for being idle');
  // At its bound the decode counts as stuck: the process is ended and the request is answered with a failure.
  pass(1);
  assert.deepEqual(await stuck, { kind: 'transcribeFailed', failure: 'failed', detail: 'the recogniser did not answer in time' });
  assert.equal(recogniser.running(), false);
});

test('a process that ends by itself fails what waited on it, and the next request starts another', async (context) => {
  const { recogniser, started, ended } = world(context);
  await recogniser.load('base');
  const [first] = started;
  assert.ok(first !== undefined);
  // `de` ends the stand-in without an answer, as a fault in the runtime would.
  const crashed = await recogniser.transcribe({ model: 'base', audio: window(160), language: 'de' });
  assert.deepEqual(crashed, { kind: 'transcribeFailed', failure: 'failed', detail: 'the recogniser ended' });
  await ended(first);
  assert.equal(recogniser.running(), false);

  assert.equal((await recogniser.transcribe({ model: 'base', audio: window(160), language: 'en' })).kind, 'transcribed');
  assert.equal(started.length, 2);
  assert.notEqual(started[1], first);
});

test('a process that answers what is not an answer is ended, and the request fails as a value', async (context) => {
  const { recogniser, started, ended } = world(context);
  const warned: unknown[][] = [];
  const realWarn = console.warn;
  console.warn = (...told: unknown[]) => void warned.push(told);
  context.onTestFinished(() => {
    console.warn = realWarn;
  });
  await recogniser.load('base');
  const [pid] = started;
  assert.ok(pid !== undefined);
  assert.deepEqual(await recogniser.transcribe({ model: 'base', audio: window(160), language: 'ja' }), {
    kind: 'transcribeFailed',
    failure: 'failed',
    detail: 'unreadable answer',
  });
  await ended(pid);
  assert.equal(warned.length, 1);
});

test('a model that does not load holds no process, and another model than the one held gets a process of its own', async (context) => {
  const { recogniser, started, ended } = world(context);
  assert.deepEqual(await recogniser.load('small'), { kind: 'loadFailed', failure: 'modelMissing', detail: 'no such model here' });
  const [failed] = started;
  assert.ok(failed !== undefined);
  await ended(failed);
  assert.equal(recogniser.running(), false, 'nothing is kept for a model that is not there');
  // A decode for it says the same, as an answer.
  assert.deepEqual(await recogniser.transcribe({ model: 'small', audio: window(160), language: 'en' }), {
    kind: 'transcribeFailed',
    failure: 'modelMissing',
    detail: 'no such model here',
  });

  await recogniser.load('base');
  const held = started.at(-1);
  assert.ok(held !== undefined);
  await recogniser.load('turbo');
  await ended(held);
  assert.notEqual(started.at(-1), held, 'the first model went with its process');
  assert.equal((await recogniser.transcribe({ model: 'turbo', audio: window(160), language: 'en' })).kind, 'transcribed');
});

test('two loads of one model asked together are one load', async (context) => {
  const { recogniser, started } = world(context);
  const [first, second] = await Promise.all([recogniser.load('base'), recogniser.load('base')]);
  assert.deepEqual(first, { kind: 'loaded', loadMs: 7 });
  assert.deepEqual(second, first);
  assert.equal(started.length, 1);
});

test('the voice detector needs no loaded model, is answered by the same process, and counts towards its minute', async (context) => {
  const { recogniser, pass, started } = world(context);
  const state = new Float32Array(256).fill(0.25);
  const detected = await recogniser.detect({ model: 'base', audio: window(1_024), state });
  assert.deepEqual(detected, { kind: 'detected', values: [0.5, 0.5], state: Array.from(state) });
  assert.equal((await recogniser.transcribe({ model: 'base', audio: window(160), language: 'en' })).kind, 'transcribed');
  assert.equal(started.length, 1);
  pass(RECOGNISER_IDLE_MS);
  assert.equal(recogniser.running(), false);
});
