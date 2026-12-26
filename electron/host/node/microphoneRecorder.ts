// The microphone, recorded by the system's own program, for the desktop shell on Linux: its webview has nobody to ask
// the person with, so WebKitGTK refuses the page's own `getUserMedia` (desktop/README.md). The server is a program of
// the person's on the same computer, as a recorder they start themselves would be, and it records only while the page
// reads (electron/http/microphoneRoute.ts).
//
// What comes out is dictation's own format, 16 kHz mono 16-bit little-endian samples, resampled by the sound server,
// with no header. Nothing is written to a file.
import { spawn } from 'node:child_process';
import type { Readable } from 'node:stream';
import { err, ok, type Result } from '../../../shared/core/result';
import { DICTATION_LIMITS } from '../../../shared/properties/voice/dictationLimits';

const RATE = String(DICTATION_LIMITS.sampleRateHz);

/** Tried in order. PulseAudio's program is there with PipeWire too, and ALSA's where neither is. */
const RECORDERS = [
  { command: 'parecord', args: ['--raw', `--rate=${RATE}`, '--channels=1', '--format=s16le', '--latency-msec=100', '--client-name=Webstudio'] },
  { command: 'arecord', args: ['-q', '-t', 'raw', '-f', 'S16_LE', '-r', RATE, '-c', '1'] },
] as const;

export interface MicrophoneRecording {
  readonly samples: Readable;
  readonly stop: () => void;
}

/** Starts recording; `no-recorder` where this computer has no program for it. */
export async function recordMicrophone(environment: NodeJS.ProcessEnv = process.env): Promise<Result<MicrophoneRecording, 'no-recorder'>> {
  for (const { command, args } of RECORDERS) {
    const recording = await started(command, args, environment);
    if (recording !== undefined) {
      return ok(recording);
    }
  }
  return err('no-recorder');
}

/** The running program's recording, or undefined when there is no program of that name. */
function started(command: string, args: readonly string[], environment: NodeJS.ProcessEnv): Promise<MicrophoneRecording | undefined> {
  return new Promise((resolve) => {
    const child = spawn(command, [...args], { env: environment, stdio: ['ignore', 'pipe', 'ignore'] });
    child.once('spawn', () => resolve({ samples: child.stdout, stop: () => void child.kill('SIGTERM') }));
    child.once('error', (error) => {
      console.warn(`[microphone] ${command} could not be started:`, error.message);
      resolve(undefined);
    });
  });
}
