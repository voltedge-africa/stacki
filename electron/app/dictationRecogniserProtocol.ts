// The messages between the server and its recogniser process (dictationRecogniserChild.ts). A process boundary like any other
// (docs/contracts.md): each side parses what it receives, so a child built from another version, or a fault in the
// runtime, fails at the edge instead of reaching a page as words.
//
// Every request has a number and gets exactly one answer with that number: the answers are the ones the page is sent
// (shared/properties/voice/serverRecogniser.ts).
import path from 'node:path';
import { count, record, text } from '../../shared/core/boundary';
import { DICTATION_LIMITS, samplesOf } from '../../shared/properties/voice/dictationLimits';
import {
  DETECT_WINDOWS_MAX,
  parseRecogniserReply,
  parseRequestLanguage,
  VAD_STATE_SIZE,
  type RecogniserReply,
} from '../../shared/properties/voice/serverRecogniser';
import { VAD_WINDOW_SAMPLES } from '../../shared/properties/voice/vadWorkerProtocol';
import { parseWhisperModelId, type DictationLanguage, type WhisperModelId } from '../../shared/properties/voice/whisperModels';

export type ToRecogniser =
  | {
      readonly kind: 'load';
      readonly requestId: number;
      /** The folder of every model (dictationStore.ts `whisperRoot`). */
      readonly modelRoot: string;
      readonly model: WhisperModelId;
      readonly threads: number;
    }
  | { readonly kind: 'transcribe'; readonly requestId: number; readonly audio: Float32Array; readonly language: DictationLanguage }
  /** The voice detector over whole windows, from the state the windows before them left (serverRecogniser.ts). */
  | {
      readonly kind: 'detect';
      readonly requestId: number;
      readonly modelRoot: string;
      readonly model: WhisperModelId;
      readonly audio: Float32Array;
      readonly state: Float32Array;
    };

/** Whole detector windows, at least one and no more than a call carries. */
export function isDetectAudio(audio: Float32Array): boolean {
  return audio.length > 0 && audio.length % VAD_WINDOW_SAMPLES === 0 && audio.length <= DETECT_WINDOWS_MAX * VAD_WINDOW_SAMPLES;
}

export interface FromRecogniser {
  readonly requestId: number;
  readonly reply: RecogniserReply;
}

/** What the child accepts. Throws on anything else. */
export function parseToRecogniser(input: unknown): ToRecogniser {
  const source = record(input);
  const requestId = count(source['requestId']);
  if (source['kind'] === 'load') {
    const modelRoot = text(source['modelRoot']);
    const threads = count(source['threads']);
    if (!path.isAbsolute(modelRoot) || threads < 1) {
      throw new Error('Expected a model folder and at least one thread');
    }
    return { kind: 'load', requestId, modelRoot, model: parseWhisperModelId(source['model']), threads };
  }
  if (source['kind'] === 'transcribe') {
    const audio = source['audio'];
    const language = parseRequestLanguage(source['language']);
    // Whisper reads 30 seconds at a time: a longer window is not one the model can take.
    if (!(audio instanceof Float32Array) || audio.length === 0 || audio.length > samplesOf(DICTATION_LIMITS.windowMsMax) || language === undefined) {
      throw new Error('Expected one window of audio and its language');
    }
    return { kind: 'transcribe', requestId, audio, language };
  }
  if (source['kind'] === 'detect') {
    const { audio, state } = source;
    const modelRoot = text(source['modelRoot']);
    if (!(audio instanceof Float32Array) || !isDetectAudio(audio) || !(state instanceof Float32Array) || state.length !== VAD_STATE_SIZE) {
      throw new Error('Expected whole windows of audio and the detector’s state');
    }
    if (!path.isAbsolute(modelRoot)) {
      throw new Error('Expected a model folder');
    }
    return { kind: 'detect', requestId, modelRoot, model: parseWhisperModelId(source['model']), audio, state };
  }
  throw new Error('Expected a recogniser request');
}

/** What the server accepts from the child. Throws on anything else. */
export function parseFromRecogniser(input: unknown): FromRecogniser {
  const source = record(input);
  return { requestId: count(source['requestId']), reply: parseRecogniserReply(source['reply']) };
}
