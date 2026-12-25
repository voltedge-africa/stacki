// Goal: after a dictation session the page holds nothing of it: the microphone is closed as the session ends, and after
// the idle bound both workers are ended and their models with them, also when the session was given up while a model
// was still loading or a decode was still out.
// Method: the real session and worker hosts from the page's source, over stand-in workers that answer when the test
// says, and a stand-in microphone. The clock is Vitest's. "The model is gone" is read from what the hosts say of
// themselves, and from the collector: the object standing for the worker, which holds the model, can be collected.
// What a real model gives back is a person's run with a real microphone; this suite proves only that nothing holds it.
import assert from 'node:assert/strict';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { onTestFinished, test, vi } from 'vite-plus/test';
import { DICTATION_LIMITS } from '#dist/shared/properties/voice/dictationLimits.js';
import { WHISPER_MODEL_DEFAULT } from '#dist/shared/properties/voice/whisperModels.js';
import type * as EngineModule from '../../../src/features/ai/voice/whisperEngine.ts';
import loadRendererModule from '../../helpers/rendererModule.ts';

const loaded = loadRendererModule('src/features/ai/voice/whisperEngine.ts');
const isModule = (value: unknown): value is typeof EngineModule => typeof value === 'object' && value !== null && 'createWorkerHost' in value;
assert.ok(isModule(loaded));
const { createVadHost, createWhisperRecognition, createWorkerHost } = loaded;

/** Workers that record whether they were ended, and say they loaded when the test says so. */
function standInWorkers() {
  // Weakly: the suite itself must not be what keeps a worker reachable.
  const made: { ended: boolean; answer: (data: unknown) => void; readonly held: WeakRef<object> }[] = [];
  const create = (): EngineModule.HostedWorker => {
    let heard: (event: MessageEvent) => void = () => undefined;
    const worker: EngineModule.HostedWorker = {
      addEventListener: (type: string, listener: EventListenerOrEventListenerObject) => {
        if (type === 'message' && typeof listener === 'function') {
          heard = listener;
        }
      },
      postMessage: () => undefined,
      terminate: () => {
        record.ended = true;
      },
    };
    const record = { ended: false, answer: (data: unknown) => heard(new MessageEvent('message', { data })), held: new WeakRef<object>(worker) };
    made.push(record);
    return worker;
  };
  return { made, create, live: () => made.filter((each) => !each.ended).length };
}

function session() {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const words = standInWorkers();
  const detector = standInWorkers();
  const microphone = { open: 0 };
  const host = createWorkerHost(words.create);
  const vad = createVadHost(detector.create);
  const recognition = createWhisperRecognition({
    host,
    vad,
    store: {
      snapshot: () => ({ model: WHISPER_MODEL_DEFAULT, language: 'en', engine: { kind: 'ready' }, status: undefined, words: { vocabulary: [], snippets: [] } }),
      subscribe: () => () => undefined,
      refresh: async () => undefined,
      download: async () => ({ kind: 'failed', failure: 'cancelled' }),
      cancel: async () => undefined,
      remove: async () => undefined,
      dispatch: () => undefined,
      setModel: () => undefined,
      setLanguage: () => undefined,
      setWords: () => undefined,
    },
    listen: async () => {
      microphone.open += 1;
      return {
        ok: true,
        value: () => {
          microphone.open -= 1;
        },
      };
    },
    nowMs: () => Date.now(),
  });
  const modelsLoaded = (): void => {
    words.made[0]?.answer({ kind: 'loaded', device: 'wasm', loadMs: 1 });
    detector.made[0]?.answer({ kind: 'loaded' });
  };
  return { recognition, host, vad, words, detector, microphone, modelsLoaded };
}

const turns = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);
const idle = (): Promise<unknown> => vi.advanceTimersByTimeAsync(DICTATION_LIMITS.workerIdleMs);

test('a finished session closes the microphone at once and ends both workers after the idle bound', async () => {
  const { recognition, words, detector, microphone, modelsLoaded } = session();
  recognition.start();
  await turns();
  modelsLoaded();
  await turns();
  assert.deepEqual([microphone.open, words.live(), detector.live()], [1, 1, 1]);
  recognition.stop();
  await turns();
  assert.equal(microphone.open, 0, 'the microphone closes with the session');
  await idle();
  assert.deepEqual([words.live(), detector.live()], [0, 0]);
});

test('a session given up while its models load lets the workers go once they have loaded', async () => {
  const { recognition, words, detector, microphone, modelsLoaded } = session();
  recognition.start();
  await turns();
  recognition.abort();
  assert.equal(microphone.open, 0);
  // Still loading when the idle bound passes: a slow disk, or the first run of a model.
  await idle();
  modelsLoaded();
  await turns();
  await idle();
  assert.deepEqual([words.live(), detector.live()], [0, 0]);
});

const isCollector = (value: unknown): value is () => void => typeof value === 'function';

/** Whether anything still holds the object, asked of the collector after the turn that made the weak reference. */
async function reachable(held: WeakRef<object> | undefined): Promise<boolean> {
  assert.ok(held);
  vi.useRealTimers();
  await new Promise((resolve) => setImmediate(resolve));
  setFlagsFromString('--expose-gc');
  const collect: unknown = runInNewContext('gc');
  assert.ok(isCollector(collect));
  collect();
  return held.deref() !== undefined;
}

test('once the idle bound has passed, the hosts hold no worker and say they hold no model', async () => {
  const { recognition, host, vad, words, detector, modelsLoaded } = session();
  recognition.start();
  await turns();
  modelsLoaded();
  await turns();
  assert.equal(host.isWarm(WHISPER_MODEL_DEFAULT), true);
  recognition.stop();
  await turns();
  await idle();
  assert.equal(host.isWarm(WHISPER_MODEL_DEFAULT), false);
  assert.deepEqual(await host.transcribe(new Float32Array(16), 'en'), { ok: false, error: 'modelMissing' });
  assert.deepEqual(vad.windows(), { values: [], windowBase: 0 });
  assert.equal(await reachable(words.made[0]?.held), false, 'the speech worker, and its model with it, can be collected');
  assert.equal(await reachable(detector.made[0]?.held), false, 'and so can the detector');
  // The next session starts from nothing: a fresh worker, which has to load again.
  void host.load(WHISPER_MODEL_DEFAULT);
  assert.equal(words.made.length, 2);
});
