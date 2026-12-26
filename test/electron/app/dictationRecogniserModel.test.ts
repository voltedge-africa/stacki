// Goal: a spoken sentence becomes its words on the server's way within a few seconds: the recogniser process loads
// the real model on this computer's native runtime, decodes a recording, and is gone a minute after.
// Method: the built recogniser process, forked as the server forks it, on a recorded sentence
// (fixtures/dictation/quick-brown-fox.wav: 4.1 s of 16 kHz mono speech, made with a text-to-speech voice) and the
// smallest pinned model. The model is 100 MB and the gate stays offline, so this suite runs where a model is already
// on disk: WEBSTUDIO_DICTATION_MODELS names the folder that holds it (a data folder's `models/whisper`), and without it
// the suite is skipped with that reason. Time is measured on the system's clock, because the time is what is asked;
// the minute after is run out by hand.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'vite-plus/test';
import { createSpeechRecogniser, forkRecogniser, RECOGNISER_IDLE_MS } from '#dist/electron/app/dictationRecogniser.js';
import { modelDirectory } from '#dist/electron/app/dictationStore.js';
import { WHISPER_MODELS } from '#dist/shared/properties/voice/whisperModels.js';
import { repoPath } from '../../helpers/sources.ts';

const MODELS = process.env['WEBSTUDIO_DICTATION_MODELS'];
const MODEL = 'base';
/** "A few seconds", with room for a computer that is busy with the rest of the gate. */
const FEW_SECONDS_MS = 15_000;

const installed = MODELS !== undefined && fs.existsSync(path.join(modelDirectory(path.resolve(MODELS), WHISPER_MODELS[MODEL]), 'verified.json'));

/** The samples of a 16-bit mono WAV file, as the floats dictation hears. */
function samplesOf(file: string): Float32Array {
  const bytes = fs.readFileSync(file);
  const data = bytes.indexOf('data', 12, 'latin1');
  assert.ok(data > 0, 'the recording has a data chunk');
  const length = bytes.readUInt32LE(data + 4);
  const samples = new Float32Array(length / 2);
  for (let index = 0; index < samples.length; index += 1) {
    samples[index] = bytes.readInt16LE(data + 8 + index * 2) / 32_768;
  }
  return samples;
}

test.skipIf(!installed)('a recorded sentence becomes its words within a few seconds, and the process is gone a minute after', async (context) => {
  assert.ok(MODELS !== undefined);
  let fireIdle: () => void = () => assert.fail('no minute is being counted');
  const pids: number[] = [];
  const exits: Promise<void>[] = [];
  const recogniser = createSpeechRecogniser({
    start: () => {
      const process = forkRecogniser(repoPath('dist/electron/app/dictationRecogniserChild.js'));
      assert.ok(process.pid !== undefined);
      pids.push(process.pid);
      exits.push(new Promise((resolve) => process.onExit(resolve)));
      return process;
    },
    modelRoot: () => path.resolve(MODELS),
    // Only the minute is in the suite's hands: a request's own time bound never comes due here.
    clock: {
      setTimer: (task, delayMs) => {
        if (delayMs === RECOGNISER_IDLE_MS) {
          fireIdle = task;
        }
        return () => undefined;
      },
    },
  });
  context.onTestFinished(() => recogniser.end());

  const audio = samplesOf(repoPath('test/fixtures/dictation/quick-brown-fox.wav'));
  const startedMs = performance.now();
  const loaded = await recogniser.load(MODEL);
  assert.equal(loaded.kind, 'loaded', JSON.stringify(loaded));
  const heard = await recogniser.transcribe({ model: MODEL, audio, language: 'auto' });
  const firstMs = performance.now() - startedMs;
  assert.ok(heard.kind === 'transcribed', JSON.stringify(heard));
  assert.equal(heard.text, 'The quick brown fox jumps over the lazy dog.');
  assert.equal(heard.language, 'en', 'the language is heard, not assumed');
  assert.ok(firstMs < FEW_SECONDS_MS, `from nothing to the words took ${String(Math.round(firstMs))} ms`);

  // The same sentence again, on a model that is held: what every phrase after the first costs.
  const againMs = performance.now();
  const again = await recogniser.transcribe({ model: MODEL, audio, language: 'en' });
  assert.ok(again.kind === 'transcribed' && again.text === heard.text);
  const phraseMs = performance.now() - againMs;
  assert.ok(phraseMs < FEW_SECONDS_MS, `a phrase took ${String(Math.round(phraseMs))} ms`);
  const [pid] = pids;
  assert.ok(pid !== undefined);
  const held = Number(
    /^Pss:\s+(\d+) kB/m.exec(fs.existsSync(`/proc/${String(pid)}/smaps_rollup`) ? fs.readFileSync(`/proc/${String(pid)}/smaps_rollup`, 'utf8') : '')?.[1] ??
      Number.NaN,
  );
  console.info(
    `[dictation] server way, model ${MODEL}: load ${String(loaded.kind === 'loaded' ? loaded.loadMs : -1)} ms, first words after ${String(Math.round(firstMs))} ms, ` +
      `a phrase ${String(Math.round(phraseMs))} ms (decode ${String(again.decodeMs)} ms), the process held ${Number.isNaN(held) ? 'not measured' : `${String(Math.round(held / 1024))} MB`}`,
  );

  // The voice detector, in the same process: speech in the recording, none in silence.
  const loudest = async (samples: Float32Array): Promise<number> => {
    let state = new Float32Array(256);
    let highest = 0;
    for (let at = 0; at + 512 <= samples.length; at += 31 * 512) {
      const windows = samples.slice(at, at + Math.min(31 * 512, Math.floor((samples.length - at) / 512) * 512));
      const detected = await recogniser.detect({ model: MODEL, audio: windows, state });
      assert.ok(detected.kind === 'detected', JSON.stringify(detected));
      state = Float32Array.from(detected.state);
      highest = Math.max(highest, ...detected.values);
    }
    return highest;
  };
  assert.ok((await loudest(audio)) > 0.9, 'the detector hears the sentence');
  assert.ok((await loudest(new Float32Array(16_000))) < 0.2, 'and nothing in silence');

  // A minute after the last request the process, and with it the model and the runtime, is gone.
  fireIdle();
  assert.equal(recogniser.running(), false);
  await exits[0];
  assert.throws(() => process.kill(pid, 0), 'the process is gone from the system');
});
