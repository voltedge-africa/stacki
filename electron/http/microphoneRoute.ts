// GET /microphone: what the microphone hears, for as long as the page goes on reading, to the desktop shell's own page
// and no other (electron/host/node/microphoneRecorder.ts says why the page cannot have it itself). A browser's tab has
// the browser's microphone, behind the browser's own question, and must never get around it here.
import type { ServerResponse } from 'node:http';
import type { Result } from '../../shared/core/result';
import type { MicrophoneRecording } from '../host/node/microphoneRecorder';

export type RecordMicrophone = () => Promise<Result<MicrophoneRecording, 'no-recorder'>>;

export async function sendMicrophone(
  response: ServerResponse,
  options: { readonly client: 'tab' | 'shell'; readonly record: RecordMicrophone | undefined },
): Promise<void> {
  if (options.client !== 'shell') {
    response.writeHead(403, { 'Content-Length': '0' }).end();
    return;
  }
  const recording = await options.record?.();
  if (recording?.ok !== true) {
    response.writeHead(501, { 'Content-Length': '0' }).end();
    return;
  }
  const { samples, stop } = recording.value;
  // The page stopped listening, closed, or went while the program was starting: the recording ends with it.
  response.once('close', stop);
  if (response.destroyed) {
    stop();
    return;
  }
  response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' });
  // Said before the first sound, so the page knows the microphone is open.
  response.flushHeaders();
  samples.pipe(response);
}
