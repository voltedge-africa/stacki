// A suite that is a program: it runs to the end and says with its exit code whether it passed. About
// a fifth of the suites are: most drive real Electron windows, so they start themselves again under
// the Electron binary, and some need the binary as their runner. None can run inside a Vitest worker,
// which is a Node process that owns its own exit. Vitest runs each as one test instead (testConfig.mts
// puts a call to this in the program's place), in a process group of its own with the pool's bounds on
// time and memory (testPool.ts).

import { createRequire } from 'node:module';
import path from 'node:path';
import { runTestCommand, stopTestPool, type TestCommand } from '#dist/scripts/gate/testPool.js';
import { TEST_SUITES } from '#dist/scripts/gate/testSuites.js';
import { startsElectron, usesBrowser } from '#dist/scripts/gate/testDiscovery.js';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const requireFromHere = createRequire(import.meta.url);

// Vitest ends a worker with SIGTERM when a run is stopped. The program is its own process group, so
// nothing else would end it, and its windows would outlive the run.
process.once('SIGTERM', () => {
  stopTestPool();
  process.exit(143);
});

/** Run the program suite `file` (a repository path); it throws with the program's output if it failed. */
export async function runProgramSuite(file: string): Promise<void> {
  const outcome = await runTestCommand(programCommand(file), { cwd: ROOT, environment: process.env, jobs: 1 });
  if (!outcome.passed) {
    // The program's own report is the failure; a stack through this file would only bury it.
    const failure = new Error(outcome.output.trim());
    failure.name = 'ProgramFailed';
    failure.stack = '';
    throw failure;
  }
}

function programCommand(file: string): TestCommand {
  const options = TEST_SUITES[file] ?? {};
  if (options.runner === 'electron') {
    // The Electron binary's path is what the electron package exports.
    const binary: unknown = requireFromHere('electron');
    if (typeof binary !== 'string') {
      throw new Error('programCommand: the electron package exports the path of its binary');
    }
    return { name: file, command: binary, argumentsList: [file], kind: 'electron' };
  }
  const command = { name: file, command: process.execPath, argumentsList: [...(options.nodeArguments ?? []), file] };
  const suite = { file, name: file, options };
  if (startsElectron(ROOT, suite)) {
    return { ...command, kind: 'electron' };
  }
  // A program that starts a browser gets the browser's memory bound; its process group is killed when it ends either way.
  return usesBrowser(ROOT, suite) ? { ...command, kind: 'browser' } : command;
}
