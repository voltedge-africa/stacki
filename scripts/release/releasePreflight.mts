#!/usr/bin/env node
// Usage:
//
//   bun run release:preflight
//
// What release:ship needs from this machine before it bumps or tags: proof that origin/main's code
// passed the full gate here. Since 1.4.25 the full suite no longer runs on GitHub for every push
// (check.yml is the static checks and the Windows risk set); it runs locally, in the pre-push hook,
// and this command. It
//
//   1. fetches origin/main and refuses unless this checkout is exactly it, with no changed or
//      untracked files (the gate builds the working tree, and its marker names that tree);
//   2. runs the Windows risk scan (windowsRiskScan.mts), the static check for the Windows-only
//      patterns that failed 1.4.24 on GitHub after a green local gate;
//   3. runs the full gate (`bun run test`), unless this tree already has a marker from an earlier pass
//      (the pre-push gate writes one), and checks the marker is there afterwards;
//   4. on Linux, packages the app in its shell and runs the resource report on it
//      (scripts/reports/resourceReport.mts): the owner's five limits, measured on the real app. A missed limit is
//      printed; whether it stops the release is RESOURCE_BUDGET_MODE below;
//   5. ends with one line: `PREFLIGHT GREEN` and the next command, or `PREFLIGHT RED` and why.
//
// It writes nothing outside .git/webstudio-gate (the gate's markers), dist/, release/ and the gate's own output.

import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { assert } from '../policy/assert.mts';
import { proveLocalGate, systemLocalGateProbe } from './localGate.mts';
import { systemCommandRunner } from './releaseCommands.mts';
import { WINDOWS_RISK_SUITES } from './windowsRiskSuites.mts';

export const PREFLIGHT_LIMITS = {
  fetchTimeoutMs: 120_000,
  scanTimeoutMs: 300_000,
  buildTimeoutMs: 300_000,
  // The full gate measured 6.4 minutes at p50 on a developer Mac; Studio's verify alone may take 25.
  gateTimeoutMs: 45 * 60_000,
  // The build and the app folder took 4 minutes on the Linux computer the report was written on.
  packageTimeoutMs: 20 * 60_000,
  // One run of the report is two launches, two minutes of idle and the full-load session: 7 minutes there.
  reportTimeoutMs: 30 * 60_000,
} as const satisfies Record<string, number>;

/**
 * Whether a missed resource limit stops a release.
 *
 * `reported`: the report runs and its verdict is printed, and the release goes on. What 1.4.x ships is the Electron
 * app, which the limits are not about; they are the limits of the app in its shell (docs/plans/thin-client.md), which
 * misses two of them today ("Measured results" there). Stopping every release of one product for the state of the
 * other would not make either better. The change that makes the shell's app the product sets this to `required`.
 */
export const RESOURCE_BUDGET_MODE: ResourceBudgetMode = 'reported';
export type ResourceBudgetMode = 'reported' | 'required';

/** How the report ended: its exit status, or why it was never started. */
export type ResourceReportEnd =
  | { readonly kind: 'ran'; readonly status: number }
  | { readonly kind: 'not-linux'; readonly platform: string }
  | { readonly kind: 'not-packaged' };

/** What the preflight says about the resource limits, and whether that stops the release. */
export function resourceBudgetOutcome(end: ResourceReportEnd, mode: ResourceBudgetMode): { readonly line: string; readonly stops: boolean } {
  const stops = mode === 'required';
  switch (end.kind) {
    case 'not-linux':
      return {
        line: `the resource limits were not measured: the report reads Linux's /proc and this is ${end.platform}.`,
        stops,
      };
    case 'not-packaged':
      return { line: 'the resource limits were not measured: bun run app:package failed (above).', stops };
    case 'ran':
      if (end.status === 0) {
        return { line: 'the resource limits are kept (the table is above).', stops: false };
      }
      return {
        line:
          end.status === 1
            ? 'a resource limit is MISSED or was not measured (the table is above; docs/plans/thin-client.md says what holds the memory).'
            : 'the resource report could not run (its reason is above), so the limits were not measured.',
        stops,
      };
    default: {
      const unreachable: never = end;
      return unreachable;
    }
  }
}

export type PreflightFacts = {
  readonly headSha: string;
  readonly originSha: string;
  readonly dirtyPaths: readonly string[];
};

/** Why this checkout cannot prove origin/main, or undefined when it can. Pure. */
export function checkoutProblem(facts: PreflightFacts): string | undefined {
  assert(/^[0-9a-f]{40}$/.test(facts.headSha), 'checkoutProblem: HEAD is a full SHA');
  assert(/^[0-9a-f]{40}$/.test(facts.originSha), 'checkoutProblem: origin/main is a full SHA');
  if (facts.headSha !== facts.originSha) {
    return `HEAD is ${facts.headSha.slice(0, 8)} but origin/main is ${facts.originSha.slice(0, 8)}: check out origin/main (git pull --ff-only, or push your commits first; the push runs the same gate).`;
  }
  if (facts.dirtyPaths.length > 0) {
    return `the working tree has ${facts.dirtyPaths.length} changed or untracked path(s) (${facts.dirtyPaths.slice(0, 5).join(', ')}): the gate would prove a different tree than origin/main's.`;
  }
  return undefined;
}

function run(command: string, argumentsList: readonly string[], timeoutMs: number): number {
  const environment = { ...process.env };
  // The gate's Electron probes need Electron as Electron, never as Node (AGENTS.md test rules).
  delete environment['ELECTRON_RUN_AS_NODE'];
  const result = spawnSync(command, [...argumentsList], {
    cwd: process.cwd(),
    env: environment,
    stdio: 'inherit',
    shell: false,
    timeout: timeoutMs,
    windowsHide: true,
  });
  if (result.error !== undefined) {
    console.error(`preflight: ${command} could not run: ${result.error.message}`);
    return 1;
  }
  return result.status ?? 1;
}

function text(command: string, argumentsList: readonly string[]): string | undefined {
  const result = spawnSync(command, [...argumentsList], { cwd: process.cwd(), encoding: 'utf8', shell: false, timeout: PREFLIGHT_LIMITS.fetchTimeoutMs, windowsHide: true });
  return result.status === 0 ? result.stdout : undefined;
}

function red(reason: string): number {
  console.log(`PREFLIGHT RED: ${reason}`);
  return 1;
}

/**
 * How to start Bun without a shell on every platform: `bun run` sets npm_execpath to its own
 * binary. A bare `bun` could be a `.cmd` shim on Windows, which needs a shell (the
 * bare-package-manager-spawn class windowsRiskScan.mts holds).
 */
export function bunBinary(environment: NodeJS.ProcessEnv): string | undefined {
  const binary = environment['npm_execpath'];
  return binary !== undefined && /(?:^|[\\/])bun(?:\.exe)?$/.test(binary) ? binary : undefined;
}

function main(): number {
  const bun = bunBinary(process.env);
  if (bun === undefined) {
    return red('run this as `bun run release:preflight`, so it can start Bun without a shell.');
  }
  const bunRun = (script: string, timeoutMs: number): number => run(bun, ['run', '--silent', script], timeoutMs);
  if (run('git', ['fetch', '--quiet', 'origin', 'main'], PREFLIGHT_LIMITS.fetchTimeoutMs) !== 0) {
    return red('git fetch origin main failed.');
  }
  const headSha = text('git', ['rev-parse', 'HEAD'])?.trim();
  const originSha = text('git', ['rev-parse', 'origin/main'])?.trim();
  const status = text('git', ['status', '--porcelain', '--untracked-files=all']);
  if (headSha === undefined || originSha === undefined || status === undefined) {
    return red('git could not read HEAD, origin/main or the working tree.');
  }
  const problem = checkoutProblem({ headSha, originSha, dirtyPaths: status.split('\n').filter((line) => line.length > 0).map((line) => line.slice(3)) });
  if (problem !== undefined) {
    return red(problem);
  }
  console.log(`preflight: ${originSha.slice(0, 8)} is origin/main and the tree is clean.`);
  if (run(process.execPath, ['--experimental-strip-types', 'scripts/release/windowsRiskScan.mts'], PREFLIGHT_LIMITS.scanTimeoutMs) !== 0) {
    return red('the Windows risk scan found a pattern that failed on Windows in 1.4.24 (listed above). Fix it with the named helper.');
  }
  // The marker check runs the compiled gate (dist/), which a fresh clone has not built yet.
  if (bunRun('build:scripts', PREFLIGHT_LIMITS.buildTimeoutMs) !== 0) {
    return red('bun run build:scripts failed.');
  }
  const probe = systemLocalGateProbe(process.cwd(), systemCommandRunner(process.env));
  const before = proveLocalGate(originSha, probe);
  if (before.kind === 'proven') {
    console.log(`preflight: the full gate already passed on this tree (${before.detail}); not running it again.`);
  } else {
    console.log(`preflight: running the full gate (bun run test) on ${originSha.slice(0, 8)}; about 7 minutes.`);
    if (bunRun('test', PREFLIGHT_LIMITS.gateTimeoutMs) !== 0) {
      return red('the full gate failed (above). Fix it on main with a regression test, push (the push runs the gate), and run this again.');
    }
  }
  const after = proveLocalGate(originSha, probe);
  if (after.kind === 'missing') {
    return red(`the gate passed but left no marker for this tree (${after.reason}); was a file changed while it ran?`);
  }
  const budget = resourceBudgetOutcome(resourceReport(bunRun), RESOURCE_BUDGET_MODE);
  if (budget.stops) {
    return red(budget.line);
  }
  console.log(`preflight: ${budget.line}`);
  console.log(`preflight: Check runs the Windows risk set on GitHub (${WINDOWS_RISK_SUITES.length} suites); the Candidate builds, signs, notarizes and starts the app on macOS, Windows and Linux.`);
  console.log(`PREFLIGHT GREEN: ${after.detail}. Next: bun run release:ship --confirm`);
  return 0;
}

/** Packages the app in its shell and measures it. A display that is there is used; with none the report makes its own. */
function resourceReport(bunRun: (script: string, timeoutMs: number) => number): ResourceReportEnd {
  if (process.platform !== 'linux') {
    return { kind: 'not-linux', platform: process.platform };
  }
  console.log('preflight: packaging the app in its shell and measuring it against the resource limits; about 12 minutes.');
  if (bunRun('app:package', PREFLIGHT_LIMITS.packageTimeoutMs) !== 0) {
    return { kind: 'not-packaged' };
  }
  const display = process.env['DISPLAY'] ?? '';
  const status = run(
    process.execPath,
    ['--experimental-strip-types', 'scripts/reports/resourceReport.mts', `--display=${display === '' ? 'private' : display}`],
    PREFLIGHT_LIMITS.reportTimeoutMs,
  );
  return { kind: 'ran', status };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = main();
}
