// Dictation in the desktop shell, measured without a person at a microphone (openspec browser-parity 7.1,
// desktop-shell 5.2, client-weight 5.2 and 7.2):
//
//   node scripts/reports/dictationReport.mts --models=<folder> [--app=<app folder>] [--display=<:n|private>]
//                                            [--model=base|small|turbo] [--idle-seconds=<n>] [--trace] [--control]
//
// What it runs is the real app (the folder `bun run app:package` makes: the shell on the system webview, the real
// server, the real page) with the real model, started by its own launcher in folders of its own, never the person's.
// One thing is a stand-in: the microphone. On Linux the server records with the system's own program
// (electron/host/node/microphoneRecorder.ts: `parecord`), so a program of that name is put first on the launch's
// PATH, which plays a recorded sentence (test/fixtures/dictation/quick-brown-fox.wav) at the pace a microphone
// would, again and again (dictation writes a sentence that repeats the last one only once, so one is what arrives).
// Everything after the recorder is what a person's dictation goes through.
//
// What it says: how long from the press to the sentence standing in the message box, which way recognised it (the
// page's own worker or the server's process), and what the page's process and the recogniser's held before the
// press, while dictating, and `--idle-seconds` (60) after the stop. It exits 1 when the sentence did not arrive
// within the bound, when the recogniser's process outlived its minute, or when the page's process kept what dictation
// brought; 2 when it could not run.
//
// `--models` names a folder that already holds the model (a data folder's `models/whisper`): the model is 100 MB or
// more and this script downloads nothing.
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { launchApp, requireAppFolder, startPrivateDisplay, type RunningApp } from './resource/appRun.mts';
import { measureApp, readProcessTable, type MemorySample } from './resource/appProcesses.mts';
import { REFERENCE_SITE, writeSite } from './resource/fixtureSite.mts';
import { inspectPage, type InspectedPage } from './resource/pageInspector.mts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const RECORDING = path.join(ROOT, 'test', 'fixtures', 'dictation', 'quick-brown-fox.wav');
/** What the recording says, as a pattern: the model may write the sentence with or without its full stop. */
const SENTENCE = /quick brown fox jumps over the lazy dog/i;
const MODELS = ['base', 'small', 'turbo'] as const;

const LIMITS = {
  /** "A few seconds" from the press to the words, with the model's first load in it. */
  wordsSecondsMax: 10,
  /** How long any one step of the session may take before the run gives up. */
  stepMsMax: 120_000,
  pollMs: 100,
  /** The page's process may keep this much of what dictation brought, 60 seconds after: its allocator's slack. */
  pageKeptMBMax: 40,
} as const;

const pause = (durationMs: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, durationMs));
const megabytes = (kilobytes: number): number => Math.round(kilobytes / 102.4) / 10;

/**
 * The program that stands in for the microphone's recorder: it writes the recording's samples to standard output in
 * 100 ms pieces at the microphone's own pace, then two seconds of silence, and starts over, until it is ended.
 */
function writeRecorder(folder: string): void {
  fs.mkdirSync(folder, { recursive: true });
  const wav = fs.readFileSync(RECORDING);
  const data = wav.indexOf('data', 12, 'latin1');
  if (data < 0) {
    throw new Error(`${RECORDING} has no data chunk`);
  }
  const samples = path.join(folder, 'recording.raw');
  fs.writeFileSync(samples, wav.subarray(data + 8, data + 8 + wav.readUInt32LE(data + 4)));
  const program = `#!${process.execPath}
const fs = require('node:fs');
const spoken = fs.readFileSync(${JSON.stringify(samples)});
// 16 kHz, 16 bits, one channel: 3,200 bytes are 100 ms.
const PIECE = 3200;
const turn = Buffer.concat([spoken, Buffer.alloc(PIECE * 20)]);
let at = 0;
const timer = setInterval(() => {
  process.stdout.write(turn.subarray(at, at + PIECE));
  at = at + PIECE >= turn.length ? 0 : at + PIECE;
}, 100);
process.stdout.on('error', () => process.exit(0));
process.on('SIGTERM', () => { clearInterval(timer); process.exit(0); });
`;
  fs.writeFileSync(path.join(folder, 'parecord'), program, { mode: 0o755 });
}

/** The page, through WebKit's inspector, with the waits this script needs. */
class Page {
  private page: InspectedPage | undefined = undefined;
  /** The port the page's inspector is served on: the launch is told it. */
  readonly port: number;

  constructor(port: number) {
    this.port = port;
  }

  async evaluate(expression: string): Promise<unknown> {
    try {
      return await (await this.connected()).evaluate(expression);
    } catch {
      // A page that started over closed its inspector: once more on a new connection.
      this.page?.close();
      this.page = undefined;
      return await (await this.connected()).evaluate(expression);
    }
  }

  /** Polls `expression` until it is true, and answers when that was. Rejects after the step's bound. */
  async until(what: string, expression: string, boundMs: number = LIMITS.stepMsMax): Promise<number> {
    const deadlineMs = performance.now() + boundMs;
    let last: unknown = undefined;
    // Ends when the expression is true, or at the deadline.
    while (performance.now() < deadlineMs) {
      try {
        last = await this.evaluate(expression);
      } catch (error: unknown) {
        last = error instanceof Error ? error.message : String(error);
      }
      if (last === true) {
        return performance.now();
      }
      await pause(LIMITS.pollMs);
    }
    throw new Error(`The page never showed ${what}; last seen: ${JSON.stringify(last)}`);
  }

  close(): void {
    this.page?.close();
    this.page = undefined;
  }

  private async connected(): Promise<InspectedPage> {
    this.page ??= await inspectPage(this.port, 30_000);
    return this.page;
  }
}

interface Held {
  /** The page's own process: the largest of the webview's. */
  readonly pageMB: number;
  readonly serverMB: number;
  /** The recogniser's process, or undefined when there is none. */
  readonly recogniserMB: number | undefined;
  readonly allMB: number;
}

/** The recogniser's process among the server's children, by the title the server gives it (or its script, where a system keeps no title). */
function recogniserPid(serverPid: number): number | undefined {
  return readProcessTable().find(
    (row) => row.parentPid === serverPid && /Webstudio Dictation|dictationRecogniserChild/.test(`${row.name} ${row.commandLine.join(' ')}`),
  )?.pid;
}

/** Whether the server still has its recording program running. */
function recorderRuns(serverPid: number): boolean {
  return readProcessTable().some((row) => row.parentPid === serverPid && /parecord/.test(`${row.name} ${row.commandLine.join(' ')}`));
}

function held(app: RunningApp): Held {
  const sample: MemorySample = measureApp(app.identity);
  const kilobytesOf = (pid: number | undefined): number | undefined => sample.processes.find((process) => process.row.pid === pid)?.pssKilobytes;
  const webviews = sample.processes.filter(({ verdict }) => verdict.kind === 'counted' && verdict.role === 'webview').map((process) => process.pssKilobytes);
  const recogniser = kilobytesOf(recogniserPid(app.identity.serverPid));
  return {
    pageMB: megabytes(Math.max(0, ...webviews)),
    serverMB: megabytes(kilobytesOf(app.identity.serverPid) ?? 0),
    recogniserMB: recogniser === undefined ? undefined : megabytes(recogniser),
    allMB: megabytes(sample.countedKilobytes),
  };
}

const MIC = `document.querySelector('button.ai-tool-button[aria-pressed]')`;
const BOX = `(document.querySelector('.ai-editor .cm-content')?.textContent ?? '')`;
const railButton = (name: string): string =>
  `[...document.querySelectorAll('.rail button')].find((button) => (button.getAttribute('aria-label') ?? '').startsWith(${JSON.stringify(name)}))`;

/** Wraps the page's `Worker` and `fetch` so that each worker's start, each of its first messages of a kind, and each request are noted. */
const TRACE = `(() => {
  if (window.dictationTrace !== undefined) { return true; }
  const trace = (window.dictationTrace = []);
  const note = (what) => trace.push({ at: Math.round(performance.now()), what });
  const RealWorker = window.Worker;
  window.Worker = class extends RealWorker {
    constructor(address, options) {
      super(address, options);
      const name = (options && options.name) || 'worker';
      note(name + ' started');
      const seen = new Set();
      this.addEventListener('message', (event) => {
        const kind = event.data && event.data.kind;
        if (!seen.has(kind)) { seen.add(kind); note(name + ' said ' + kind); }
      });
    }
  };
  const realFetch = window.fetch;
  window.fetch = (address, init) => {
    const named = String(address instanceof Request ? address.url : address).split('?')[0];
    if (!/dictation|microphone|model/.test(named)) { return realFetch(address, init); }
    note('asked ' + named);
    return realFetch(address, init).then((answer) => { note('answered ' + named + ' ' + answer.status); return answer; });
  };
  return true;
})()`;

interface Options {
  readonly trace: boolean;
  readonly app: string;
  readonly models: string;
  readonly model: (typeof MODELS)[number];
  readonly display: string;
  /** The same run with no press: what the page's process does on its own in the same time. */
  readonly control: boolean;
  readonly idleSeconds: number;
}

function readOptions(): Options {
  const { values } = parseArgs({
    options: {
      app: { type: 'string' },
      models: { type: 'string' },
      model: { type: 'string', default: 'base' },
      display: { type: 'string', default: process.env['DISPLAY'] ?? 'private' },
      'idle-seconds': { type: 'string', default: '60' },
      control: { type: 'boolean', default: false },
      trace: { type: 'boolean', default: false },
    },
  });
  const model = MODELS.find((known) => known === values.model);
  const idleSeconds = Number(values['idle-seconds']);
  if (values.models === undefined || model === undefined || !Number.isFinite(idleSeconds) || idleSeconds < 0) {
    throw new Error(
      'Usage: dictationReport.mts --models=<folder that holds the model> [--app=<app folder>] [--display=<:n|private>] [--model=base|small|turbo] [--idle-seconds=<n>]',
    );
  }
  const release = path.join(ROOT, 'release', 'desktop');
  const built = fs.existsSync(release) ? fs.readdirSync(release).find((name) => fs.existsSync(path.join(release, name, 'app.json'))) : undefined;
  const app = values.app ?? (built === undefined ? undefined : path.join(release, built));
  if (app === undefined) {
    throw new Error('No app folder: make one with `bun run app:package`, or name one with --app=<folder>');
  }
  return {
    app: path.resolve(app),
    models: path.resolve(values.models),
    model,
    display: values.display,
    idleSeconds,
    trace: values.trace,
    control: values.control,
  };
}

async function run(options: Options): Promise<number> {
  const app = requireAppFolder(options.app);
  if (!fs.existsSync(path.join(options.models, options.model))) {
    throw new Error(`${options.models} holds no ${options.model} model`);
  }
  const workFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-dictation-'));
  const ownDisplay = options.display === 'private' ? await startPrivateDisplay() : undefined;
  const display = ownDisplay?.display ?? options.display;
  let running: RunningApp | undefined = undefined;
  const page = new Page(await freePort());
  const pathBefore = process.env['PATH'];
  try {
    const site = writeSite(path.join(workFolder, REFERENCE_SITE.name), REFERENCE_SITE, {
      modulesFolder: path.join(ROOT, 'studio', 'node_modules'),
      appFolder: path.join(ROOT, 'test', 'fixtures', 'apps', 'selection-outline'),
    });
    // The model, where the server looks for it: a link, so nothing is copied and nothing of the person's is written.
    const dataFolder = path.join(workFolder, 'config', 'Webstudio');
    fs.mkdirSync(path.join(dataFolder, 'models'), { recursive: true });
    fs.symlinkSync(options.models, path.join(dataFolder, 'models', 'whisper'));
    const recorder = path.join(workFolder, 'recorder');
    writeRecorder(recorder);
    // The launch takes this process's PATH (appRun.mts), so the stand-in recorder is found before the system's.
    process.env['PATH'] = `${recorder}${path.delimiter}${pathBefore ?? ''}`;

    running = await launchApp({ app, display, workFolder, inspectPort: page.port });
    const launched = running;
    await page.until('the start screen', `document.readyState === 'complete' && typeof window.avb === 'object'`);
    // The model this run asks for, kept where the person's own choice is kept, before anything of dictation is loaded.
    await page.evaluate(
      `(localStorage.setItem('webstudio.dictation.model', ${JSON.stringify(options.model)}), localStorage.removeItem('webstudio.dictation.recogniser'), true)`,
    );
    launched.launchAgain(site.folder);
    await page.until('the project open', `document.querySelector('.structure-node .label') !== null`);
    await page.until('the AI panel’s button', `${railButton('AI chat')} !== undefined`);
    await page.evaluate(`(${railButton('AI chat')}.click(), true)`);
    await page.until('the message box and its microphone', `document.querySelector('.ai-editor .cm-content') !== null && ${MIC} !== null && !${MIC}.disabled`);
    // Settled: what the project and the panel brought is in the figure before the press, not in dictation's.
    await pause(5_000);
    const before = held(launched);

    if (options.control) {
      return await controlRun(options, launched, before);
    }

    // What the page starts and hears from its workers and the server, with the time of each, for `--trace`.
    await page.evaluate(TRACE);
    const pressedAtMs = performance.now();
    await page.evaluate(`(window.dictationTrace.push({ at: Math.round(performance.now()), what: 'press' }), ${MIC}.click(), true)`);
    const wordsAtMs = await page.until('the sentence in the message box', `${SENTENCE.toString()}.test(${BOX})`, 60_000);
    const wordsSeconds = (wordsAtMs - pressedAtMs) / 1000;
    const during = held(launched);
    const measures: unknown = await page.evaluate(`localStorage.getItem('webstudio.dictation.recogniser')`);
    const way = typeof measures === 'string' && measures.includes('"server"') ? 'server' : 'page';
    const written = String(await page.evaluate(BOX));

    await page.evaluate(`(${MIC}.getAttribute('aria-pressed') === 'true' ? ${MIC}.click() : undefined, true)`);
    await page.until('the microphone released', `${MIC}.getAttribute('aria-pressed') !== 'true'`);
    const stoppedAtMs = performance.now();
    console.log(`Dictation stopped; waiting ${String(options.idleSeconds)} s to see what is let go of…`);
    // The recogniser is asked for every second, so the moment it goes is known to the second.
    let recogniserGoneSeconds: number | undefined = undefined;
    // The page's process every ten seconds after the stop, and whether the server still records.
    const course: [seconds: number, pageMB: number, recorder: 'recording' | 'quiet'][] = [];
    // Ends after the idle time and five seconds of margin for the last decode's own minute.
    while (performance.now() - stoppedAtMs < (options.idleSeconds + 5) * 1000) {
      if (recogniserGoneSeconds === undefined && recogniserPid(launched.identity.serverPid) === undefined) {
        recogniserGoneSeconds = (performance.now() - stoppedAtMs) / 1000;
      }
      await pause(1_000);
      const sinceSeconds = Math.round((performance.now() - stoppedAtMs) / 1000);
      if (sinceSeconds % 10 === 0 && !course.some(([seconds]) => seconds === sinceSeconds)) {
        course.push([sinceSeconds, Math.round(held(launched).pageMB), recorderRuns(launched.identity.serverPid) ? 'recording' : 'quiet']);
      }
    }
    const after = held(launched);

    const line = (name: string, sample: Held): string =>
      `  ${name.padEnd(28)} page ${sample.pageMB.toFixed(1).padStart(7)} MB   server ${sample.serverMB.toFixed(1).padStart(7)} MB   recogniser ${(sample.recogniserMB === undefined ? 'none' : `${sample.recogniserMB.toFixed(1)} MB`).padStart(9)}   app ${sample.allMB.toFixed(1).padStart(7)} MB`;
    console.log(`\nDictation in the shell (${options.model}), recognised by the ${way}:`);
    console.log(`  press to the sentence        ${wordsSeconds.toFixed(1)} s   ("${written.trim()}")`);
    console.log(`  what the page measured       ${typeof measures === 'string' ? measures : 'nothing'}`);
    console.log(line('before the press', before));
    console.log(line('while dictating', during));
    console.log(line(`${String(options.idleSeconds)} s after the stop`, after));
    console.log(
      `  the recogniser's process     ${recogniserGoneSeconds === undefined ? 'still there' : `gone ${recogniserGoneSeconds.toFixed(0)} s after the stop`}`,
    );

    console.log(
      `  the page after the stop      ${course.map(([seconds, pageMB, recorder]) => `${String(seconds)} s: ${String(pageMB)} MB (${recorder})`).join(', ')}`,
    );
    if (options.trace) {
      console.log(`  trace: ${JSON.stringify(await page.evaluate('window.dictationTrace'))}`);
    }
    const failures: string[] = [];
    if (wordsSeconds > LIMITS.wordsSecondsMax) {
      failures.push(`the sentence took ${wordsSeconds.toFixed(1)} s, over ${String(LIMITS.wordsSecondsMax)} s`);
    }
    if (way === 'server' && options.idleSeconds >= 60 && after.recogniserMB !== undefined) {
      failures.push('the recogniser’s process outlived its minute');
    }
    if (options.idleSeconds >= 60 && after.pageMB - before.pageMB > LIMITS.pageKeptMBMax) {
      failures.push(`the page’s process kept ${(after.pageMB - before.pageMB).toFixed(1)} MB of what dictation brought`);
    }
    for (const failure of failures) {
      console.log(`  MISSED: ${failure}`);
    }
    return failures.length === 0 ? 0 : 1;
  } finally {
    if (pathBefore === undefined) {
      delete process.env['PATH'];
    } else {
      process.env['PATH'] = pathBefore;
    }
    page.close();
    await running?.stop().catch((error: unknown) => console.warn(error instanceof Error ? error.message : String(error)));
    ownDisplay?.close();
    fs.rmSync(workFolder, { recursive: true, force: true });
  }
}

/** A port nothing listens on now, for the page's inspector. */
/** The run with no press: the same waits, so what the page's process does on its own can be taken off dictation's figure. */
async function controlRun(options: Options, app: RunningApp, before: Held): Promise<number> {
  // About what a press takes to its sentence and stop, then the same wait as after a stop.
  await pause(10_000);
  const during = held(app);
  console.log(`No press; waiting ${String(options.idleSeconds)} s as a run with dictation does…`);
  await pause((options.idleSeconds + 5) * 1000);
  const after = held(app);
  console.log(`\nThe same run with no dictation (control):`);
  console.log(
    `  page's process: at the start ${before.pageMB.toFixed(1)} MB, 10 s on ${during.pageMB.toFixed(1)} MB, ${String(options.idleSeconds)} s after that ${after.pageMB.toFixed(1)} MB`,
  );
  return 0;
}

async function freePort(): Promise<number> {
  const { createServer } = await import('node:net');
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const address = probe.address();
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  if (address === null || typeof address !== 'object') {
    throw new Error('no free port for the inspector');
  }
  return address.port;
}

try {
  if (process.platform !== 'linux' || spawnSync('xprop', ['-version']).error !== undefined) {
    throw new Error('This report runs on Linux, with xprop installed (the launch waits for the window by it)');
  }
  process.exitCode = await run(readOptions());
} catch (error: unknown) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
}
