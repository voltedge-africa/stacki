// Speech recognised by the server instead of in the page (openspec browser-parity 7.1): what the page asks, what it is
// answered, and which of the two ways a page takes.
//
// Why there is a second way at all. The page's own engine runs Whisper in a worker on WebAssembly or WebGPU
// (src/features/ai/voice/whisperWorker.ts). In Chromium that loads in about 4 s. In the desktop shell's webview
// (WebKitGTK) it took about 43 s to load and 13 to 23 s for each phrase, measured, so dictation gave up before it was
// ready. The server runs the same model files with the same library on the native runtime, in a process of its own
// (electron/app/dictationRecogniser.ts), in about 1 s to load and 1.5 s a phrase on the same computer.
//
// The page still hears: the microphone, the voice detector and the cut into phrases stay where they are
// (whisperEngine.ts). Only the decode of one window of audio moves, behind the same four calls the worker answers.
//
//   GET  /dictation                              200 where this server recognises speech, 501 where it does not
//   POST /dictation/load?model=<id>              loads the model; answers `loaded` or `loadFailed`
//   POST /dictation/transcribe?model=<id>        the body is one window of 16 kHz mono samples, 32-bit floats in the
//        &language=<code|auto>                   computer's own byte order as a typed array holds them; answers
//                                                `transcribed` or `transcribeFailed`
//   POST /dictation/detect?model=<id>            the voice detector (Silero), for a session recognised here: the body
//                                                is its recurrent state, then whole windows of samples; answers
//                                                `detected`, one speech probability per window and the state after
//                                                them, or `detectFailed`. The server keeps nothing between two calls.
//
// The answers are the worker's own messages, less what only a worker has (its device, its request numbers), as JSON:
// one call, one typed answer. They are answers and not events on the page's socket because an event goes to every
// connected page, and one person's dictated words are for the page they spoke to.
import { count, record, text } from '../../core/boundary';
import { DICTATION_LIMITS, samplesOf } from './dictationLimits';
import { VAD_WINDOW_SAMPLES } from './vadWorkerProtocol';
import { parseWhisperLanguage, type DictationLanguage, type WhisperLanguage } from './whisperModels';
import { WORKER_FAILURES, type WorkerFailure } from './whisperWorkerProtocol';

/** Where the page reaches the server's recogniser, under the origin it was served from. */
export const DICTATION_ROUTES = {
  offer: '/dictation',
  load: '/dictation/load',
  transcribe: '/dictation/transcribe',
  detect: '/dictation/detect',
} as const;

/** Silero v5's recurrent state: two layers of one batch of 128 values. */
export const VAD_STATE_SIZE = 2 * 128;
/** Windows one `detect` call carries at most: just under a second of audio. */
export const DETECT_WINDOWS_MAX = Math.floor(DICTATION_LIMITS.sampleRateHz / VAD_WINDOW_SAMPLES);

export const BYTES_PER_SAMPLE = Float32Array.BYTES_PER_ELEMENT;
/** The most one window weighs: Whisper reads 30 seconds at a time, whoever runs it (dictationLimits.ts). */
export const WINDOW_BYTES_MAX = samplesOf(DICTATION_LIMITS.windowMsMax) * BYTES_PER_SAMPLE;

export type LoadReply =
  | { readonly kind: 'loaded'; readonly loadMs: number }
  | { readonly kind: 'loadFailed'; readonly failure: WorkerFailure; readonly detail: string };

export type TranscribeReply =
  | { readonly kind: 'transcribed'; readonly text: string; readonly language: WhisperLanguage; readonly decodeMs: number }
  | { readonly kind: 'transcribeFailed'; readonly failure: WorkerFailure; readonly detail: string };

export type DetectReply =
  | { readonly kind: 'detected'; readonly values: readonly number[]; readonly state: readonly number[] }
  | { readonly kind: 'detectFailed'; readonly failure: WorkerFailure; readonly detail: string };

export type RecogniserReply = LoadReply | TranscribeReply | DetectReply;

function numbers(input: unknown, lengthMax: number): readonly number[] {
  if (!Array.isArray(input) || input.length > lengthMax) {
    throw new Error('Expected numbers within the bound');
  }
  return input.map((value: unknown) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new Error('Expected a finite number');
    }
    return value;
  });
}

function failure(input: unknown): WorkerFailure {
  const found = WORKER_FAILURES.find((candidate) => candidate === input);
  if (found === undefined) {
    throw new Error('Expected a recogniser failure');
  }
  return found;
}

// A failure's detail is for the log: bounded, never markup.
const detail = (input: unknown): string => text(input).slice(0, DICTATION_LIMITS.detailCharsMax);

/** What the recogniser answered, whoever reads it: the server from its process, the page from the server. Throws on anything else. */
export function parseRecogniserReply(input: unknown): RecogniserReply {
  const source = record(input);
  switch (source['kind']) {
    case 'loaded':
      return { kind: 'loaded', loadMs: count(source['loadMs']) };
    case 'loadFailed':
      return { kind: 'loadFailed', failure: failure(source['failure']), detail: detail(source['detail']) };
    case 'transcribed': {
      // As long as the model made it: one window's words, which Whisper itself ends after 448 tokens.
      const words = text(source['text']);
      const spoken = parseWhisperLanguage(source['language']);
      if (spoken === undefined) {
        throw new Error('Expected the spoken language');
      }
      return { kind: 'transcribed', text: words, language: spoken, decodeMs: count(source['decodeMs']) };
    }
    case 'transcribeFailed':
      return { kind: 'transcribeFailed', failure: failure(source['failure']), detail: detail(source['detail']) };
    case 'detected': {
      const values = numbers(source['values'], DETECT_WINDOWS_MAX);
      const state = numbers(source['state'], VAD_STATE_SIZE);
      if (state.length !== VAD_STATE_SIZE || values.some((value) => value < 0 || value > 1)) {
        throw new Error('Expected probabilities and the detector’s state');
      }
      return { kind: 'detected', values, state };
    }
    case 'detectFailed':
      return { kind: 'detectFailed', failure: failure(source['failure']), detail: detail(source['detail']) };
    default:
      throw new Error('Expected a recogniser reply');
  }
}

export function parseDetectReply(input: unknown): DetectReply {
  const reply = parseRecogniserReply(input);
  if (reply.kind !== 'detected' && reply.kind !== 'detectFailed') {
    throw new Error('Expected the answer to a detect');
  }
  return reply;
}

export function parseLoadReply(input: unknown): LoadReply {
  const reply = parseRecogniserReply(input);
  if (reply.kind !== 'loaded' && reply.kind !== 'loadFailed') {
    throw new Error('Expected the answer to a load');
  }
  return reply;
}

export function parseTranscribeReply(input: unknown): TranscribeReply {
  const reply = parseRecogniserReply(input);
  if (reply.kind !== 'transcribed' && reply.kind !== 'transcribeFailed') {
    throw new Error('Expected the answer to a transcribe');
  }
  return reply;
}

/** The language a request names: one of Whisper's, or `auto`. Undefined for anything else. */
export function parseRequestLanguage(input: unknown): DictationLanguage | undefined {
  return input === 'auto' ? 'auto' : parseWhisperLanguage(input);
}

// ───────────────────────────── Which way a page takes ─────────────────────────────

export type RecogniserPath = 'page' | 'server';

/** What one way cost when it was last used: loading the model, and decoding against the audio's own length. */
export interface PathMeasure {
  readonly loadMs: number;
  /** Decode time over audio time (dictationEngine.ts `realTimeFactor`); under 1 keeps up with speech. */
  readonly realTimeFactor: number;
}

export interface RecogniserFacts {
  /** Whether the server answered that it recognises speech. */
  readonly server: 'offered' | 'absent';
  /** Whether the page has a graphics adapter the model can run on (WebGPU): what makes the page's own way fast. */
  readonly graphics: 'present' | 'absent';
  /** What this browser measured of each way, on this computer; absent for a way it has not used yet. */
  readonly measured: { readonly page?: PathMeasure; readonly server?: PathMeasure };
}

/** A load a person will not wait out: dictation's button is pressed to speak now. */
const LOAD_MS_USABLE_MAX = 10_000;

const usable = (measure: PathMeasure): boolean => measure.loadMs <= LOAD_MS_USABLE_MAX && measure.realTimeFactor <= DICTATION_LIMITS.realTimeFactorMax;

/**
 * Where the next session's decodes run. By what was measured where there is a measurement, since that is the fact:
 * a way that proved unusable is left, and of two usable ways the one that decodes faster is taken. Before anything
 * is measured, by what the page can do: with a graphics adapter its own way is the fast one (and keeps the audio in
 * the page); without one it runs on WebAssembly alone, which is the slow case the server's way exists for.
 */
export function chooseRecogniser(facts: RecogniserFacts): RecogniserPath {
  if (facts.server === 'absent') {
    return 'page';
  }
  const { page, server } = facts.measured;
  if (page !== undefined && !usable(page)) {
    // Even a server that measured slow beats a page that cannot be used; the session says "too slow" itself.
    return 'server';
  }
  if (server !== undefined && !usable(server)) {
    return 'page';
  }
  if (page !== undefined && server !== undefined) {
    return server.realTimeFactor < page.realTimeFactor ? 'server' : 'page';
  }
  if (page !== undefined) {
    return 'page';
  }
  if (server !== undefined) {
    return 'server';
  }
  return facts.graphics === 'present' ? 'page' : 'server';
}

/** The measures a browser kept (`localStorage`), read back; anything else reads as nothing measured. */
export function parseMeasures(input: unknown): RecogniserFacts['measured'] {
  let source: Record<string, unknown>;
  try {
    source = record(input);
  } catch {
    return {};
  }
  const measure = (value: unknown): PathMeasure | undefined => {
    if (typeof value !== 'object' || value === null) {
      return undefined;
    }
    const loadMs: unknown = Reflect.get(value, 'loadMs');
    const realTimeFactor: unknown = Reflect.get(value, 'realTimeFactor');
    const sound = typeof loadMs === 'number' && Number.isFinite(loadMs) && loadMs >= 0 && typeof realTimeFactor === 'number' && Number.isFinite(realTimeFactor);
    return sound && realTimeFactor >= 0 ? { loadMs, realTimeFactor } : undefined;
  };
  const page = measure(source['page']);
  const server = measure(source['server']);
  return { ...(page === undefined ? {} : { page }), ...(server === undefined ? {} : { server }) };
}
