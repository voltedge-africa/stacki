// The routes of the server's speech recogniser (shared/properties/voice/serverRecogniser.ts says what each takes and
// answers, and why the answers are not events). Reached only by a signed-in page of this server's own origin
// (editorServer.ts asks first). Where the server has no recogniser every route answers 501, and the page keeps to its
// own engine.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { SpeechRecogniser } from '../app/dictationRecogniser';
import { isDetectAudio } from '../app/dictationRecogniserProtocol';
import {
  BYTES_PER_SAMPLE,
  DETECT_WINDOWS_MAX,
  DICTATION_ROUTES,
  parseRequestLanguage,
  VAD_STATE_SIZE,
  WINDOW_BYTES_MAX,
  type RecogniserReply,
} from '../../shared/properties/voice/serverRecogniser';
import { VAD_WINDOW_SAMPLES } from '../../shared/properties/voice/vadWorkerProtocol';
import { WHISPER_MODEL_IDS, type WhisperModelId } from '../../shared/properties/voice/whisperModels';

/** Whether `pathname` is one of the recogniser's routes. */
export function isDictationRoute(pathname: string): boolean {
  return Object.values(DICTATION_ROUTES).some((route) => route === pathname);
}

export async function answerDictation(request: IncomingMessage, response: ServerResponse, url: URL, recogniser: SpeechRecogniser | undefined): Promise<void> {
  if (recogniser === undefined) {
    request.resume();
    sendEmpty(response, 501);
    return;
  }
  const method = request.method ?? 'GET';
  if (url.pathname === DICTATION_ROUTES.offer) {
    request.resume();
    sendEmpty(response, method === 'GET' || method === 'HEAD' ? 204 : 405);
    return;
  }
  const model = WHISPER_MODEL_IDS.find((id): id is WhisperModelId => id === url.searchParams.get('model'));
  if (method !== 'POST' || model === undefined) {
    request.resume();
    sendEmpty(response, method === 'POST' ? 400 : 405);
    return;
  }
  if (url.pathname === DICTATION_ROUTES.load) {
    request.resume();
    sendReply(response, await recogniser.load(model));
    return;
  }
  if (url.pathname === DICTATION_ROUTES.detect) {
    await answerDetect({ request, response, model, recogniser });
    return;
  }
  const language = parseRequestLanguage(url.searchParams.get('language') ?? undefined);
  if (language === undefined) {
    request.resume();
    sendEmpty(response, 400);
    return;
  }
  const audio = await readSamples(request, WINDOW_BYTES_MAX);
  if (audio.kind !== 'read') {
    sendEmpty(response, audio.kind === 'too-long' ? 413 : 400);
    return;
  }
  sendReply(response, await recogniser.transcribe({ model, audio: audio.samples, language }));
}

/** The body of a `detect`: the detector's state, then whole windows. */
async function answerDetect(call: {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly model: WhisperModelId;
  readonly recogniser: SpeechRecogniser;
}): Promise<void> {
  const body = await readSamples(call.request, (VAD_STATE_SIZE + DETECT_WINDOWS_MAX * VAD_WINDOW_SAMPLES) * BYTES_PER_SAMPLE);
  if (body.kind !== 'read') {
    sendEmpty(call.response, body.kind === 'too-long' ? 413 : 400);
    return;
  }
  const state = body.samples.slice(0, VAD_STATE_SIZE);
  const audio = body.samples.slice(VAD_STATE_SIZE);
  if (state.length !== VAD_STATE_SIZE || !isDetectAudio(audio)) {
    sendEmpty(call.response, 400);
    return;
  }
  sendReply(call.response, await call.recogniser.detect({ model: call.model, audio, state }));
}

type WindowRead = { readonly kind: 'read'; readonly samples: Float32Array } | { readonly kind: 'too-long' } | { readonly kind: 'not-samples' };

/** The request's body as samples. A body longer than the call takes is not read to its end. */
async function readSamples(request: IncomingMessage, bytesMax: number): Promise<WindowRead> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request) {
    const part: Buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    bytes += part.length;
    if (bytes > bytesMax) {
      request.resume();
      return { kind: 'too-long' };
    }
    chunks.push(part);
  }
  if (bytes === 0 || bytes % BYTES_PER_SAMPLE !== 0) {
    return { kind: 'not-samples' };
  }
  // Copied into memory of its own: a buffer's bytes may start anywhere in a shared pool, and a typed array of floats
  // must start on a multiple of four.
  const whole = Buffer.concat(chunks);
  const samples = new Float32Array(bytes / BYTES_PER_SAMPLE);
  new Uint8Array(samples.buffer).set(whole);
  return { kind: 'read', samples };
}

function sendReply(response: ServerResponse, reply: RecogniserReply): void {
  const body = JSON.stringify(reply);
  response
    .writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': String(Buffer.byteLength(body)), 'Cache-Control': 'no-store' })
    .end(body);
}

function sendEmpty(response: ServerResponse, status: number): void {
  response.writeHead(status, { 'Content-Length': '0', 'Cache-Control': 'no-store' }).end();
}
