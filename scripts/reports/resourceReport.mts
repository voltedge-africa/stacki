#!/usr/bin/env node
// Measures the owner's five limits on the real desktop app, and fails when one is missed
// (docs/plans/thin-client.md, "The limits this must meet"; openspec resource-budget).
//
//   node scripts/reports/resourceReport.mts [--app=<app folder>] [--display=<:n>|private] [--runs=<n>] [--json=<file>]
//
//   --app            the packaged app folder (the one holding app.json). Default: release/desktop/webstudio-<version>-<system>,
//                    which `bun run app:package` makes.
//   --display        the X display the window goes to. Default: $DISPLAY; `private` starts an Xvfb of the report's own,
//                    which draws without a graphics card, so its memory figures differ from a person's screen.
//   --runs           how many runs, one after another. Default 1; the limits are kept when every run keeps them.
//   --json           where the figures are written. Default: release/reports/resource-report.json.
//
//   For trying the script out, each of which makes the result unofficial and is said in the output:
//   --idle-seconds=<n>     wait this long before reading idle memory, not 60
//   --skip-full-load       leave the full-load session out (its limit is then not measured, and the report fails)
//   --only-full-load       leave the untouched launch out: a full-load check in about two minutes (the idle and
//                          launch limits are then not measured, and the report fails)
//   --limit-idle-mb=<n> --limit-full-load-mb=<n> --limit-launch-s=<n> --limit-interactive-s=<n> --limit-open-s=<n>
//                          another limit than the owner's, to see the report fail
//
// What is measured, and how, is in scripts/reports/resource/reportSession.mts; which processes count is in
// scripts/reports/resource/appProcesses.mts. Linux only: memory is read from /proc, and the window from the X server.
// It needs `xwininfo` and `xprop`, Studio's packages for the sites' Astro (`bun run studio:install`), and nothing else:
// the page is driven through WebKit's own inspector.
//
// It exits 0 when every limit was measured and kept in every run, 1 when one was missed or not measured, and 2 when
// it could not run.

import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { isRecord } from '../../desktop/bridge/shellResult.ts';
import { requireAppFolder, startPrivateDisplay, type PrivateDisplay } from './resource/appRun.mts';
import { LARGE_SITE, REFERENCE_SITE, writeSite, type WrittenSite } from './resource/fixtureSite.mts';
import { allKept, formatVerdicts, judge, megabytesOf, OWNER_LIMITS, type LimitVerdict, type ResourceLimits } from './resource/resourceLimits.mts';
import type { MemorySample } from './resource/appProcesses.mts';
import { missingTools, runSession, type SessionResult, type SessionStep } from './resource/reportSession.mts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

interface Options {
  readonly appFolder: string;
  readonly display: string | 'private';
  readonly runs: number;
  readonly jsonFile: string;
  readonly idleSeconds: number;
  readonly fullLoad: 'run' | 'skip';
  readonly idleLaunch: 'run' | 'skip';
  readonly limits: ResourceLimits;
}

class UsageError extends Error {}

function readOptions(argv: readonly string[]): Options {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      app: { type: 'string' },
      display: { type: 'string' },
      runs: { type: 'string' },
      json: { type: 'string' },
      'idle-seconds': { type: 'string' },
      'skip-full-load': { type: 'boolean' },
      'only-full-load': { type: 'boolean' },
      'limit-idle-mb': { type: 'string' },
      'limit-full-load-mb': { type: 'string' },
      'limit-launch-s': { type: 'string' },
      'limit-interactive-s': { type: 'string' },
      'limit-open-s': { type: 'string' },
    },
  });
  const positive = (name: string, given: string | undefined, fallback: number): number => {
    if (given === undefined) {
      return fallback;
    }
    const value = Number(given);
    if (!Number.isFinite(value) || value <= 0) {
      throw new UsageError(`--${name} takes a number above 0, not ${given}`);
    }
    return value;
  };
  if (values['skip-full-load'] === true && values['only-full-load'] === true) {
    throw new UsageError('--only-full-load and --skip-full-load leave nothing to measure between them');
  }
  const display = values.display ?? process.env['DISPLAY'] ?? 'private';
  return {
    appFolder: path.resolve(values.app ?? defaultAppFolder()),
    display: display === '' ? 'private' : display,
    runs: Math.round(positive('runs', values.runs, 1)),
    jsonFile: path.resolve(values.json ?? path.join(ROOT, 'release', 'reports', 'resource-report.json')),
    idleSeconds: positive('idle-seconds', values['idle-seconds'], 60),
    fullLoad: values['skip-full-load'] === true ? 'skip' : 'run',
    idleLaunch: values['only-full-load'] === true ? 'skip' : 'run',
    limits: {
      idleMegabytes: positive('limit-idle-mb', values['limit-idle-mb'], OWNER_LIMITS.idleMegabytes),
      fullLoadMegabytes: positive('limit-full-load-mb', values['limit-full-load-mb'], OWNER_LIMITS.fullLoadMegabytes),
      launchSeconds: positive('limit-launch-s', values['limit-launch-s'], OWNER_LIMITS.launchSeconds),
      interactiveSeconds: positive('limit-interactive-s', values['limit-interactive-s'], OWNER_LIMITS.interactiveSeconds),
      openProjectSeconds: positive('limit-open-s', values['limit-open-s'], OWNER_LIMITS.openProjectSeconds),
    },
  };
}

function defaultAppFolder(): string {
  const manifest: unknown = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const version = isRecord(manifest) && typeof manifest['version'] === 'string' ? manifest['version'] : '0.0.0';
  return path.join(ROOT, 'release', 'desktop', `webstudio-${version}-${process.platform}-${process.arch}`);
}

/** A port nobody listens on now, for the page's inspector. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => (typeof address === 'object' && address !== null ? resolve(address.port) : reject(new Error('no free port'))));
    });
  });
}

/** The processes of one reading, heaviest first, then what was left out and why. */
function formatSample(title: string, sample: MemorySample | undefined): string {
  if (sample === undefined) {
    return `${title}: not measured`;
  }
  const line = (label: string, name: string, kilobytes: number): string =>
    `  ${label.padEnd(26)} ${name.padEnd(24)} ${megabytesOf(kilobytes).toFixed(1).padStart(7)} MB`;
  const counted = sample.processes.filter((process) => process.verdict.kind === 'counted').sort((first, second) => second.pssKilobytes - first.pssKilobytes);
  const excluded = sample.processes.filter((process) => process.verdict.kind === 'excluded').sort((first, second) => second.pssKilobytes - first.pssKilobytes);
  return [
    `${title}: ${megabytesOf(sample.countedKilobytes).toFixed(1)} MB in ${String(counted.length)} processes`,
    ...counted.map((process) => line(process.verdict.kind === 'counted' ? process.verdict.role : '', process.row.name, process.pssKilobytes)),
    ...excluded.map((process) =>
      line(`left out: ${process.verdict.kind === 'excluded' ? process.verdict.reason : ''}`, process.row.name, process.pssKilobytes),
    ),
  ].join('\n');
}

function sampleRecord(sample: MemorySample | undefined): unknown {
  if (sample === undefined) {
    return undefined;
  }
  return {
    countedMegabytes: megabytesOf(sample.countedKilobytes),
    excludedMegabytes: megabytesOf(sample.excludedKilobytes),
    processes: sample.processes.map((process) => ({
      pid: process.row.pid,
      name: process.row.name,
      megabytes: megabytesOf(process.pssKilobytes),
      ...(process.verdict.kind === 'counted' ? { counted: process.verdict.role } : { leftOut: process.verdict.reason }),
      command: process.command.slice(0, COMMAND_SHOWN_LENGTH),
    })),
  };
}

/**
 * Agent programs are the person's own tools and outside the limits, on one condition the report holds: the app starts
 * none before the person's first message, and the report's session sends none.
 */
function formatAgentPrograms(result: SessionResult): string {
  if (result.agentProgramsTooEarly.length === 0) {
    return 'Agent programs: none was started (the session sends no message), as it must be.';
  }
  return [
    `Agent programs: FAILED. ${String(result.agentProgramsTooEarly.length)} readings found one running before any message was sent (at most ${result.agentProgramsPeakMegabytes.toFixed(1)} MB together, outside the limits):`,
    ...result.agentProgramsTooEarly.map((found) => `  ${found}`),
  ].join('\n');
}

/** How much of a command line the record keeps: enough to say which program it is. */
const COMMAND_SHOWN_LENGTH = 200;
const STEP_ROLES = ['webview', 'server', 'shell', 'helper', 'terminal'] as const;

/** The full-load session step by step: what each kind of process held as the step ended. */
function formatSteps(steps: readonly SessionStep[]): string {
  const megabytes = (kilobytes: number): string => megabytesOf(kilobytes).toFixed(0).padStart(8);
  const rows = steps.map(({ name, sample }) => {
    const byRole = STEP_ROLES.map((role) =>
      sample.processes.reduce((sum, process) => (process.verdict.kind === 'counted' && process.verdict.role === role ? sum + process.pssKilobytes : sum), 0),
    );
    return `  ${name.slice(0, 38).padEnd(38)} ${megabytes(sample.countedKilobytes)} ${byRole.map(megabytes).join(' ')}`;
  });
  return [
    `Full load, as each step ended (MB):`,
    `  ${'step'.padEnd(38)} ${'all'.padStart(8)} ${STEP_ROLES.map((role) => role.padStart(8)).join(' ')}`,
    ...rows,
  ].join('\n');
}

function machineRecord(display: string, kind: 'private' | 'given'): Readonly<Record<string, unknown>> {
  const processors = os.cpus();
  return {
    system: `${os.type()} ${os.release()}`,
    processor: processors[0]?.model ?? 'unknown',
    cores: processors.length,
    memoryGigabytes: Math.round(os.totalmem() / 1024 ** 3),
    display: kind === 'private' ? `${display} (Xvfb of the report's own: no graphics card)` : display,
    session: process.env['XDG_SESSION_TYPE'] ?? 'unknown',
    desktop: process.env['XDG_CURRENT_DESKTOP'] ?? 'unknown',
  };
}

/** The version the app's runtime prints, with its program's name: what the figures were measured on. */
function runtimeOf(program: string): string {
  const printed = spawnSync(program, ['--version'], { encoding: 'utf8' }).stdout.trim();
  return `${path.basename(program)} ${printed}`;
}

async function main(): Promise<number> {
  const options = readOptions(process.argv.slice(2));
  if (process.platform !== 'linux') {
    throw new UsageError('The resource report runs on Linux only: it reads memory from /proc and the window from the X server.');
  }
  const missing = missingTools();
  if (missing.length > 0) {
    throw new UsageError(`Not installed: ${missing.join(', ')} (the package x11-utils has both).`);
  }
  const app = requireAppFolder(options.appFolder);
  const workFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-resource-'));
  let privateDisplay: PrivateDisplay | undefined = undefined;
  const runs: { readonly result: SessionResult; readonly verdicts: readonly LimitVerdict[] }[] = [];
  try {
    const sources = { modulesFolder: path.join(ROOT, 'studio', 'node_modules'), appFolder: path.join(ROOT, 'test', 'fixtures', 'apps', 'selection-outline') };
    const reference: WrittenSite = writeSite(path.join(workFolder, REFERENCE_SITE.name), REFERENCE_SITE, sources);
    const large: WrittenSite = writeSite(path.join(workFolder, LARGE_SITE.name), LARGE_SITE, sources);
    if (options.display === 'private') {
      privateDisplay = await startPrivateDisplay();
    }
    const display = privateDisplay?.display ?? options.display;
    const machine = machineRecord(display, privateDisplay === undefined ? 'given' : 'private');
    console.log(`Resource report: ${app.folder}`);
    console.log(`  version ${app.version}, server runtime ${runtimeOf(app.serverCommand[0])}, display ${String(machine['display'])}`);
    console.log(
      `  reference site: ${String(reference.files)} files; large site: ${String(large.files)} files, ${String(Math.round(large.bytes / 1024))} KB of source\n`,
    );

    for (let run = 1; run <= options.runs; run += 1) {
      console.log(`Run ${String(run)} of ${String(options.runs)}`);
      const result = await runSession({
        app,
        display,
        // Each run starts from nothing: its own settings, cache and webview data.
        workFolder: path.join(workFolder, `run-${String(run)}`),
        inspectPort: await freePort(),
        idleSeconds: options.idleSeconds,
        referenceSite: reference.folder,
        largeSite: large.folder,
        fullLoad: options.fullLoad,
        idleLaunch: options.idleLaunch,
        log: (line) => console.log(`  ${line}`),
      });
      const verdicts = judge(result.measurements, options.limits);
      runs.push({ result, verdicts });
      console.log('');
      console.log(formatVerdicts(verdicts));
      console.log('');
      console.log(formatSample('Idle, start screen', result.idleStartScreen));
      console.log(formatSample('Idle, project open', result.idleProject));
      console.log(formatSample('Full load, at its peak', result.fullLoadPeak));
      console.log(formatAgentPrograms(result));
      if (result.fullLoadSteps.length > 0) {
        console.log(formatSteps(result.fullLoadSteps));
      }
      for (const note of result.notes) {
        console.log(`  note: ${note}`);
      }
      console.log('');
    }

    const kept = runs.every((run) => allKept(run.verdicts) && run.result.agentProgramsTooEarly.length === 0);
    const customLimits = JSON.stringify(options.limits) !== JSON.stringify(OWNER_LIMITS);
    const official = !customLimits && options.idleSeconds === 60 && options.fullLoad === 'run' && options.idleLaunch === 'run' && privateDisplay === undefined;
    fs.mkdirSync(path.dirname(options.jsonFile), { recursive: true });
    fs.writeFileSync(
      options.jsonFile,
      `${JSON.stringify(
        {
          measuredAt: new Date().toISOString(),
          official,
          kept,
          machine,
          app: { folder: app.folder, version: app.version, serverRuntime: runtimeOf(app.serverCommand[0]) },
          limits: options.limits,
          sites: {
            reference: { files: reference.files, bytes: reference.bytes, shape: reference.shape },
            large: { files: large.files, bytes: large.bytes, shape: large.shape },
          },
          runs: runs.map(({ result, verdicts }) => ({
            verdicts,
            measurements: result.measurements,
            windowShownSeconds: result.windowShownSeconds,
            firstFrameSeconds: result.firstFrameSeconds,
            fullLoadSamples: result.fullLoadSamples,
            idleStartScreen: sampleRecord(result.idleStartScreen),
            idleProject: sampleRecord(result.idleProject),
            fullLoadPeak: sampleRecord(result.fullLoadPeak),
            agentProgramsTooEarly: result.agentProgramsTooEarly,
            agentProgramsPeakMegabytes: result.agentProgramsPeakMegabytes,
            fullLoadSteps: result.fullLoadSteps.map((step) => ({ name: step.name, held: sampleRecord(step.sample) })),
            notes: result.notes,
          })),
        },
        undefined,
        2,
      )}\n`,
    );
    if (runs.length > 1) {
      const peaks = runs.flatMap((run) => (run.result.measurements.fullLoadPeakMegabytes === undefined ? [] : [run.result.measurements.fullLoadPeakMegabytes]));
      if (peaks.length > 1) {
        const spread = (Math.max(...peaks) - Math.min(...peaks)) / Math.min(...peaks);
        console.log(
          `Full load over ${String(peaks.length)} runs: ${peaks.map((peak) => peak.toFixed(1)).join(', ')} MB; the highest is ${(spread * 100).toFixed(1)} % over the lowest.`,
        );
      }
    }
    if (!official) {
      console.log('Not an official result: it was run with other limits, a shorter idle wait, without the full-load session or on a private display.');
    }
    console.log(
      kept
        ? `Every limit was kept in ${String(runs.length)} run${runs.length === 1 ? '' : 's'}.`
        : 'A limit was missed or not measured, or an agent program ran before a message was sent.',
    );
    console.log(`Figures: ${options.jsonFile}`);
    return kept ? 0 : 1;
  } finally {
    privateDisplay?.close();
    fs.rmSync(workFolder, { recursive: true, force: true });
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  },
);
