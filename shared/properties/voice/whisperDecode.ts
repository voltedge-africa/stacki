// One window of audio through a loaded Whisper pipeline (Transformers.js), for whoever holds the pipeline: the page's
// worker on WebAssembly or WebGPU (src/features/ai/voice/whisperWorker.ts) and the server's recogniser process on the
// native runtime (electron/app/dictationRecogniserChild.ts). One decode, so the two ways write the same words.
//
// The pipeline is described here by the little of it this uses, and what it answers is read as unknown: the library's
// own types differ between its browser and Node builds, and neither is this module's to depend on.
//
// Language: Transformers.js falls back to English when no language is given, which translates other speech instead
// of transcribing it. For auto-detect the decoder is asked for the one token after "start of transcript", which
// Whisper trains to be the language, and the window is then transcribed in it.
import { DICTATION_LIMITS } from './dictationLimits';
import { parseWhisperLanguage, type DictationLanguage, type WhisperLanguage } from './whisperModels';
import { tidyWhisperText } from './whisperWorkerProtocol';

export interface WhisperPipeline {
  (audio: Float32Array, options: { readonly language: WhisperLanguage; readonly task: 'transcribe' }): Promise<unknown>;
  readonly processor: (audio: Float32Array) => Promise<unknown>;
  readonly model: {
    readonly generation_config: unknown;
    readonly generate: (options: { readonly inputs: never; readonly decoder_input_ids: number[]; readonly max_new_tokens: number }) => Promise<unknown>;
  };
}

export interface LoadedWhisper {
  readonly pipeline: WhisperPipeline;
  /** Whether a value is one of the library's tensors (its `Tensor` class differs per build). */
  readonly isTensor: (value: unknown) => boolean;
}

/** The words of one window and the language they were transcribed in. Rejects with the runtime's own error. */
export async function transcribeWindow(
  loaded: LoadedWhisper,
  audio: Float32Array,
  asked: DictationLanguage,
): Promise<{ readonly text: string; readonly language: WhisperLanguage }> {
  const language = asked === 'auto' ? await detectLanguage(loaded, audio) : asked;
  const output: unknown = await loaded.pipeline(audio, { language, task: 'transcribe' });
  // Whisper ends a window after 448 tokens; the slice only keeps a faulty runtime's answer from being unbounded text.
  return { text: tidyWhisperText(textOf(output)).slice(0, DICTATION_LIMITS.segmentCharsMax), language };
}

// The pipeline answers `{ text }` for one input.
function textOf(output: unknown): string {
  if (typeof output === 'object' && output !== null && 'text' in output && typeof output.text === 'string') {
    return output.text;
  }
  throw new Error('transcribe: the pipeline answered without text');
}

// The language token Whisper predicts right after "start of transcript"; English when it says nothing known.
async function detectLanguage(loaded: LoadedWhisper, audio: Float32Array): Promise<WhisperLanguage> {
  const { pipeline } = loaded;
  const features: unknown = await pipeline.processor(audio);
  if (typeof features !== 'object' || features === null || !('input_features' in features)) {
    throw new Error('detectLanguage: the processor gave no features');
  }
  const config: unknown = pipeline.model.generation_config;
  const start = numberField(config, 'decoder_start_token_id');
  const languages = recordField(config, 'lang_to_id');
  const inputs: unknown = features.input_features;
  if (!loaded.isTensor(inputs)) {
    throw new Error('detectLanguage: the features are not a tensor');
  }
  const generate: unknown = pipeline.model.generate;
  if (typeof generate !== 'function') {
    throw new Error('detectLanguage: the model cannot generate');
  }
  // Called through Reflect: the tensor is the library's own value, which this module passes on and never types.
  const generated: unknown = await Reflect.apply(generate, pipeline.model, [{ inputs, decoder_input_ids: [start], max_new_tokens: 1 }]);
  const token = lastToken(generated);
  for (const [name, id] of Object.entries(languages)) {
    if (id === token) {
      const code = parseWhisperLanguage(name.replace(/^<\|/u, '').replace(/\|>$/u, ''));
      if (code !== undefined) {
        return code;
      }
    }
  }
  return 'en';
}

function numberField(source: unknown, key: string): number {
  const value: unknown = typeof source === 'object' && source !== null ? Reflect.get(source, key) : undefined;
  if (typeof value !== 'number') {
    throw new Error(`detectLanguage: the model config has no ${key}`);
  }
  return value;
}

function recordField(source: unknown, key: string): Record<string, unknown> {
  const value: unknown = typeof source === 'object' && source !== null ? Reflect.get(source, key) : undefined;
  if (typeof value !== 'object' || value === null) {
    throw new Error(`detectLanguage: the model config has no ${key}`);
  }
  return Object.fromEntries(Object.entries(value));
}

// `generate` answers a tensor of token ids, [batch][tokens]; the last id of the first row is the new one.
function lastToken(generated: unknown): number {
  const tolist: unknown = typeof generated === 'object' && generated !== null ? Reflect.get(generated, 'tolist') : undefined;
  if (typeof tolist !== 'function') {
    throw new Error('detectLanguage: generate answered no tensor');
  }
  const rows: unknown = Reflect.apply(tolist, generated, []);
  const first: unknown = Array.isArray(rows) ? rows[0] : undefined;
  const last: unknown = Array.isArray(first) ? first.at(-1) : undefined;
  // Token ids may come back as bigint from an int64 tensor.
  const token = typeof last === 'bigint' ? Number(last) : last;
  if (typeof token !== 'number') {
    throw new Error('detectLanguage: no generated token');
  }
  return token;
}
