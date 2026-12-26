// What the gate and the Vitest run it starts tell each other, as files in one folder: the gate writes
// which suites to run, and the reporter (gateReporter.mts) writes how each one ended.
//
// Why files: a full gate names two thousand suites, past the length Windows allows a command line, and
// Vitest reads a path on its command line as "every file whose path contains this", so naming
// `focus.test.ts` would also run `selectionFocus.test.ts`.

import fs = require('node:fs');
import path = require('node:path');

/** The environment variable that names the folder. Unset when a person runs `vp test` by hand. */
export const TEST_RUN_FOLDER = 'WEBSTUDIO_TEST_RUN';

export interface SuiteOutcome {
  /** The suite's name, as testDiscovery.ts gives it: `renderer/style/focus`. */
  readonly name: string;
  readonly passed: boolean;
  readonly durationMs: number;
}

const isStringList = (value: unknown): value is readonly string[] => Array.isArray(value) && value.every((entry) => typeof entry === 'string');

const isOutcome = (value: unknown): value is SuiteOutcome => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  if (!('name' in value) || !('passed' in value) || !('durationMs' in value)) {
    return false;
  }
  return typeof value.name === 'string' && typeof value.passed === 'boolean' && typeof value.durationMs === 'number';
};

const selectionFile = (folder: string): string => path.join(folder, 'suites.json');
const outcomesFile = (folder: string): string => path.join(folder, 'outcomes.json');

export function writeSelection(folder: string, files: readonly string[]): void {
  fs.writeFileSync(selectionFile(folder), JSON.stringify(files));
}

/** The suite files this run is limited to; undefined when no gate started it, which is every suite. */
export function readSelection(folder: string | undefined): readonly string[] | undefined {
  if (folder === undefined) {
    return undefined;
  }
  const value: unknown = JSON.parse(fs.readFileSync(selectionFile(folder), 'utf8'));
  if (!isStringList(value)) {
    throw new Error('readSelection: the selection is a list of test files');
  }
  return value;
}

export function writeOutcomes(folder: string, outcomes: readonly SuiteOutcome[]): void {
  fs.writeFileSync(outcomesFile(folder), JSON.stringify(outcomes));
}

/** How the suites ended; empty when Vitest stopped before its reporter could say. */
export function readOutcomes(folder: string): readonly SuiteOutcome[] {
  if (!fs.existsSync(outcomesFile(folder))) {
    return [];
  }
  const value: unknown = JSON.parse(fs.readFileSync(outcomesFile(folder), 'utf8'));
  if (!Array.isArray(value) || !value.every(isOutcome)) {
    throw new Error('readOutcomes: the outcomes are a list of suites and how each ended');
  }
  return value;
}

/**
 * One outcome per selected suite, in the order they were selected. A suite Vitest never reported (its
 * worker died, or the whole run did) failed: silence is not a pass.
 */
export function outcomesFor(names: readonly string[], reported: readonly SuiteOutcome[]): readonly SuiteOutcome[] {
  const byName = new Map(reported.map((outcome) => [outcome.name, outcome]));
  return names.map((name) => byName.get(name) ?? { name, passed: false, durationMs: 0 });
}
