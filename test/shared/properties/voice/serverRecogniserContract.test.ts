// Goal: where a session's speech is recognised follows what was measured, and before any measurement what the page
// can do, never the browser's name: a page with no server recognises itself; a way that measured unusable is left;
// of two usable ways the faster is taken; with nothing measured a page with a graphics adapter recognises itself
// and one without asks the server. What a browser kept of its measures is read back whole or not at all, and the
// recogniser's answers are parsed before anybody believes them.
// Method: the pure choice over a table of facts, with the two measured cases of the change this was made for
// (WebKitGTK: 43 s to load, 13 to 23 s a phrase; Chromium: 3.7 s to load), and the parsers over good and bad input.
import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import {
  chooseRecogniser,
  parseLoadReply,
  parseMeasures,
  parseRecogniserReply,
  parseRequestLanguage,
  parseTranscribeReply,
  WINDOW_BYTES_MAX,
  type PathMeasure,
  type RecogniserFacts,
} from '#dist/shared/properties/voice/serverRecogniser.js';

const QUICK: PathMeasure = { loadMs: 3_700, realTimeFactor: 0.4 };
const QUICKER: PathMeasure = { loadMs: 1_100, realTimeFactor: 0.2 };
/** The desktop shell's webview, as measured: 43 s to load, and 13 s for a phrase of 4 s. */
const WEBKIT_PAGE: PathMeasure = { loadMs: 43_000, realTimeFactor: 13_000 / 4_000 };
const SLOW_DECODE: PathMeasure = { loadMs: 2_000, realTimeFactor: 2.5 };

const facts = (given: {
  readonly server?: RecogniserFacts['server'];
  readonly graphics?: RecogniserFacts['graphics'];
  readonly measured?: RecogniserFacts['measured'];
}): RecogniserFacts => ({ server: 'offered', graphics: 'absent', measured: {}, ...given });

test('a page with no server recognises itself, whatever was measured', () => {
  assert.equal(chooseRecogniser(facts({ server: 'absent' })), 'page');
  assert.equal(chooseRecogniser(facts({ server: 'absent', measured: { page: WEBKIT_PAGE, server: QUICKER } })), 'page');
});

test('with nothing measured, the page’s own abilities decide: a graphics adapter keeps the words in the page', () => {
  assert.equal(chooseRecogniser(facts({ graphics: 'present' })), 'page');
  assert.equal(chooseRecogniser(facts({ graphics: 'absent' })), 'server');
});

test('what was measured decides over what the page says it can do', () => {
  // The shell's webview: its own way measured unusable, whether or not it reports an adapter.
  assert.equal(chooseRecogniser(facts({ graphics: 'present', measured: { page: WEBKIT_PAGE } })), 'server');
  assert.equal(chooseRecogniser(facts({ measured: { page: SLOW_DECODE } })), 'server', 'a page that loads fast and decodes slower than speech');
  // A browser that loads the model quickly keeps its own way.
  assert.equal(chooseRecogniser(facts({ measured: { page: QUICK } })), 'page');
  assert.equal(chooseRecogniser(facts({ graphics: 'present', measured: { page: QUICK } })), 'page');
  // A server that measured unusable is left for a page that was never tried.
  assert.equal(chooseRecogniser(facts({ measured: { server: SLOW_DECODE } })), 'page');
  assert.equal(chooseRecogniser(facts({ measured: { server: QUICKER } })), 'server');
});

test('of two usable ways the one that decodes faster is taken, and the page on a tie', () => {
  assert.equal(chooseRecogniser(facts({ measured: { page: QUICK, server: QUICKER } })), 'server');
  assert.equal(chooseRecogniser(facts({ measured: { page: QUICKER, server: QUICK } })), 'page');
  assert.equal(chooseRecogniser(facts({ measured: { page: QUICK, server: QUICK } })), 'page');
  // Both unusable: the server, since the session then says "too slow" itself and offers the smaller model.
  assert.equal(chooseRecogniser(facts({ measured: { page: WEBKIT_PAGE, server: SLOW_DECODE } })), 'server');
});

test('kept measures are read back as they were kept, and anything else as nothing measured', () => {
  assert.deepEqual(parseMeasures({ page: QUICK, server: QUICKER }), { page: QUICK, server: QUICKER });
  assert.deepEqual(parseMeasures({ page: QUICK }), { page: QUICK });
  assert.deepEqual(parseMeasures({ page: { loadMs: 'soon', realTimeFactor: 1 }, server: QUICKER, other: 4 }), { server: QUICKER });
  for (const damaged of [
    undefined,
    'text',
    7,
    [],
    { page: { loadMs: -1, realTimeFactor: 1 } },
    { page: { loadMs: 1, realTimeFactor: Number.POSITIVE_INFINITY } },
  ]) {
    assert.deepEqual(parseMeasures(damaged), {}, JSON.stringify(damaged));
  }
});

test('an answer is one of the four, whole, or it is refused', () => {
  assert.deepEqual(parseRecogniserReply({ kind: 'loaded', loadMs: 12, more: true }), { kind: 'loaded', loadMs: 12 });
  assert.deepEqual(parseTranscribeReply({ kind: 'transcribed', text: 'Hallo.', language: 'de', decodeMs: 900 }), {
    kind: 'transcribed',
    text: 'Hallo.',
    language: 'de',
    decodeMs: 900,
  });
  assert.deepEqual(parseLoadReply({ kind: 'loadFailed', failure: 'outOfMemory', detail: 'x'.repeat(1_000) }), {
    kind: 'loadFailed',
    failure: 'outOfMemory',
    detail: 'x'.repeat(240),
  });
  const refused: readonly unknown[] = [
    undefined,
    { kind: 'sang' },
    { kind: 'loaded' },
    { kind: 'loaded', loadMs: -4 },
    { kind: 'transcribed', text: 'Hallo.', language: 'klingon', decodeMs: 1 },
    { kind: 'transcribed', text: 7, language: 'de', decodeMs: 1 },
    { kind: 'transcribeFailed', failure: 'bored', detail: '' },
  ];
  for (const input of refused) {
    assert.throws(() => parseRecogniserReply(input), JSON.stringify(input));
  }
  // The answer to one question is not the answer to the other.
  assert.throws(() => parseLoadReply({ kind: 'transcribed', text: 'Hallo.', language: 'de', decodeMs: 1 }));
  assert.throws(() => parseTranscribeReply({ kind: 'loaded', loadMs: 1 }));
});

test('a request names one of Whisper’s languages or `auto`, and a window is thirty seconds at most', () => {
  assert.equal(parseRequestLanguage('auto'), 'auto');
  assert.equal(parseRequestLanguage('klingon'), undefined);
  assert.equal(parseRequestLanguage('fi'), 'fi');
  assert.equal(parseRequestLanguage(undefined), undefined);
  assert.equal(WINDOW_BYTES_MAX, 30 * 16_000 * 4);
});
