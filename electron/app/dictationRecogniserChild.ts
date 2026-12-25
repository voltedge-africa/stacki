// The recogniser process: Whisper on this computer's native runtime, for the pages whose own engine is too slow to
// use (shared/properties/voice/serverRecogniser.ts says which and why). The server starts it with the first request
// and ends it a minute after the last (dictationRecogniser.ts), so it costs nothing while nobody dictates: the model and
// the runtime, about 500 MB with the smallest model, live and die with this process and never enter the server's own.
//
// The same model files the page's worker reads (dictationStore.ts), the same library (Transformers.js, whose Node
// build runs ONNX Runtime's native library, `onnxruntime-node`), the same decode (shared/.../whisperDecode.ts).
// Nothing is fetched: remote models are off, and the folder is the one the download verified.
//
// One request at a time, in the order they came: a second decode would only compete for the same cores.
import path from 'node:path';
import { DICTATION_LIMITS } from '../../shared/properties/voice/dictationLimits';
import type { RecogniserReply } from '../../shared/properties/voice/serverRecogniser';
import { transcribeWindow, type LoadedWhisper } from '../../shared/properties/voice/whisperDecode';
import { WHISPER_MODELS } from '../../shared/properties/voice/whisperModels';
import { classifyWorkerError } from '../../shared/properties/voice/whisperWorkerProtocol';
import { parseToRecogniser, type FromRecogniser, type ToRecogniser } from './dictationRecogniserProtocol';

let loaded: (LoadedWhisper & { readonly model: string }) | undefined = undefined;
let queue: Promise<void> = Promise.resolve();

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
  queue = queue.then(async () => {
    const message: FromRecogniser = { requestId: request.requestId, reply: await answer(request) };
    process.send?.(message);
  });
});

function answer(request: ToRecogniser): Promise<RecogniserReply> {
  return request.kind === 'load' ? load(request) : transcribe(request);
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
    // Loaded here and not at the top: the library and the native runtime are this request's cost, not the start's.
    const transformers = await import('@huggingface/transformers');
    const { env } = transformers;
    env.allowRemoteModels = false;
    env.allowLocalModels = true;
    env.localModelPath = request.modelRoot + path.sep;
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
