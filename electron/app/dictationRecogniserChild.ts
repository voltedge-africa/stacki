// The recogniser process: Whisper on this computer's native runtime, for the pages whose own engine is too slow to
// use (shared/properties/voice/serverRecogniser.ts says which and why). The server starts it with the first request
// and ends it a minute after the last (dictationRecogniser.ts), so it costs nothing while nobody dictates: the model and
// the runtime, about 500 MB with the smallest model, live and die with this process and never enter the server's own.
//
// The same model files the page's worker reads (dictationStore.ts), the same library (Transformers.js, whose Node
// build runs ONNX Runtime's native library, `onnxruntime-node`), the same decode (shared/.../whisperDecode.ts).
// Nothing is fetched: remote models are off, and the folder is the one the download verified.
//
// One request at a time, in the order they came: a second decode would only compete for the same cores. The voice
// detector (Silero, the file the page's own worker reads) has a line of its own: it takes milliseconds, and a session
// is still being listened to while its last phrase is decoded.
import path from 'node:path';
import { record } from '../../shared/core/boundary';
import { DICTATION_LIMITS } from '../../shared/properties/voice/dictationLimits';
import { VAD_STATE_SIZE, type RecogniserReply } from '../../shared/properties/voice/serverRecogniser';
import { VAD_WINDOW_SAMPLES } from '../../shared/properties/voice/vadWorkerProtocol';
import { transcribeWindow, type LoadedWhisper } from '../../shared/properties/voice/whisperDecode';
import { WHISPER_MODELS } from '../../shared/properties/voice/whisperModels';
import { classifyWorkerError } from '../../shared/properties/voice/whisperWorkerProtocol';
import { parseToRecogniser, type FromRecogniser, type ToRecogniser } from './dictationRecogniserProtocol';

let loaded: (LoadedWhisper & { readonly model: string }) | undefined = undefined;
let queue: Promise<void> = Promise.resolve();
let detections: Promise<void> = Promise.resolve();
let detector: { readonly model: string; readonly run: (window: Float32Array, state: Float32Array) => Promise<Detection> } | undefined = undefined;

interface Detection {
  readonly probability: number;
  readonly state: Float32Array;
}

// Node's own channel to the server that forked this process (host/node/utilityFork.ts, which also ends the process
// when the server goes). Listening starts here: Node holds messages back until the first listener.
process.on('message', (data: unknown) => {
  let request: ToRecogniser;
  try {
    request = parseToRecogniser(data);
  } catch (error: unknown) {
    console.error('[recogniser] a request could not be read:', error);
    return;
  }
  const answered = async (): Promise<void> => {
    const message: FromRecogniser = { requestId: request.requestId, reply: await answer(request) };
    process.send?.(message);
  };
  if (request.kind === 'detect') {
    detections = detections.then(answered);
  } else {
    queue = queue.then(answered);
  }
});

function answer(request: ToRecogniser): Promise<RecogniserReply> {
  switch (request.kind) {
    case 'load':
      return load(request);
    case 'transcribe':
      return transcribe(request);
    case 'detect':
      return detect(request);
    default: {
      const exhaustive: never = request;
      return exhaustive;
    }
  }
}

/** The library, reading only the files under `modelRoot`. Loaded on first use: it is a request's cost, not the start's. */
async function library(modelRoot: string): Promise<typeof import('@huggingface/transformers')> {
  const transformers = await import('@huggingface/transformers');
  const { env } = transformers;
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = modelRoot + path.sep;
  return transformers;
}

async function loadDetector(modelRoot: string, modelId: string): Promise<NonNullable<typeof detector>> {
  const { AutoModel, PretrainedConfig, Tensor } = await library(modelRoot);
  const model = await AutoModel.from_pretrained(modelId, {
    config: new PretrainedConfig({ model_type: 'custom' }),
    subfolder: 'vad',
    model_file_name: 'silero_vad',
    dtype: 'fp32',
    device: 'cpu',
    session_options: { enableCpuMemArena: false, intraOpNumThreads: 1 },
  });
  const rate = new Tensor('int64', BigInt64Array.from([BigInt(DICTATION_LIMITS.sampleRateHz)]), []);
  return {
    model: modelId,
    run: async (window, state) => {
      const output: unknown = await model({
        input: new Tensor('float32', window, [1, window.length]),
        state: new Tensor('float32', state, [2, 1, VAD_STATE_SIZE / 2]),
        sr: rate,
      });
      const scored = tensorData(output, 'output');
      const next = tensorData(output, 'stateN');
      const probability = scored instanceof Float32Array ? scored[0] : undefined;
      if (probability === undefined || !(next instanceof Float32Array) || next.length !== VAD_STATE_SIZE) {
        throw new Error('the voice detector answered what it does not answer');
      }
      return { probability: Math.min(1, Math.max(0, probability)), state: Float32Array.from(next) };
    },
  };
}

/** The numbers of one of the model's outputs, a tensor the library names as the model does. */
function tensorData(outputs: unknown, name: string): unknown {
  const data: unknown = Reflect.get(Object(record(outputs)[name]), 'data');
  return data;
}

async function detect(request: Extract<ToRecogniser, { readonly kind: 'detect' }>): Promise<RecogniserReply> {
  const entry = WHISPER_MODELS[request.model];
  const modelId = `${entry.id}/${entry.revision}`;
  try {
    if (detector?.model !== modelId) {
      detector = await loadDetector(request.modelRoot, modelId);
    }
    const values: number[] = [];
    let state = request.state;
    for (let at = 0; at < request.audio.length; at += VAD_WINDOW_SAMPLES) {
      const heard = await detector.run(request.audio.slice(at, at + VAD_WINDOW_SAMPLES), state);
      values.push(heard.probability);
      state = heard.state;
    }
    return { kind: 'detected', values, state: Array.from(state) };
  } catch (error: unknown) {
    return { kind: 'detectFailed', failure: classifyWorkerError(String(error)), detail: detailOf(error) };
  }
}

const detailOf = (error: unknown): string => String(error).slice(0, DICTATION_LIMITS.detailCharsMax);

async function load(request: Extract<ToRecogniser, { readonly kind: 'load' }>): Promise<RecogniserReply> {
  const entry = WHISPER_MODELS[request.model];
  const modelId = `${entry.id}/${entry.revision}`;
  if (loaded?.model === modelId) {
    return { kind: 'loaded', loadMs: 0 };
  }
  const startedMs = performance.now();
  try {
    const transformers = await library(request.modelRoot);
    const pipeline = await transformers.pipeline('automatic-speech-recognition', modelId, {
      device: 'cpu',
      // The precisions the manifest pins (whisperModels.ts); any other is not on disk.
      dtype: { encoder_model: entry.encoder, decoder_model_merged: entry.decoder },
      session_options: {
        // The runtime's own arena keeps every buffer it ever needed: with it this process held 949 MB for the smallest
        // model, without it 499 MB, at the same decode time (measured 2026-12-25, Linux, 12 cores).
        enableCpuMemArena: false,
        intraOpNumThreads: request.threads,
      },
    });
    loaded = { pipeline, isTensor: (value) => value instanceof transformers.Tensor, model: modelId };
    return { kind: 'loaded', loadMs: Math.round(performance.now() - startedMs) };
  } catch (error: unknown) {
    return { kind: 'loadFailed', failure: classifyWorkerError(String(error)), detail: detailOf(error) };
  }
}

async function transcribe(request: Extract<ToRecogniser, { readonly kind: 'transcribe' }>): Promise<RecogniserReply> {
  if (loaded === undefined) {
    return { kind: 'transcribeFailed', failure: 'modelMissing', detail: 'transcribe before load' };
  }
  const startedMs = performance.now();
  try {
    const { text, language } = await transcribeWindow(loaded, request.audio, request.language);
    return { kind: 'transcribed', text, language, decodeMs: Math.round(performance.now() - startedMs) };
  } catch (error: unknown) {
    return { kind: 'transcribeFailed', failure: classifyWorkerError(String(error)), detail: detailOf(error) };
  }
}
