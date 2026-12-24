// The test suites that need something unusual, keyed by repository path. Every
// other `*.test.ts` under test/ runs as `node <file>` in the
// shared pool (testDiscovery.ts finds them). A key that names no test file is
// an error, so this list cannot go stale; the move tool rewrites its keys when
// a test moves.

export interface SuiteOptions {
  // `alone`: after the pool, one at a time, with nothing else running. For
  // suites that measure timing or drive a real window.
  readonly phase?: 'alone';
  // Why a failure is tolerated: the gate reports it and passes. Every entry
  // says what makes it flaky, so it can be fixed rather than forgotten.
  readonly flaky?: string;
  // `electron`: run under the Electron binary rather than Node.
  readonly runner?: 'electron';
  // Flags for Node before the file.
  readonly nodeArguments?: readonly string[];
  // `renderer`: reads the renderer bundle (dist/renderer), so a run that names
  // this suite builds it. The full gate always builds it (gatePlan.ts).
  readonly build?: 'renderer';
}

export const TEST_SUITES: Readonly<Record<string, SuiteOptions>> = {
  // Holds the longest event-loop block to lagMsBound(). In the pool, fifteen other suites share a CI runner's
  // three or four cores, so the process is descheduled mid-slice and the measured block is the neighbours' work,
  // not this code's (331 ms on a macOS runner for slices that take about 30 ms alone). Alone, it measures the code.
  'test/electron/handlers/projectScale.test.ts': { phase: 'alone' },
  'test/scripts/build/buildLayout.test.ts': { build: 'renderer' },
  'test/renderer/app/viteModules.test.ts': { nodeArguments: ['--experimental-vm-modules'] },
};
