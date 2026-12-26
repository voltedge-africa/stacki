// Goal: the page's dictation takes the server's recogniser or its own worker per session and never both at once; it
// asks what the page and the server can do once, when the first session starts and not before; it measures each way
// as it is used and keeps the measures, so the next session is chosen by them; a way that fails for its own reasons
// is left for the other in the same session, while a model that is not on the disk fails once, either way. The
// server's recogniser, seen as a worker, sends a window's samples as they are and turns every way a request can end
// into the failure the engine has a sentence for. The voice detector is the one of the session's way: the page's own,
// or the server's, which is sent whole windows one call at a time with the state the call before left.
// Method: the real hosts from the page's source over stand-ins the suite holds: two recording hosts for the choice,
// and a stand-in `fetch` for the server's routes. The clock is the suite's.
/* eslint-disable webstudio/no-null -- the browser answers null for no graphics adapter and for an absent storage entry, and its stand-ins here must too. */
import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { err, ok, type Result } from '#dist/shared/core/result.js';
import type { EngineFailure } from '#dist/shared/properties/voice/dictationEngine.js';
import type { RecogniserFacts } from '#dist/shared/properties/voice/serverRecogniser.js';
import type * as ServerRecogniserModule from '../../../src/features/ai/voice/serverRecogniser.ts';
import type { Transcript, VadHost, WhisperHost } from '../../../src/features/ai/voice/whisperEngine.ts';
import loadRendererModule from '../../helpers/rendererModule.ts';
import { waitFor } from '../../helpers/waitFor.mts';

const loaded = loadRendererModule('src/features/ai/voice/serverRecogniser.ts');
const isModule = (value: unknown): value is typeof ServerRecogniserModule => typeof value === 'object' && value !== null && 'createChosenHost' in value;
assert.ok(isModule(loaded));
const { createChosenHost, createServerDetector, createServerHost, detectorFor, recogniserFacts, storedMeasures } = loaded;

/** A host that records what it is asked and answers what the test set. */
function standInHost(name: string, log: string[]) {
  const state: { load: Result<void, EngineFailure>; decodeMs: number; warm: string | undefined; loadTakesMs: number } = {
    load: ok(undefined),
    decodeMs: 400,
    warm: undefined,
    loadTakesMs: 0,
  };
  let clock: { nowMs: number } | undefined;
  const host: WhisperHost = {
    isWarm: (model) => state.warm === model,
    load: async (model) => {
      log.push(`${name}:load:${model}`);
      if (clock !== undefined) {
        clock.nowMs += state.loadTakesMs;
      }
      state.warm = state.load.ok ? model : undefined;
      return state.load;
    },
    transcribe: async (audio): Promise<Result<Transcript, EngineFailure>> => {
      log.push(`${name}:transcribe:${String(audio.length)}`);
      return ok({ text: `from the ${name}`, language: 'en', decodeMs: state.decodeMs });
    },
    release: () => {
      log.push(`${name}:release`);
    },
  };
  return { host, state, on: (given: { nowMs: number }) => void (clock = given) };
}

function world(facts: Pick<RecogniserFacts, 'server' | 'graphics'>, kept: RecogniserFacts['measured'] = {}) {
  const log: string[] = [];
  const clock = { nowMs: 0 };
  const page = standInHost('page', log);
  const server = standInHost('server', log);
  page.on(clock);
  server.on(clock);
  const written: RecogniserFacts['measured'][] = [];
  let asked = 0;
  const host = createChosenHost({
    page: page.host,
    server: server.host,
    facts: async () => {
      asked += 1;
      return facts;
    },
    measures: { read: () => kept, write: (measured) => written.push(measured) },
    nowMs: () => clock.nowMs,
  });
  return { host, log, page, server, written, factsAsked: () => asked };
}

/** Four seconds of audio: the length a real-time factor is measured against at least. */
const PHRASE = new Float32Array(4 * 16_000);

test('nothing is asked or started before a session, and the facts are asked once', async () => {
  const { host, log, factsAsked } = world({ server: 'offered', graphics: 'absent' });
  assert.equal(factsAsked(), 0);
  assert.equal(host.isWarm('base'), false);
  assert.deepEqual(await host.transcribe(PHRASE, 'en'), err('modelMissing'), 'a decode before any load is refused here, and reaches nobody');
  assert.deepEqual(log, []);
  await host.load('base');
  host.release();
  await host.load('base');
  assert.equal(factsAsked(), 1);
});

test('a page without a graphics adapter takes the server, and the words come from there alone', async () => {
  const { host, log, written, server } = world({ server: 'offered', graphics: 'absent' });
  server.state.loadTakesMs = 1_100;
  assert.deepEqual(await host.load('base'), ok(undefined));
  assert.equal(host.isWarm('base'), true);
  const heard = await host.transcribe(PHRASE, 'auto');
  assert.ok(heard.ok && heard.value.text === 'from the server');
  assert.deepEqual(log, ['server:load:base', 'server:transcribe:64000'], 'the page’s worker was never started');
  // Measured as it was used: the load on this clock, the decode against the audio's length.
  assert.deepEqual(written.at(-1), { server: { loadMs: 1_100, realTimeFactor: 0.1 } });
  host.release();
  assert.deepEqual(log.slice(2), ['page:release', 'server:release']);
});

test('a page with a graphics adapter keeps its own way, and one with no server never asks one', async () => {
  const graphics = world({ server: 'offered', graphics: 'present' });
  await graphics.host.load('turbo');
  await graphics.host.transcribe(PHRASE, 'en');
  assert.deepEqual(graphics.log, ['page:load:turbo', 'page:transcribe:64000']);

  const alone = world({ server: 'absent', graphics: 'absent' }, { page: { loadMs: 43_000, realTimeFactor: 3 } });
  await alone.host.load('base');
  assert.deepEqual(alone.log, ['page:load:base'], 'slow as it measured, it is the only way there is');
});

test('the next session follows what the last ones measured', async () => {
  // This browser measured its own way before: 43 s to load. It has an adapter, and is still sent to the server.
  const slow = world({ server: 'offered', graphics: 'present' }, { page: { loadMs: 43_000, realTimeFactor: 3.2 } });
  await slow.host.load('base');
  assert.deepEqual(slow.log, ['server:load:base']);

  // A page that takes its own way and finds it slow takes the server from the session after.
  const learning = world({ server: 'offered', graphics: 'present' });
  learning.page.state.loadTakesMs = 2_000;
  learning.page.state.decodeMs = 12_000;
  await learning.host.load('base');
  await learning.host.transcribe(PHRASE, 'en');
  assert.deepEqual(learning.written.at(-1), { page: { loadMs: 2_000, realTimeFactor: 3 } });
  learning.host.release();
  // The worker's idle bound passed: the model is no longer held, so the session chooses again.
  learning.page.state.warm = undefined;
  await learning.host.load('base');
  assert.deepEqual(learning.log.at(-1), 'server:load:base');

  // A way that still holds the model is kept for the next session: nothing is loaded twice.
  const warm = world({ server: 'offered', graphics: 'present' }, { server: { loadMs: 900, realTimeFactor: 0.1 } });
  await warm.host.load('base');
  warm.host.release();
  await warm.host.load('base');
  assert.deepEqual(warm.log, ['server:load:base', 'page:release', 'server:release', 'server:load:base']);
});

test('one slow decode on a busy computer does not decide alone: the measure moves halfway', async () => {
  const { host, written, server } = world({ server: 'offered', graphics: 'absent' });
  await host.load('base');
  server.state.decodeMs = 400;
  await host.transcribe(PHRASE, 'en');
  server.state.decodeMs = 2_000;
  await host.transcribe(PHRASE, 'en');
  assert.deepEqual(written.at(-1)?.server?.realTimeFactor, (0.1 + 0.5) / 2);
});

test('a way that fails for its own reasons is left for the other in the same session, and not tried again', async () => {
  const { host, log, server, written } = world({ server: 'offered', graphics: 'absent' });
  const warned: unknown[][] = [];
  const realWarn = console.warn;
  console.warn = (...told: unknown[]) => void warned.push(told);
  try {
    server.state.load = err('backendUnavailable');
    assert.deepEqual(await host.load('base'), ok(undefined), 'the session goes on, in the page');
    assert.deepEqual(log, ['server:load:base', 'page:load:base']);
    const heard = await host.transcribe(PHRASE, 'en');
    assert.ok(heard.ok && heard.value.text === 'from the page');
    host.release();
    // The server works again, but this page does not try it again: it failed here once.
    server.state.load = ok(undefined);
    await host.load('base');
    assert.equal(log.filter((entry) => entry === 'server:load:base').length, 1);
    assert.equal(warned.length, 1, 'said once, in the log');
    assert.equal(
      written.some((measured) => measured.server !== undefined),
      false,
      'a load that failed at once measured nothing',
    );
  } finally {
    console.warn = realWarn;
  }
});

test('a load that ran out of time is measured, so nobody is put through it twice', async () => {
  const { host, log, page, written } = world({ server: 'offered', graphics: 'present' });
  const realWarn = console.warn;
  console.warn = () => undefined;
  try {
    page.state.load = err('engineStuck');
    page.state.loadTakesMs = 90_000;
    assert.deepEqual(await host.load('base'), ok(undefined));
    assert.deepEqual(log, ['page:load:base', 'server:load:base']);
    assert.deepEqual(written.find((measured) => measured.page !== undefined)?.page, { loadMs: 90_000, realTimeFactor: 0 });
  } finally {
    console.warn = realWarn;
  }
});

test('a model that is not on the disk fails once: the other way reads the same disk', async () => {
  const { host, log, server } = world({ server: 'offered', graphics: 'absent' });
  server.state.load = err('modelMissing');
  assert.deepEqual(await host.load('base'), err('modelMissing'));
  assert.deepEqual(log, ['server:load:base']);
  // And when both ways are broken, the failure is the last one's, said once.
  const both = world({ server: 'offered', graphics: 'absent' });
  const realWarn = console.warn;
  console.warn = () => undefined;
  try {
    both.server.state.load = err('engineCrashed');
    both.page.state.load = err('backendUnavailable');
    assert.deepEqual(await both.host.load('base'), err('backendUnavailable'));
    assert.deepEqual(await both.host.load('base'), err('backendUnavailable'));
    assert.deepEqual(both.log, ['server:load:base', 'page:load:base', 'page:load:base']);
  } finally {
    console.warn = realWarn;
  }
});

/** A stand-in for the server's routes: records each request and answers what the test set for its path. */
function standInServer(answers: Readonly<Record<string, () => Promise<Response> | Response>>) {
  const requests: { readonly address: string; readonly method: string; readonly body: number[] | undefined }[] = [];
  const send: ServerRecogniserModule.RecogniserFetch = async (address, init) => {
    requests.push({ address, method: init.method, body: init.body === undefined ? undefined : [...new Float32Array(init.body.buffer)] });
    const answer = answers[address.split('?')[0] ?? ''];
    assert.ok(answer !== undefined, `the stand-in has an answer for ${address}`);
    return answer();
  };
  return { send, requests };
}

const json = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status });

test('the server’s recogniser, as a worker: a window is sent as its samples and answered as words', async () => {
  const { send, requests } = standInServer({
    '/dictation/load': () => json({ kind: 'loaded', loadMs: 1_050 }),
    '/dictation/transcribe': () => json({ kind: 'transcribed', text: 'Hyvää päivää.', language: 'fi', decodeMs: 1_700 }),
  });
  const host = createServerHost(send);
  assert.equal(host.isWarm('small'), false);
  assert.deepEqual(await host.transcribe(new Float32Array(8), 'en'), err('modelMissing'), 'a decode before a load asks nobody');
  assert.deepEqual(await host.load('small'), ok(undefined));
  assert.equal(host.isWarm('small'), true);
  assert.equal(host.isWarm('base'), false);
  // A window that is a view of a larger buffer: only its own samples are sent.
  const larger = new Float32Array([9, 0.5, -0.5, 0.25, 9]);
  assert.deepEqual(await host.transcribe(larger.subarray(1, 4), 'auto'), ok({ text: 'Hyvää päivää.', language: 'fi', decodeMs: 1_700 }));
  assert.deepEqual(requests, [
    { address: '/dictation/load?model=small', method: 'POST', body: undefined },
    { address: '/dictation/transcribe?model=small&language=auto', method: 'POST', body: [0.5, -0.5, 0.25] },
  ]);
});

test('every way a request can end is a failure the engine has a sentence for', async () => {
  const cases: readonly (readonly [string, () => Promise<Response> | Response, EngineFailure])[] = [
    ['the server says the model is missing', () => json({ kind: 'loadFailed', failure: 'modelMissing', detail: '' }), 'modelMissing'],
    ['the process ran out of memory', () => json({ kind: 'loadFailed', failure: 'outOfMemory', detail: '' }), 'engineCrashed'],
    ['this server recognises nothing', () => new Response(undefined, { status: 501 }), 'backendUnavailable'],
    ['the server is gone', () => Promise.reject(new TypeError('Failed to fetch')), 'engineCrashed'],
  ];
  for (const [what, answer, failure] of cases) {
    const host = createServerHost(standInServer({ '/dictation/load': answer }).send);
    assert.deepEqual(await host.load('base'), err(failure), what);
    assert.equal(host.isWarm('base'), false, what);
  }
  // An answer that is not one of ours is a programmer's error on one side or the other: it throws, loudly.
  const wrong = createServerHost(standInServer({ '/dictation/load': () => json({ kind: 'sang' }) }).send);
  await assert.rejects(wrong.load('base'), /Expected a recogniser reply/);
  // A decode that fails says so; the model stays loaded for the next window.
  const host = createServerHost(
    standInServer({
      '/dictation/load': () => json({ kind: 'loaded', loadMs: 1 }),
      '/dictation/transcribe': () => json({ kind: 'transcribeFailed', failure: 'failed', detail: 'the recogniser ended' }),
    }).send,
  );
  await host.load('base');
  assert.deepEqual(await host.transcribe(new Float32Array(8), 'en'), err('engineCrashed'));
  assert.equal(host.isWarm('base'), true);
});

test('what the page and its server can do is found by asking them, and a page with no server asks nothing', async () => {
  const offering = standInServer({ '/dictation': () => new Response(undefined, { status: 204 }) });
  const adapter = { gpu: { requestAdapter: async () => ({ name: 'an adapter' }) } };
  assert.deepEqual(await recogniserFacts({ served: true, fetch: offering.send, navigator: adapter }), { server: 'offered', graphics: 'present' });
  assert.deepEqual(
    offering.requests.map((request) => `${request.method} ${request.address}`),
    ['GET /dictation'],
  );

  const refusing = standInServer({ '/dictation': () => new Response(undefined, { status: 501 }) });
  // A browser that offers WebGPU and has no adapter it trusts, one whose question throws, and one without WebGPU.
  for (const navigator of [{ gpu: { requestAdapter: async () => null } }, { gpu: { requestAdapter: () => Promise.reject(new Error('no')) } }, {}]) {
    assert.deepEqual(await recogniserFacts({ served: true, fetch: refusing.send, navigator }), { server: 'absent', graphics: 'absent' });
  }
  const gone = standInServer({ '/dictation': () => Promise.reject(new TypeError('Failed to fetch')) });
  assert.deepEqual(await recogniserFacts({ served: true, fetch: gone.send, navigator: {} }), { server: 'absent', graphics: 'absent' });

  const electron = standInServer({});
  assert.deepEqual(await recogniserFacts({ served: false, fetch: electron.send, navigator: adapter }), { server: 'absent', graphics: 'present' });
  assert.deepEqual(electron.requests, []);
});

test('measures are kept in the browser’s own storage, and a browser that keeps nothing measures again', () => {
  const kept = new Map<string, string>();
  const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) };
  const measures = storedMeasures(() => storage);
  assert.deepEqual(measures.read(), {});
  measures.write({ server: { loadMs: 1_000, realTimeFactor: 0.4 } });
  assert.deepEqual(storedMeasures(() => storage).read(), { server: { loadMs: 1_000, realTimeFactor: 0.4 } });
  kept.set('webstudio.dictation.recogniser', 'not json');
  assert.deepEqual(measures.read(), {});
  const none = storedMeasures(() => {
    throw new DOMException('no storage here', 'SecurityError');
  });
  assert.deepEqual(none.read(), {});
  none.write({ page: { loadMs: 1, realTimeFactor: 1 } });
});

/** A detector that records whether it was loaded. */
function standInDetector(log: string[], name: string): VadHost {
  return {
    load: async (model) => {
      log.push(`${name}:load:${model}`);
      return 'ready';
    },
    reset: () => undefined,
    push: () => undefined,
    windows: () => ({ values: [], windowBase: 0 }),
    forget: () => undefined,
    release: () => undefined,
  };
}

const detectorsOf = (log: string[]): { readonly page: VadHost; readonly server: VadHost } => ({
  page: standInDetector(log, 'page detector'),
  server: standInDetector(log, 'server detector'),
});

test('the detector loaded is the one of the way the session is recognised', async () => {
  const onServer = world({ server: 'offered', graphics: 'absent' });
  const serverDetector = detectorFor(onServer.host, detectorsOf(onServer.log));
  // The engine starts both loads in the same turn (whisperEngine.ts): the detector waits for the choice, not the load.
  const [loadedOnServer, heardOnServer] = await Promise.all([onServer.host.load('base'), serverDetector.load('base')]);
  assert.equal(loadedOnServer.ok, true);
  assert.equal(heardOnServer, 'ready');
  assert.deepEqual([...onServer.log].sort(), ['server detector:load:base', 'server:load:base']);

  const onPage = world({ server: 'offered', graphics: 'present' });
  const pageDetector = detectorFor(onPage.host, detectorsOf(onPage.log));
  const [loadedOnPage, heardOnPage] = await Promise.all([onPage.host.load('base'), pageDetector.load('base')]);
  assert.equal(loadedOnPage.ok, true);
  assert.equal(heardOnPage, 'ready');
  assert.deepEqual([...onPage.log].sort(), ['page detector:load:base', 'page:load:base']);
});

test('the next session’s detector follows that session’s way, also while the model is still held', async () => {
  const { host, log, page } = world({ server: 'offered', graphics: 'absent' }, { server: { loadMs: 1_000, realTimeFactor: 2 } });
  const detector = detectorFor(host, detectorsOf(log));
  // The server was measured too slow, so the page recognises and its detector is loaded.
  assert.deepEqual(await Promise.all([host.load('base'), detector.load('base')]), [{ ok: true, value: undefined }, 'ready']);
  assert.equal(page.state.warm, 'base');
  log.length = 0;
  assert.equal((await Promise.all([host.load('base'), detector.load('base')]))[1], 'ready');
  assert.equal(await host.way(), 'page');
});

test('the server’s detector is sent whole windows with the state before them, and stops for good when a call fails', async () => {
  const sent: { readonly state: number; readonly samples: number }[] = [];
  let answers = true;
  const send: ServerRecogniserModule.RecogniserFetch = async (_address, init) => {
    assert.ok(init.body !== undefined);
    const floats = new Float32Array(init.body.buffer);
    const windows = (floats.length - 256) / 512;
    sent.push({ state: floats[0] ?? Number.NaN, samples: floats.length - 256 });
    const state = Array.from({ length: 256 }, () => sent.length);
    return answers ? Response.json({ kind: 'detected', values: Array.from({ length: windows }, () => 0.75), state }) : new Response('', { status: 500 });
  };
  const detector = createServerDetector(send);
  assert.equal(await detector.load('base'), 'ready');
  sent.length = 0;
  detector.reset();

  detector.push(new Float32Array(700));
  // Heard while that call is out: it goes with the next one.
  detector.push(new Float32Array(400));
  await waitFor({ what: 'two windows heard', read: () => detector.windows().values.length, until: (length) => length === 2 });
  assert.deepEqual(sent, [
    { state: 0, samples: 512 },
    // The state is the one the first call answered; a stand-in numbers it by its calls, after the load's one.
    { state: 2 - 1, samples: 512 },
  ]);
  detector.forget(1);
  assert.deepEqual(detector.windows(), { values: [0.75], windowBase: 1 });

  answers = false;
  detector.push(new Float32Array(512));
  await waitFor({ what: 'the failed call', read: () => sent.length, until: (length) => length === 3 });
  detector.push(new Float32Array(4_096));
  assert.equal(sent.length, 3, 'a detector that failed is not asked again in this session');
});
