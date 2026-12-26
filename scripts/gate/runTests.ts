#!/usr/bin/env node
// The gate: builds, static checks, then every test suite under test/.
//
// The full gate's order: the builds; then Studio's verify starts and runs beside everything after it,
// because it is the longest step (about six minutes) and nothing in the suites reads what it checks;
// the short desktop checks run beside it, and a failure among them stops the gate before the suites;
// then the pool and window suites, still beside Studio's verify; then the gate waits for Studio's
// verify, because the `alone` suites measure timing and must have nothing beside them; then those.
// The gate passes only if every check and every suite passed. The checks-only runs (`--checks=…`)
// keep the plain order: every chosen check side by side, then stop.
//
//   bun run test                         everything: the full gate CI runs
//   bun run test hoverCost electron/  suites by name, or every suite under a folder
//   bun run test --list               the suites, without running them
//   bun run test --jobs=4             at most four suites at once
//   bun run test --electron-jobs=2    at most two suites that open Electron windows at once
//   bun run test --browser-jobs=2     at most two suites that drive a headless browser at once
//   bun run test --shard=2/4          the full gate's builds and only shard 2 of 4's suites, no static
//                                    checks (testShard.ts), for CI's matrix
//   bun run test --checks=all         the full gate's builds and static checks, no suites; CI runs
//                --checks=desktop    every check but Studio's verify, and --checks=studio that alone:
//                --checks=studio     with the shards, exactly the full gate
//
// A full, unsharded run that passes writes a marker for the tree it built (gateMarker.ts), which
// lets the pre-push hook skip running the identical gate on the identical tree again.
//
// Naming suites builds what they load over the existing tree and skips the
// clean and the whole-tree static checks (gatePlan.ts says why); the stop hook
// and `bun run check:changed` check changed files.
//
// Suites are found by name (testDiscovery.ts); the few that need a different
// runner, Node flags, the renderer bundle or to run alone say so in
// testSuites.ts. Vitest runs them (testConfig.mts): each in a process of its
// own, whether it is Vitest tests or a program that exits with a code.

import { spawn } from 'node:child_process';
import fs = require('node:fs');
import os = require('node:os');
import path = require('node:path');
import { gatePlanFor, targetedNotice, type BuildStage, type ChecksPart } from './gatePlan';
import {
  parseBrowserJobs,
  parseElectronJobs,
  parseJobs,
  POOL_LIMITS,
  runTestCommand,
  runTestPool,
  stopTestPool,
  type TestCommand,
  type TestOutcome,
} from './testPool';
import { repositoryRoot } from '../lib/repoRoot';
import { discoverTestFiles, laneOf, selectSuites, suitesFor, type SuiteLane } from './testDiscovery';
import { outcomesFor, readOutcomes, TEST_RUN_FOLDER, writeSelection, type SuiteOutcome } from './testRun';
import { flushAndExit } from './flushExit';
import { judgeQuarantine } from './quarantine';
import { gateVersion, markerFolder, workingTreeHash, writeMarker } from './gateMarker';
import { parseShard, suitesInShard, type Shard } from './testShard';

const root = repositoryRoot();
const flags = process.argv.slice(2).filter((argument) => argument.startsWith('--'));
const unknownFlags = flags.filter(
  (flag) =>
    !flag.startsWith('--jobs=') &&
    !flag.startsWith('--electron-jobs=') &&
    !flag.startsWith('--browser-jobs=') &&
    !flag.startsWith('--shard=') &&
    !flag.startsWith('--checks=') &&
    flag !== '--list',
);
if (unknownFlags.length > 0) {
  console.error(
    `Unknown flag: ${unknownFlags.join(', ')} (supported: --jobs=<n>, --electron-jobs=<n>, --browser-jobs=<n>, --shard=<k>/<n>, --checks=<all|desktop|studio>, --list)`,
  );
  process.exit(1);
}
const shardFlag = flags.find((flag) => flag.startsWith('--shard='));
const shardParsed = shardFlag === undefined ? undefined : parseShard(shardFlag.slice('--shard='.length));
if (typeof shardParsed === 'string') {
  console.error(shardParsed);
  process.exit(1);
}
const shard: Shard | undefined = shardParsed;
const checksFlag = flags.find((flag) => flag.startsWith('--checks='))?.slice('--checks='.length);
const CHECKS_PARTS: Readonly<Record<string, ChecksPart>> = { all: 'checks-all', desktop: 'checks-desktop', studio: 'checks-studio' };
const checksPart: ChecksPart | undefined = checksFlag === undefined ? undefined : CHECKS_PARTS[checksFlag];
if (checksFlag !== undefined && checksPart === undefined) {
  console.error('--checks takes all, desktop or studio.');
  process.exit(1);
}
const checksOnly = checksPart !== undefined;
if (checksOnly && (shard !== undefined || process.argv.slice(2).some((argument) => !argument.startsWith('--')))) {
  console.error('--checks runs the builds and static checks of the full gate; it takes no shard and no suites.');
  process.exit(1);
}
const jobs = parseJobs(flags.find((flag) => flag.startsWith('--jobs='))?.slice('--jobs='.length), os.availableParallelism());
const electronJobs = parseElectronJobs(flags.find((flag) => flag.startsWith('--electron-jobs='))?.slice('--electron-jobs='.length), jobs);
const browserJobs = parseBrowserJobs(flags.find((flag) => flag.startsWith('--browser-jobs='))?.slice('--browser-jobs='.length), jobs);
const queries = process.argv.slice(2).filter((argument) => !argument.startsWith('--'));
if (shard !== undefined && queries.length > 0) {
  console.error('--shard splits the full gate; it cannot be combined with named suites.');
  process.exit(1);
}
const allSuites = suitesFor(discoverTestFiles(root));
// With no suite named, a run is every suite: there is one tier (the nightly tier was removed on 2026-12-24).
const matched = queries.length > 0 ? selectSuites(allSuites, queries) : { selected: allSuites, unmatched: [] };
const unmatched = matched.unmatched;
const selected = shard === undefined ? matched.selected : suitesInShard(matched.selected, shard);
if (selected.length === 0 || unmatched.length > 0) {
  console.error(`No test suite matches: ${unmatched.join(', ')} (bun run test --list)`);
  process.exit(1);
}
// How many of the selected suites each lane holds (testConfig.mts): a lane with none starts no Vitest run and holds no jobs.
const laneSizes: Readonly<Record<SuiteLane, number>> = (() => {
  const sizes: Record<SuiteLane, number> = { pool: 0, electron: 0, browser: 0, alone: 0 };
  for (const suite of selected) {
    sizes[laneOf(root, suite)] += 1;
  }
  return sizes;
})();
if (flags.includes('--list')) {
  console.log(selected.map((suite) => `${suite.name}  (${suite.file})`).join('\n'));
  process.exit(0);
}

const startedMs = Date.now();
const failed: string[] = [];
// The expiring quarantine (quarantine.ts): judged on every run, so an expired or invalid entry
// fails Check on every platform; a valid entry's failure is reported and tolerated.
const quarantineFile = path.join(root, 'scripts', 'gate', 'quarantine.json');
const quarantineVerdict = judgeQuarantine(
  fs.existsSync(quarantineFile) ? fs.readFileSync(quarantineFile, 'utf8') : '{"entries":[]}',
  new Set(allSuites.map((suite) => suite.name)),
  new Date().toISOString().slice(0, 10),
);
if (quarantineVerdict.problems.length > 0) {
  console.error(`[gate] The quarantine is invalid:\n  ${quarantineVerdict.problems.join('\n  ')}`);
  process.exit(1);
}
for (const entry of quarantineVerdict.entries) {
  console.log(`[gate] Quarantined until ${entry.expires}: ${entry.suite} (${entry.owner}: ${entry.reason})`);
}
const pathValue = process.env['PATH'] ?? '';
const environment = {
  ...process.env,
  PATH: `${path.join(root, 'node_modules', '.bin')}${path.delimiter}${pathValue}`,
};
const node = process.execPath;
const vitePlus = path.join(root, 'node_modules', 'vite-plus', 'bin', 'vp');
const typeScript = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc');
const plan = gatePlanFor(
  shard !== undefined ? { queries, selected, shard } : checksPart !== undefined ? { queries, selected, part: checksPart } : { queries, selected },
);
// Taken before anything runs, compared after: a marker names only a tree that held still (gateMarker.ts).
const treeHashAtStart = plan.kind === 'full' && shard === undefined && !checksOnly ? workingTreeHash(root) : undefined;
// Node >= 22.18 strips types itself (package.json engines).
const cleanCommand: TestCommand = {
  name: 'build:clean',
  command: node,
  argumentsList: [path.join(root, 'scripts/build/cleanBuild.mts')],
};
const buildArguments: Readonly<Record<BuildStage, readonly string[]>> = {
  'build:contracts': [typeScript, '-p', path.join('shared', 'tsconfig.json')],
  'build:electron': [typeScript, '-p', path.join('electron', 'tsconfig.json')],
  'build:scripts': [typeScript, '-p', path.join('scripts', 'tsconfig.build.json')],
  // The two runtime scripts are type-checked here and bundled after (BUNDLED).
  'build:morph': [typeScript, '-p', path.join('electron', 'tsconfig.morph.json'), '--noEmit'],
  'build:preload': [typeScript, '-p', path.join('electron', 'tsconfig.preload.json'), '--noEmit'],
  'stage:runtime': [path.join(root, 'dist/scripts/build/stageRuntime.js')],
  'build:web': [vitePlus, 'build'],
};
// A targeted run keeps the tree, so its TypeScript emits are incremental. The
// build info lives inside dist/, beside the outputs it describes: anything
// that deletes the outputs (build:clean, every packaging path) deletes it too,
// so tsc can never skip an emit whose output is gone. The full gate starts
// clean and stays cold, as CI is.
const INCREMENTAL_STAGES: ReadonlySet<BuildStage> = new Set(['build:contracts', 'build:electron', 'build:morph', 'build:preload']);
// The stages whose output esbuild writes, each into one file the runtime loads
// whole (scripts/build/bundleClients.ts), after tsc has type-checked it.
const BUNDLED: ReadonlyMap<BuildStage, string> = new Map([
  ['build:morph', 'morph'],
  ['build:preload', 'preload'],
]);
// A stage's commands, run in order; the stage fails at the first that fails.
const buildCommands = (stage: BuildStage): readonly TestCommand[] => {
  const client = BUNDLED.get(stage);
  if (client === undefined) {
    return [buildCommand(stage)];
  }
  const bundler = path.join(root, 'dist/scripts/build/bundleClients.js');
  return [buildCommand(stage), { name: `${stage} (bundle)`, command: node, argumentsList: [bundler, client], rssBytesMax: POOL_LIMITS.staticCheckRssBytesMax }];
};
const buildCommand = (stage: BuildStage): TestCommand => {
  const argumentsList = buildArguments[stage];
  if (plan.kind === 'targeted' && INCREMENTAL_STAGES.has(stage)) {
    const buildInfo = path.join(root, 'dist', '.tsbuildinfo', `${stage.slice('build:'.length)}.tsbuildinfo`);
    const incremental = ['--incremental', '--tsBuildInfoFile', buildInfo];
    return { name: stage, command: node, argumentsList: [...argumentsList, ...incremental], rssBytesMax: POOL_LIMITS.staticCheckRssBytesMax };
  }
  // Compilers and bundlers hold the whole program, so they get the static checks' memory bound.
  return { name: stage, command: node, argumentsList, rssBytesMax: POOL_LIMITS.staticCheckRssBytesMax };
};
// The checks only read what the builds produced, so they run side by side. The six whose verdict rests on files alone
// run as cached Vite+ tasks (runTasks.mts holds their commands): a check whose inputs did not change replays its pass.
const staticChecks: readonly TestCommand[] = [
  {
    name: 'studio verify',
    command: node,
    argumentsList: [vitePlus, 'run', 'gate:studio-verify'],
    timeoutMs: POOL_LIMITS.studioVerifyMsMax,
    rssBytesMax: POOL_LIMITS.staticCheckRssBytesMax,
  },
  {
    name: 'tsc --noEmit',
    command: node,
    argumentsList: [vitePlus, 'run', 'gate:tsc'],
    rssBytesMax: POOL_LIMITS.staticCheckRssBytesMax,
  },
  {
    // The scripts emit CommonJS, so their build config cannot hold
    // verbatimModuleSyntax; this check-only program holds the full flag set.
    name: 'tsc scripts',
    command: node,
    argumentsList: [vitePlus, 'run', 'gate:tsc-scripts'],
    rssBytesMax: POOL_LIMITS.staticCheckRssBytesMax,
  },
  {
    name: 'lint',
    command: node,
    argumentsList: [vitePlus, 'run', 'gate:lint'],
    rssBytesMax: POOL_LIMITS.staticCheckRssBytesMax,
  },
  {
    // Line width, shell scripts, test headers, the dependency record, one
    // lockfile, agent instructions, assertion density.
    name: 'policy scan',
    command: node,
    argumentsList: [vitePlus, 'run', 'gate:policy'],
  },
  {
    name: 'format',
    command: node,
    // formatTree.mts names the files through git, so a local exclude list is honoured (issue #78).
    argumentsList: [vitePlus, 'run', 'gate:format'],
  },
  {
    name: 'adapter-surface',
    command: node,
    argumentsList: [path.join(root, 'dist/scripts/gate/adapterSurface.js')],
  },
  {
    // Knip: unused files held at 0, unused exports and types at scripts/gate/deadCodeBaseline.json (only shrinks).
    name: 'dead-code',
    command: node,
    argumentsList: [path.join(root, 'dist/scripts/gate/deadCode.js')],
    rssBytesMax: POOL_LIMITS.staticCheckRssBytesMax,
  },
  {
    // Fixed pauses and absolute-millisecond bounds in test code, against their expiring
    // allowlist (testTimingScan.ts): the two patterns behind the suites that failed only on
    // loaded runners. A grep over the test files: a second or two.
    name: 'test-timing',
    command: node,
    argumentsList: [path.join(root, 'dist/scripts/gate/testTimingScan.js')],
  },
];

// The checks a run holds: all of them, or CI's two halves. Studio's verify is the long one, so CI
// gives it a job of its own; the halves together are exactly the full list.
function checksFor(part: ChecksPart | undefined): readonly TestCommand[] {
  switch (part) {
    case undefined:
    case 'checks-all':
      return staticChecks;
    case 'checks-desktop':
      return staticChecks.filter((check) => check.name !== 'studio verify');
    case 'checks-studio':
      return staticChecks.filter((check) => check.name === 'studio verify');
    default: {
      const exhaustive: never = part;
      return exhaustive;
    }
  }
}

const names = selected.map((suite) => suite.name);
// The checks that run beside the suites in a full run (Studio's verify): their names while they run,
// emptied when they settle, so every early exit can say what it stopped unjudged.
let besideChecksRunning: readonly string[] = [];
// Their outcomes, once started; awaited before the `alone` suites and judged in `summarize`.
let besideChecks: Promise<readonly TestOutcome[]> | undefined;
// The names of the beside checks that failed, filled when they settle.
const checkFailures: string[] = [];
process.on('SIGINT', () => {
  // Vitest is in this process's group, so the terminal has already told it to stop. The checks run
  // in groups of their own (testPool.ts), so they are stopped here, Studio's verify among them.
  noteBesideChecksStopped();
  stopTestPool();
  // The browser lane's Vitest runs in a group of its own (runVitest), which the terminal does not reach.
  sweepOwnGroups();
  process.exit(130);
});
// The groups of the Vitest runs started in a group of their own, while they run.
const ownGroups = new Set<number>();
process.once('exit', sweepOwnGroups);

/** Kills every process left in the groups of Vitest runs started in a group of their own. */
function sweepOwnGroups(): void {
  for (const group of ownGroups) {
    killGroup(group);
  }
}

function killGroup(group: number): void {
  try {
    process.kill(-group, 'SIGKILL');
  } catch {
    // ESRCH: nothing is left in the group, which is the usual end.
  }
}
let testsStartedMs = Date.now();

// A check's output is shown when it finishes (lint warnings included), so checks running side by
// side, and Studio's verify finishing among the suites, never interleave line by line.
function reportCheck(outcome: TestOutcome): void {
  const seconds = (outcome.durationMs / 1000).toFixed(1);
  console.log(`\n[gate] ${outcome.name} ${outcome.passed ? 'done' : 'FAILED'} in ${seconds}s`);
  console.log(outcome.output);
}

// Any failure stops the gate before the tests, as a failed build does. Leaving through
// `flushAndExit` stops a beside check still running too: the pool's exit handler kills every group
// it started (testPool.ts), so no Studio process outlives the gate.
async function runStaticChecks(chosen: readonly TestCommand[], checkJobs: number): Promise<void> {
  const options = { cwd: root, environment, jobs: Math.max(1, Math.min(checkJobs, chosen.length)) };
  const outcomes = await runTestPool(chosen, options, reportCheck);
  const failures = outcomes.filter((outcome) => !outcome.passed);
  if (failures.length > 0) {
    console.error(`\nStatic gate failed: ${failures.map((outcome) => outcome.name).join(', ')}`);
    noteBesideChecksStopped();
    await flushAndExit(1);
  }
}

// Start the checks that run beside the suites. One job slot each: Studio's verify is one command,
// and it holds its slot until it settles, so the desktop checks and the pool suites start with one
// fewer job while it may still run (see `runSuites`). Its time and memory bounds are its own
// (`studioVerifyMsMax`, `staticCheckRssBytesMax`), as before.
function startBesideChecks(chosen: readonly TestCommand[]): void {
  besideChecksRunning = chosen.map((check) => check.name);
  const options = { cwd: root, environment, jobs: Math.max(1, chosen.length) };
  const chosenNames = besideChecksRunning;
  besideChecks = runTestPool(chosen, options, reportCheck).then(
    (outcomes) => {
      besideChecksRunning = [];
      checkFailures.push(...outcomes.filter((outcome) => !outcome.passed).map((outcome) => outcome.name));
      return outcomes;
    },
    // The pool refuses a command before spawning it (a bad bound). Nothing awaits this promise until the
    // `alone` suites, so the refusal is recorded here as a failed check rather than left unhandled.
    (error: unknown) => {
      besideChecksRunning = [];
      console.error(error);
      checkFailures.push(...chosenNames);
      return [];
    },
  );
}

// Said on every early exit while a beside check runs, so a check killed unjudged is never mistaken
// for one that passed.
function noteBesideChecksStopped(): void {
  if (besideChecksRunning.length > 0) {
    console.error(`[gate] Stopped before it finished, so not judged: ${besideChecksRunning.join(', ')}`);
  }
}

// A build's output is shown when it finishes, so the chain and the builds
// beside it never interleave on the terminal.
function reportBuild(outcome: TestOutcome): void {
  const seconds = (outcome.durationMs / 1000).toFixed(1);
  console.log(`\n[gate] ${outcome.name} ${outcome.passed ? 'done' : 'FAILED'} in ${seconds}s`);
  const output = outcome.output.trimEnd();
  if (output !== '') {
    console.log(output);
  }
}

// The chain stops at its first failure: each stage reads what the one before
// it wrote.
async function runChain(stages: readonly BuildStage[]): Promise<readonly TestOutcome[]> {
  const options = { cwd: root, environment, jobs: 1 };
  const outcomes: TestOutcome[] = [];
  for (const command of stages.flatMap(buildCommands)) {
    const outcome = await runTestCommand(command, options);
    reportBuild(outcome);
    outcomes.push(outcome);
    if (!outcome.passed) {
      break;
    }
  }
  return outcomes;
}

// Any failed build stops the gate before the checks and the suites.
async function runBuilds(): Promise<void> {
  if (plan.kind === 'full') {
    const clean = await runTestCommand(cleanCommand, { cwd: root, environment, jobs: 1 });
    reportBuild(clean);
    if (!clean.passed) {
      console.error('\nStatic gate failed: build:clean');
      await flushAndExit(1);
    }
  } else {
    console.log(targetedNotice(plan));
  }
  const besideJobs = Math.min(Math.max(plan.beside.length, 1), POOL_LIMITS.jobsMax);
  const besideOptions = { cwd: root, environment, jobs: besideJobs };
  const [chain, beside] = await Promise.all([runChain(plan.chain), runTestPool(plan.beside.flatMap(buildCommands), besideOptions, reportBuild)]);
  const failures = [...chain, ...beside].filter((outcome) => !outcome.passed);
  if (failures.length > 0) {
    console.error(`\nStatic gate failed: ${failures.map((outcome) => outcome.name).join(', ')}`);
    await flushAndExit(1);
  }
}

async function runGate(): Promise<readonly SuiteOutcome[]> {
  const buildsStartedMs = Date.now();
  await runBuilds();
  console.log(`\n[gate] builds done in ${((Date.now() - buildsStartedMs) / 1000).toFixed(1)}s`);
  if (plan.staticChecks === 'run' && checksOnly) {
    // CI's checks-only jobs end after their checks, so nothing waits on them: they run side by side, as before.
    await runStaticChecks(checksFor(checksPart), jobs);
  } else if (plan.staticChecks === 'run') {
    // The full gate: Studio's verify starts now and runs beside the rest (the header says why); the
    // desktop checks take the slots it leaves, and a failure among them stops the gate before the suites.
    // A Studio failure, even one that comes before the suites start, stops nothing: it fails the gate in
    // `summarize`, after the suites have given their result too.
    const beside = checksFor('checks-studio');
    startBesideChecks(beside);
    await runStaticChecks(checksFor('checks-desktop'), jobs - beside.length);
  } else if (shard !== undefined) {
    console.log(`\n[gate] Shard ${shard.index}/${shard.count}: the static checks run in their own jobs (--checks=desktop and --checks=studio).`);
  }
  if (checksOnly) {
    console.log('\n[gate] Checks only: builds and static checks passed; the suites run in the shards.');
    return [];
  }
  testsStartedMs = Date.now();
  console.log(
    `\n[gate] ${names.length} test suites, ${jobs} at a time, ${laneSizes.electron === 0 ? 0 : electronJobs} of them with Electron windows, ` +
      `${laneSizes.browser === 0 ? 0 : browserJobs} in a browser`,
  );
  const outcomes = await runSuites();
  failed.push(...outcomes.filter((outcome) => !outcome.passed).map((outcome) => outcome.name));
  return outcomes;
}

// The suites run in Vitest's four projects (testConfig.mts): `pool`, the suites that open no window and start no
// browser; `electron`, the ones that open Electron windows; `browser`, the ones that drive a headless browser; and
// `alone`, the timing suites that must have nothing beside them. `pool`, `electron` and `browser` run at the same time,
// as Vitest runs of their own, and `alone` after them. Why separate runs: Vitest refuses projects with different
// `maxWorkers` in one `sequence.groupOrder`, so inside one run the capped lanes could only start after the last pool
// suite, and they took about half the suites' wall time on their own. `--jobs` stays the total of suites at once: the
// pool takes what the capped lanes leave, and a lane with no selected suite starts no run and holds no jobs (the
// `electron` lane is empty since the browser suites left Electron). Each run prints each suite's line as it finishes
// (gateReporter.mts) and writes its outcomes in a folder of its own (testRun.ts), merged here.
//
// In a full run Studio's verify may still be running: the pool gives up one job per beside check for its
// whole run, because a Vitest run's worker count is fixed when it starts and cannot grow back when Studio
// finishes. The pool keeps at least one job, so `--jobs` at or below the capped lanes' jobs plus one runs one
// more process than asked while Studio runs. A suite that fails does not stop Studio's verify: the gate
// waits for it (its verdict is part of the result, and `alone` needs it finished), and a Studio failure
// does not stop the suites, so both results are reported.
async function runSuites(): Promise<readonly SuiteOutcome[]> {
  const reserved = (laneSizes.electron > 0 ? electronJobs : 0) + (laneSizes.browser > 0 ? browserJobs : 0);
  const poolJobs = Math.max(1, jobs - reserved - besideChecksRunning.length);
  const [pool, electron, browser] = await Promise.all([
    runLane('pool', poolJobs, { group: 'gate' }),
    runLane('electron', electronJobs, { group: 'gate' }),
    // A browser suite starts a browser, a server and a site's dev server: its run is a process group of its own, and
    // whatever it leaves there is killed when it ends (sweepOwnGroups).
    runLane('browser', browserJobs, { group: 'own' }),
  ]);
  if (besideChecksRunning.length > 0) {
    console.log(`\n[gate] Waiting for ${besideChecksRunning.join(', ')} before the suites that run alone.`);
  }
  // The `alone` suites measure timing, so Studio's verify must have settled before they start.
  await besideChecks;
  const alone = await runLane('alone', 1, { group: 'gate' });
  const outcomes = outcomesFor(names, [...pool.outcomes, ...electron.outcomes, ...browser.outcomes, ...alone.outcomes]);
  // Vitest can fail for a reason no suite carries (its config, a global setup): that is a failed run too.
  for (const run of [pool, electron, browser, alone]) {
    if (run.code !== 0 && outcomes.every((outcome) => outcome.passed)) {
      throw new Error(`Vitest (${run.projects.join(', ')}) ended with code ${run.code}, though every suite passed; its message is above.`);
    }
  }
  return outcomes;
}

/** One lane's Vitest run, or nothing at all when the lane holds none of the selected suites. */
function runLane(lane: SuiteLane, laneJobs: number, options: VitestOptions): Promise<VitestRun> {
  return laneSizes[lane] === 0 ? Promise.resolve({ projects: [lane], code: 0, outcomes: [] }) : runVitest([lane], laneJobs, options);
}

/** `own`: the run is a process group of its own, killed when it ends; `gate`: it is in the gate's group, as the terminal's Ctrl-C reaches it. */
interface VitestOptions {
  readonly group: 'own' | 'gate';
}

interface VitestRun {
  readonly projects: readonly string[];
  readonly code: number | string;
  readonly outcomes: readonly SuiteOutcome[];
}

// One Vitest run over the named projects. A project with none of the selected suites is not an error:
// a run by name selects only some (`--passWithNoTests`), and a suite that was never reported is still
// counted failed by `outcomesFor`.
async function runVitest(projects: readonly string[], projectJobs: number, options: VitestOptions): Promise<VitestRun> {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-test-run-'));
  try {
    writeSelection(
      folder,
      selected.map((suite) => suite.file),
    );
    const projectFlags = projects.flatMap((project) => ['--project', project]);
    const vitest = spawn(node, [vitePlus, 'test', 'run', '--passWithNoTests', ...projectFlags], {
      cwd: root,
      env: {
        ...environment,
        [TEST_RUN_FOLDER]: folder,
        // A module cache of its own for each Vitest process (testConfig.mts says why).
        WEBSTUDIO_TEST_CACHE: projects.join('-'),
        WEBSTUDIO_TEST_JOBS: String(Math.max(projectJobs, electronJobs, browserJobs)),
        WEBSTUDIO_TEST_ELECTRON_JOBS: String(electronJobs),
        WEBSTUDIO_TEST_BROWSER_JOBS: String(browserJobs),
        ...(projects.includes('pool') ? { WEBSTUDIO_TEST_POOL_JOBS: String(projectJobs) } : {}),
      },
      stdio: ['ignore', 'inherit', 'inherit'],
      // Windows has no process groups; there the run stays in the gate's tree.
      detached: options.group === 'own' && process.platform !== 'win32',
    });
    const group = options.group === 'own' && process.platform !== 'win32' ? vitest.pid : undefined;
    if (group !== undefined) {
      ownGroups.add(group);
    }
    const code = await new Promise<number | string>((resolve, reject) => {
      vitest.once('error', reject);
      vitest.once('close', (exitCode, signal) => resolve(exitCode ?? signal ?? 'unknown'));
    });
    if (group !== undefined) {
      killGroup(group);
      ownGroups.delete(group);
    }
    return { projects, code, outcomes: readOutcomes(folder) };
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

function summarize(outcomes: readonly SuiteOutcome[]): void {
  if (checksOnly) {
    // A failed check already exited non-zero (runStaticChecks); there are no suites to count.
    process.exitCode = 0;
    return;
  }
  const slowest = [...outcomes].sort((left, right) => right.durationMs - left.durationMs);
  const named = slowest.slice(0, 5).map((outcome) => `${outcome.name} ${(outcome.durationMs / 1000).toFixed(1)}s`);
  const testSeconds = ((Date.now() - testsStartedMs) / 1000).toFixed(1);
  console.log(`\nTest suites took ${testSeconds}s. Slowest: ${named.join(', ')}`);

  const quarantined: readonly string[] = quarantineVerdict.entries.map((entry) => entry.suite);
  const flaky = selected.filter((suite) => suite.options.flaky !== undefined).map((suite) => suite.name);
  const durationSeconds = ((Date.now() - startedMs) / 1000).toFixed(1);
  const passed = names.length - failed.length;
  console.log(`\n${passed}/${names.length} test suites passed in ${durationSeconds}s.`);
  if (failed.length > 0) {
    console.error(`Failed: ${failed.join(', ')}`);
  }
  const tolerated = [...quarantined, ...flaky];
  const unexpected = failed.filter((name) => !tolerated.includes(name));
  const toleratedFailures = failed.filter((name) => quarantined.includes(name));
  if (toleratedFailures.length > 0) {
    console.error(`\nQuarantined, so tolerated (scripts/gate/quarantine.json): ${toleratedFailures.join(', ')}`);
  }
  // A check that ran beside the suites is never quarantined or flaky: its failure fails the gate. Its
  // output was printed when it finished, among the suites' lines.
  if (checkFailures.length > 0) {
    console.error(`\nStatic gate failed: ${checkFailures.join(', ')} (its output is above, where it finished)`);
  }
  // A flaky suite passes most runs, so a pass says nothing; the expiry is what ends a quarantine.
  process.exitCode = unexpected.length > 0 || checkFailures.length > 0 ? 1 : 0;
  if (process.exitCode === 0) {
    recordPass();
  }
}

// Only a full, unsharded, passing run whose tree did not change while it ran earns a marker.
function recordPass(): void {
  if (treeHashAtStart === undefined) {
    return;
  }
  const folder = markerFolder(root);
  const treeHashAtEnd = workingTreeHash(root);
  if (folder === undefined || treeHashAtEnd !== treeHashAtStart) {
    console.log('\n[gate] The tree changed during the run (or git could not hash it): no pre-push marker written.');
    return;
  }
  writeMarker(folder, { treeHash: treeHashAtStart, gateVersion: gateVersion(), finishedAt: new Date().toISOString() });
  console.log(`\n[gate] Marker written for tree ${treeHashAtStart.slice(0, 12)}: pushing this exact tree skips the pre-push gate.`);
}

runGate().then(summarize, async (error: unknown) => {
  console.error(error);
  noteBesideChecksStopped();
  await flushAndExit(1);
});
