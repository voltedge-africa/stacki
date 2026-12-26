// The gate's static checks as Vite+ tasks (`vp run gate:<check>`), so Vite Task caches them: it records every file a
// check reads, and when none of them changed since the last pass it replays that pass's output instead of running the
// check again (node_modules/vite-plus/docs/guide/cache.md). runTests.ts runs the checks through these tasks.
//
// Why: the checks are the gate's first seven minutes, and Studio's verify alone is six of them. A gate run again on
// the same tree (after a flaky suite, or a push that follows a passing run with only docs changed) reads exactly the
// files the last one did, so the checks cost seconds instead of minutes. A changed input is a miss and the check runs
// in full, so a cached pass never stands in for a check of different files.
//
// Only checks whose verdict depends on files alone are here. The quick scans whose script is built into dist/
// (adapter-surface, test-timing, and dead-code, knip over the whole tree in about five seconds) run directly: dist/ is
// rebuilt on every full gate, and a scan that cheap gains little from a cache.

// The type checks keep what they learned between runs outside dist/, so a clean keeps it: tsc re-checks every file whose
// own text or dependencies changed, so a warm run reaches the verdict a cold one does, and `tsc --noEmit` shares
// check:changed's file (scripts/policy/checks.mts), so each warms the other. The task both reads and writes that state,
// so Vite Task treats it as rebuildable and it never causes a miss by itself.
const TYPE_CHECK_CACHE = 'node_modules/.cache/tsc';

// Suites keep their browser profiles and scratch projects under node_modules/.webstudio-test. Lint lists that folder
// while walking the tree and then ignores it (Oxlint skips node_modules), but the listing alone made every lint after
// a test run a cache miss. Nothing there is source, so it never decides lint's verdict and is left out of its inputs.
// Mutable because Vite Task's `cache.input` type is a mutable array; nothing here changes it.
const LINT_INPUT: Array<string | { readonly auto: boolean }> = [{ auto: true }, '!node_modules/.webstudio-test/**'];

/** The `run` block of vite.config.mts. */
export const runTasks = {
  tasks: {
    'gate:studio-verify': { command: 'node scripts/policy/studioChecks.mts --full' },
    'gate:tsc': { command: `node node_modules/typescript/bin/tsc --noEmit --incremental --tsBuildInfoFile ${TYPE_CHECK_CACHE}/root.tsbuildinfo` },
    // The scripts emit CommonJS, so their build config cannot hold verbatimModuleSyntax; this check-only program holds the full flag set.
    'gate:tsc-scripts': {
      command: `node node_modules/typescript/bin/tsc -p scripts/tsconfig.json --incremental --tsBuildInfoFile ${TYPE_CHECK_CACHE}/scripts.tsbuildinfo`,
    },
    'gate:lint': { command: 'node node_modules/vite-plus/bin/vp lint --deny-warnings', cache: { input: LINT_INPUT } },
    // Line width, shell scripts, test headers, the dependency record, one lockfile, agent instructions.
    'gate:policy': { command: 'node scripts/policy/scan.mts' },
    // formatTree.mts names the files through git, so a local exclude list is honoured (issue #78).
    'gate:format': { command: 'node scripts/policy/formatTree.mts --check' },
  },
} as const;
