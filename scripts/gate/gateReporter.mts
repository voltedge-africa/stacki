// The gate's report of a Vitest run: one line per suite as it finishes, and a failed suite's evidence
// under its line. The lines keep the shape every reader of a gate log already knows
// (scripts/release/runDigest.mts finds the failed suites of a CI run by them):
//
//   [12/2049] ok   renderer/style/focus (2.8s)
//   [13/2049] FAIL renderer/style/followBreakpoint (0.2s)
//   not ok 1 - the picked breakpoint follows the frame
//     error: |-
//       Expected values to be strictly equal: …
//
// Vitest's own reporters group by project and end with a summary of tests, which for two thousand
// suites says nothing until the end.

import path from 'node:path';
import { inspect, stripVTControlCharacters } from 'node:util';
import type { Reporter, TestCase, TestModule } from 'vite-plus/test/node';
import { writeOutcomes, type SuiteOutcome } from '#dist/scripts/gate/testRun.js';

type RunEnd = NonNullable<Reporter['onTestRunEnd']>;
type RunError = Parameters<RunEnd>[1][number];
type ConsoleLog = Parameters<NonNullable<Reporter['onUserConsoleLog']>>[0];

const ROOT = path.resolve(import.meta.dirname, '..', '..');
/** What a failed suite may print of its console output: the end, where the cause is. */
const OUTPUT_CHARS_MAX = 1024 * 1024;

export function suiteName(file: string): string {
  return path
    .relative(path.join(ROOT, 'test'), file)
    .split(path.sep)
    .join('/')
    .replace(/\.test\.(?:js|ts)$/, '');
}

const indented = (text: string): string =>
  stripVTControlCharacters(text)
    .split('\n')
    .map((line) => `    ${line}`)
    .join('\n');

/** One failure as the log's readers expect it: the test's name, then its error as a block. */
export function failureLines(index: number, test: string, error: RunError): string {
  const parts = [error.message, error['diff'], error.stack].filter((part) => part !== undefined && part !== '');
  // A program's failure is its own report, which already names what broke (programSuite.mts).
  if (error.name === 'ProgramFailed') {
    return error.message;
  }
  return `not ok ${index} - ${test}\n  error: |-\n${indented(parts.length === 0 ? inspect(error) : parts.join('\n'))}`;
}

export default class GateReporter implements Reporter {
  private readonly folder: string;
  private total = 0;
  private readonly outcomes = new Map<string, SuiteOutcome>();
  private readonly output = new Map<string, string>();
  private fileOf: (taskId: string) => string | undefined = () => undefined;

  constructor(options: { readonly folder: string }) {
    this.folder = options.folder;
  }

  onInit(vitest: Parameters<NonNullable<Reporter['onInit']>>[0]): void {
    this.fileOf = (taskId) => vitest.state.idMap.get(taskId)?.file.filepath;
  }

  onTestRunStart(specifications: Parameters<NonNullable<Reporter['onTestRunStart']>>[0]): void {
    this.total = specifications.length;
  }

  onUserConsoleLog(log: ConsoleLog): void {
    const file = log.taskId === undefined ? undefined : this.fileOf(log.taskId);
    if (file === undefined) {
      process.stdout.write(log.content);
      return;
    }
    this.output.set(file, `${this.output.get(file) ?? ''}${log.content}`.slice(-OUTPUT_CHARS_MAX));
  }

  onTestModuleEnd(testModule: TestModule): void {
    const failures = [
      ...testModule.errors().map((error) => ({ test: 'the file loads', error })),
      ...[...testModule.children.allTests('failed')].flatMap(testErrors),
    ];
    const timing = testModule.diagnostic();
    const durationMs = Math.round(timing.duration + timing.collectDuration + timing.setupDuration);
    this.report(testModule.moduleId, { passed: testModule.ok(), durationMs }, failures);
    this.output.delete(testModule.moduleId);
  }

  onTestRunEnd(modules: Parameters<RunEnd>[0], errors: Parameters<RunEnd>[1]): void {
    // An error outside every test (a rejection nothing awaited, a worker that died) fails the suite it came
    // from, as it did when each suite was a process of its own.
    for (const error of errors) {
      const file = error['VITEST_TEST_PATH'];
      if (typeof file === 'string') {
        const durationMs = this.outcomes.get(suiteName(file))?.durationMs ?? 0;
        this.report(file, { passed: false, durationMs }, [{ test: 'no error is left unhandled', error }]);
      } else {
        console.log(failureLines(1, 'the run', error));
      }
    }
    for (const testModule of modules) {
      if (!this.outcomes.has(suiteName(testModule.moduleId))) {
        this.report(testModule.moduleId, { passed: false, durationMs: 0 }, [
          { test: 'the suite finishes', error: { message: 'Its worker ended before it did.' } },
        ]);
      }
    }
    writeOutcomes(this.folder, [...this.outcomes.values()]);
  }

  private report(
    file: string,
    ending: Pick<SuiteOutcome, 'passed' | 'durationMs'>,
    failures: readonly { readonly test: string; readonly error: RunError }[],
  ): void {
    const name = suiteName(file);
    this.outcomes.set(name, { name, ...ending });
    console.log(`[${this.outcomes.size}/${this.total}] ${ending.passed ? 'ok  ' : 'FAIL'} ${name} (${(ending.durationMs / 1000).toFixed(1)}s)`);
    if (ending.passed) {
      return;
    }
    for (const [index, failure] of failures.entries()) {
      console.log(failureLines(index + 1, failure.test, failure.error));
    }
    const output = this.output.get(file);
    if (output !== undefined) {
      console.log(`  output: |-\n${indented(output.trimEnd())}`);
    }
  }
}

function testErrors(test: TestCase): readonly { readonly test: string; readonly error: RunError }[] {
  return (test.result().errors ?? []).map((error) => ({ test: test.fullName, error }));
}
