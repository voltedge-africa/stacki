// The microphone through the server, for the desktop shell on Linux, whose webview refuses the page's own
// (electron/http/microphoneRoute.ts). The samples arrive as they are heard, in dictation's own rate and format; closing
// the request ends the recording.
import { err, ok, type Result } from '../../shared/core/result';
import { PAGE_ROUTES } from '../../shared/ipc/wireProtocol';
import { DICTATION_LIMITS } from '../../shared/properties/voice/dictationLimits';

/** Hears every chunk: samples between -1 and 1, and their loudness. */
type ChunkListener = (samples: Float32Array, rms: number) => void;

const BYTES_PER_SAMPLE = 2;
const FULL_SCALE = 32_768;

/** Opens the microphone; the result closes it. */
export async function openServerMicrophone(listener: ChunkListener): Promise<Result<() => void, 'unsupported' | 'failed'>> {
  const closing = new AbortController();
  let answer: Response;
  try {
    answer = await fetch(PAGE_ROUTES.microphone, { signal: closing.signal });
  } catch {
    return err('failed');
  }
  if (!answer.ok || answer.body === null) {
    return err(answer.status === 501 ? 'unsupported' : 'failed');
  }
  void readChunks(answer.body.getReader(), listener).catch((error: unknown) => {
    if (!closing.signal.aborted) {
      console.warn('[microphone] the recording ended:', error);
    }
  });
  return ok(() => closing.abort());
}

async function readChunks(reader: ReadableStreamDefaultReader<Uint8Array>, listener: ChunkListener): Promise<void> {
  const chunkBytes = DICTATION_LIMITS.captureChunkSamples * BYTES_PER_SAMPLE;
  let chunk = new Uint8Array(chunkBytes);
  let filled = 0;
  // Ends with the recording: the page closes it, or the program does.
  for (let read = await reader.read(); read.value !== undefined; read = await reader.read()) {
    for (let taken = 0; taken < read.value.length;) {
      const part = read.value.subarray(taken, taken + chunkBytes - filled);
      chunk.set(part, filled);
      filled += part.length;
      taken += part.length;
      if (filled === chunkBytes) {
        tell(chunk, listener);
        chunk = new Uint8Array(chunkBytes);
        filled = 0;
      }
    }
  }
}

function tell(chunk: Uint8Array, listener: ChunkListener): void {
  const view = new DataView(chunk.buffer);
  const samples = new Float32Array(DICTATION_LIMITS.captureChunkSamples);
  let sum = 0;
  for (let index = 0; index < samples.length; index += 1) {
    const sample = view.getInt16(index * BYTES_PER_SAMPLE, true) / FULL_SCALE;
    samples[index] = sample;
    sum += sample * sample;
  }
  listener(samples, Math.sqrt(sum / samples.length));
}
