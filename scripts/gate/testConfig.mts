// How Vitest runs the suites: the `test` block of vite.config.mts, which `vp test` and the gate
// (runTests.ts) both read, so a suite named by hand runs exactly as the gate runs it.
//
// Only the test file itself passes through Vite, which is what lets a CommonJS suite `import` Vitest.
// Everything it loads is loaded by Node as written, because most suites test the compiled CommonJS in
// dist/ and the modules Node runs with its own type stripping: the same files the app runs.
//
// Four projects hold the limits the machine needs (testPool.ts says why): `pool`, everything that opens
// no window and starts no browser; `electron`, the suites that start real Electron processes, a few at a
// time (none since the browser suites left Electron; it stays until Electron is removed, and an empty lane
// is skipped); `browser`, the suites that drive a headless Chromium (testDiscovery.ts usesBrowser), a few at
// a time; and `alone`, the suites that measure timing, with nothing beside them. Inside one Vitest run they
// go one after another; the gate runs `pool`, `electron` and `browser` as runs at once, then `alone`
// (runTests.ts runSuites).

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { Plugin } from 'vite';
import type { TestProjectInlineConfiguration, ViteUserConfig } from 'vite-plus/test/config';

type TestOptions = NonNullable<ViteUserConfig['test']>;

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const PROGRAM_RUNNER = path.join(ROOT, 'scripts', 'gate', 'programSuite.mts');
const SUITE_FILE = /[\\/]test[\\/].*\.test\.ts$/;
const VITEST_SUITE = /^import .* from 'vite-plus\/test';$/m;
// The gate's name for one Vitest process: its projects joined by "-" (`pool`, `electron`, `alone`).
const CACHE_NAME = /^[a-z]+(?:-[a-z]+)*$/;

/** Whether a suite's source is a program (programSuite.mts) rather than Vitest tests. */
export function isProgramSuite(source: string): boolean {
  return !VITEST_SUITE.test(source);
}

// A program's module is replaced by one test that runs the program.
const programSuites: Plugin = {
  name: 'webstudio-program-suites',
  enforce: 'pre',
  transform(source, id) {
    const file = id.split('?', 1)[0] ?? id;
    if (!SUITE_FILE.test(file) || !isProgramSuite(source)) {
      return undefined;
    }
    const suite = path.relative(ROOT, file).split(path.sep).join('/');
    const code = [
      `import { test } from 'vite-plus/test';`,
      `import { runProgramSuite } from ${JSON.stringify(PROGRAM_RUNNER)};`,
      `test(${JSON.stringify(`${path.basename(suite)} exits cleanly`)}, () => runProgramSuite(${JSON.stringify(suite)}));`,
    ].join('\n');
    return { code, map: { mappings: '' } };
  },
};

/** Read from dist/, so the scripts are built first: every install and every gate run does it. */
export function testConfig(environment: NodeJS.ProcessEnv): TestOptions {
  const requireBuilt = createRequire(path.join(ROOT, 'package.json'));
  /* eslint-disable typescript/no-unsafe-assignment -- These are this repository's own modules, compiled from the sources their types name. */
  const discovery: typeof import('#dist/scripts/gate/testDiscovery.js') = requireBuilt('./dist/scripts/gate/testDiscovery.js');
  const pool: typeof import('#dist/scripts/gate/testPool.js') = requireBuilt('./dist/scripts/gate/testPool.js');
  const testRun: typeof import('#dist/scripts/gate/testRun.js') = requireBuilt('./dist/scripts/gate/testRun.js');
  /* eslint-enable typescript/no-unsafe-assignment */
  // The gate names its suites in a file and reads the outcomes from one beside it (testRun.ts).
  const runFolder = environment[testRun.TEST_RUN_FOLDER];
  const selection = testRun.readSelection(runFolder);
  const selected = selection === undefined ? undefined : new Set(selection);
  const suites = discovery.suitesFor(discovery.discoverTestFiles(ROOT)).filter((suite) => selected?.has(suite.file) ?? true);
  const jobs = pool.parseJobs(environment['WEBSTUDIO_TEST_JOBS'], os.availableParallelism());
  const electronJobs = pool.parseElectronJobs(environment['WEBSTUDIO_TEST_ELECTRON_JOBS'], jobs);
  const browserJobs = pool.parseBrowserJobs(environment['WEBSTUDIO_TEST_BROWSER_JOBS'], jobs);
  // The gate runs `pool` beside `electron` and gives the pool what the window suites leave (runTests.ts).
  // A run by hand (`vp test`) sets neither, and the pool takes every job.
  const poolJobs = pool.parseJobs(environment['WEBSTUDIO_TEST_POOL_JOBS'] ?? String(jobs), os.availableParallelism());
  const lanes = suites.map((suite) => ({ suite, lane: discovery.laneOf(ROOT, suite) }));
  const inLane = (lane: ReturnType<typeof discovery.laneOf>): readonly { readonly file: string }[] =>
    lanes.filter((entry) => entry.lane === lane).map((entry) => entry.suite);
  // Vitest starts every suite of a project with the same flags; the few a suite asks for are harmless to the rest.
  const nodeArguments = [...new Set(['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', ...suites.flatMap((suite) => suite.options.nodeArguments ?? [])])];
  // Every Electron process a suite starts stays out of the Dock and off the screen (hideDockPreload.mts). Only the
  // `electron` lane starts one; the others run without the preload.
  const dockPreload = pool.withDockPreload(environment['NODE_OPTIONS'], path.join(ROOT, 'test', 'helpers', 'hideDockPreload.mts'));
  const project = (name: string, files: readonly { readonly file: string }[], maxWorkers: number, groupOrder: number): TestProjectInlineConfiguration => ({
    root: ROOT,
    plugins: [programSuites],
    test: {
      name,
      include: files.map((suite) => suite.file),
      environment: 'node',
      // A process per suite, as the suites were written for: they set globals, spies on Node's own modules and
      // the working directory, and leave all of it behind.
      pool: 'forks',
      isolate: true,
      execArgv: nodeArguments,
      maxWorkers,
      sequence: { groupOrder },
      setupFiles: [path.join(ROOT, 'test', 'helpers', 'vitestSetup.mts')],
      // One bound for a whole suite, as each had as a process of its own; a test that needs less says so.
      testTimeout: pool.POOL_LIMITS.commandMsMax,
      hookTimeout: pool.POOL_LIMITS.commandMsMax,
      server: { deps: { external: [/^(?!.*\.test\.ts(?:\?|$))/] } },
      env: {
        ...(name === 'electron' ? { NODE_OPTIONS: dockPreload } : {}),
        PATH: `${path.join(ROOT, 'node_modules', '.bin')}${path.delimiter}${environment['PATH'] ?? ''}`,
      },
    },
  });
  // The gate starts two Vitest processes at once (`pool` beside `electron`, runTests.ts). Vitest keeps transformed
  // modules in one folder, and at start-up clears that folder whenever the lockfile changed since it was written.
  // Sharing it, one process cleared it while the other was reading a file it had just listed: the other died at
  // start-up with ENOENT and its suites never ran (the first gate run after an install, 2026-12-24). A folder per
  // process means no process can clear what another is using. A run by hand names none and keeps Vitest's default.
  const cacheName = environment['WEBSTUDIO_TEST_CACHE'];
  if (cacheName !== undefined) {
    assert.match(cacheName, CACHE_NAME, 'testConfig: WEBSTUDIO_TEST_CACHE is project names joined by "-"');
  }
  return {
    globalSetup: [path.join(ROOT, 'scripts', 'gate', 'testMemory.mts')],
    ...(cacheName === undefined ? {} : { fsModuleCachePath: path.join(ROOT, 'node_modules', `.vitest-cache-${cacheName}`) }),
    ...(runFolder === undefined ? {} : { reporters: [[path.join(ROOT, 'scripts', 'gate', 'gateReporter.mts'), { folder: runFolder }]] }),
    // What a passing suite prints is noise; a failing one's output is its evidence.
    silent: 'passed-only',
    projects: [
      project('pool', inLane('pool'), poolJobs, 0),
      project('electron', inLane('electron'), electronJobs, 1),
      project('browser', inLane('browser'), browserJobs, 2),
      project('alone', inLane('alone'), 1, 3),
    ],
  };
}
