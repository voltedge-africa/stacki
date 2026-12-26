// The Whisper worker: speech to text on this computer, off the interface thread. The page sends a
// `load` (where the model and the ONNX Runtime files are) and then one `transcribe` per window of
// audio; every message in and out is parsed (shared/properties/voice/whisperWorkerProtocol.ts).
//
// Why a worker: one decode of the base model holds a CPU core for about two seconds; on the page's
// own thread the composer would freeze while you speak. Why nothing remote: `allowRemoteModels` is
// off and the model is read from `webstudio-model://` (served from the app data folder by the main
// process), and the runtime's WebAssembly comes from Webstudio's own bundle (`wasmPaths`), so the worker
// never fetches from the network.
//
// Language detection and the decode itself are shared with the server's recogniser
// (shared/properties/voice/whisperDecode.ts), so both ways write the same words.
import { assert } from '../../../../shared/core/assert';
import { DICTATION_LIMITS } from '../../../../shared/properties/voice/dictationLimits';
import { transcribeWindow, type LoadedWhisper } from '../../../../shared/properties/voice/whisperDecode';
import {
  classifyWorkerError,
  parseToWorker,
  type FromWorker,
  type ToWorker,
  type WhisperDevice,
} from '../../../../shared/properties/voice/whisperWorkerProtocol';
import { localModelFolder, modelRootOf, parseWhisperModelId, WHISPER_MODELS } from '../../../../shared/properties/voice/whisperModels';
// The ONNX Runtime build Transformers.js uses (WebAssembly with WebGPU), shipped in Webstudio's bundle. Without
// these, Transformers.js would fetch the same files from a CDN.
import ortModuleURL from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';
import ortBinaryURL from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';

type Transformers = typeof import('@huggingface/transformers');
type Recognizer = LoadedWhisper & { readonly device: WhisperDevice };

let recognizer: Recognizer | undefined;
// One request at a time, in the order they came: a second decode would only compete for the same core.
let queue: Promise<void> = Promise.resolve();

self.addEventListener('message', (event: MessageEvent) => {
  const data: unknown = event.data;
  const request = parseToWorker(data);
  queue = queue.then(() => handle(request));
});

function reply(message: FromWorker): void {
  self.postMessage(message);
}

async function handle(request: ToWorker): Promise<void> {
  switch (request.kind) {
    case 'load':
      await load(request);
      return;
    case 'transcribe':
      await transcribe(request);
      return;
    default: {
      const exhaustive: never = request;
      return exhaustive;
    }
  }
}

async function load(request: Extract<ToWorker, { kind: 'load' }>): Promise<void> {
  if (recognizer !== undefined) {
    reply({ kind: 'loaded', device: recognizer.device, loadMs: 0 });
    return;
  }
  const startedMs = performance.now();
  let lastError = 'no device tried';
  const transformers = await import('@huggingface/transformers');
  configure(transformers, request);
  for (const device of await usableDevices(request.devices)) {
    try {
      recognizer = await loadRecognizer(transformers, request.modelBase, device);
      reply({ kind: 'loaded', device, loadMs: Math.round(performance.now() - startedMs) });
      return;
    } catch (error: unknown) {
      lastError = String(error);
    }
  }
  reply({ kind: 'loadFailed', failure: classifyWorkerError(lastError), detail: lastError.slice(0, DICTATION_LIMITS.detailCharsMax) });
}

/**
 * The asked devices this computer has. A browser may offer WebGPU and have no graphics adapter for it (no GPU, or one
 * it does not trust); trying it then breaks the runtime for WebAssembly too, which would have worked.
 */
async function usableDevices(asked: readonly WhisperDevice[]): Promise<readonly WhisperDevice[]> {
  const graphics: unknown = Reflect.get(self.navigator, 'gpu');
  const request: unknown = typeof graphics === 'object' && graphics !== null ? Reflect.get(graphics, 'requestAdapter') : undefined;
  let adapter: unknown = undefined;
  try {
    adapter = typeof request === 'function' ? await Reflect.apply(request, graphics, []) : undefined;
  } catch {
    // A browser that throws for it has none.
  }
  return adapter === undefined || adapter === null ? asked.filter((device) => device !== 'webgpu') : asked;
}

function configure(transformers: Transformers, request: Extract<ToWorker, { kind: 'load' }>): void {
  const { env } = transformers;
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.useBrowserCache = false;
  env.useWasmCache = false;
  // The model id below is `<model>/<revision>`, so the files resolve under the root the page named: Electron's
  // scheme, or the server's route in a browser tab.
  const root = modelRootOf(request.modelBase);
  assert(root !== undefined, 'configure: the parser admitted only a model address');
  env.localModelPath = localModelFolder(root, self.location.origin);
  const wasm = env.backends.onnx.wasm;
  assert(wasm !== undefined, 'configure: the ONNX backend has WebAssembly settings');
  wasm.wasmPaths = { mjs: new URL(ortModuleURL, self.location.href).href, wasm: new URL(ortBinaryURL, self.location.href).href };
  wasm.numThreads = request.threads;
  wasm.proxy = false;
}

async function loadRecognizer(transformers: Transformers, modelBase: string, device: WhisperDevice): Promise<Recognizer> {
  const modelId = modelBase.slice(modelRootOf(modelBase)?.length ?? 0).replace(/\/$/u, '');
  assert(/^(turbo|small|base)\/[0-9a-f]{40}$/u.test(modelId), 'loadRecognizer: a pinned model id');
  const pipeline = await transformers.pipeline('automatic-speech-recognition', modelId, {
    device,
    // The precisions the manifest pins (whisperModels.ts); any other is not on disk.
    dtype: {
      encoder_model: WHISPER_MODELS[parseWhisperModelId(modelId.split('/')[0])].encoder,
      decoder_model_merged: WHISPER_MODELS[parseWhisperModelId(modelId.split('/')[0])].decoder,
    },
  });
  return { pipeline, device, isTensor: (value) => value instanceof transformers.Tensor };
}

async function transcribe(request: Extract<ToWorker, { kind: 'transcribe' }>): Promise<void> {
  const loaded = recognizer;
  if (loaded === undefined) {
    reply({ kind: 'transcribeFailed', requestId: request.requestId, failure: 'modelMissing', detail: 'transcribe before load' });
    return;
  }
  const startedMs = performance.now();
  try {
    const { text, language } = await transcribeWindow(loaded, request.audio, request.language);
    reply({ kind: 'transcribed', requestId: request.requestId, text, language, decodeMs: Math.round(performance.now() - startedMs) });
  } catch (error: unknown) {
    const detail = String(error);
    reply({
      kind: 'transcribeFailed',
      requestId: request.requestId,
      failure: classifyWorkerError(detail),
      detail: detail.slice(0, DICTATION_LIMITS.detailCharsMax),
    });
  }
}
