// Goal: Studio's static check (assemble, two compilers, lint and formatting over all of Studio)
// runs at an agent's finish whenever the changed files are what Studio is built from. It runs
// neither after a single agent edit (D9) nor at a commit (the owner's ruling of 2026-12-24); both
// callers simply do not ask, so the decision left to pin is which files Studio is built from.
// Methodology: the pure decision over file lists: each source root Studio is built from, files
// outside them, and an empty list.
import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { runChild } from '../../../scripts/policy/child.mts';
import { POLICY_LIMITS } from '../../../scripts/policy/limits.mts';
import { studioAffected } from '../../../scripts/policy/studioChecks.mts';

const BUILT_FROM = ['studio/src/app/App.tsx', 'src/ui/Popup.tsx', 'shared/core/assert.ts', 'electron/main.ts'];
const OUTSIDE = ['docs/engineering-plan.md', 'scripts/gate/runTests.ts', 'test/renderer/ui/scrollGutter.test.ts', 'README.md'];

test('the finish check runs the Studio check for every root Studio is built from', () => {
  for (const file of BUILT_FROM) {
    assert.equal(studioAffected([file]), true, file);
    assert.equal(studioAffected([...OUTSIDE, file]), true, `${file} among others`);
  }
});

test('files Studio is not built from never run it, and neither does an empty list', () => {
  assert.equal(studioAffected(OUTSIDE), false);
  assert.equal(studioAffected([]), false);
});

// The nightly of 2026-12-06 cut a Studio test batch off at the 300 s child limit on a slow macOS runner, so a batch has its
// own, longer limit; one command may be given it, and nothing may be given more.
test('a Studio test batch may run longer than an ordinary child, within the whole Studio check', () => {
  assert.ok(POLICY_LIMITS.studioBatchTimeoutMsMax > POLICY_LIMITS.childTimeoutMsMax);
  assert.ok(POLICY_LIMITS.studioBatchTimeoutMsMax <= 25 * 60 * 1000, 'under the 25 minutes the whole Studio check may take');
  const accepted = runChild(process.execPath, ['-e', '0'], { cwd: process.cwd(), timeoutMs: POLICY_LIMITS.studioBatchTimeoutMsMax });
  assert.equal(accepted.status, 0);
  assert.throws(
    () => runChild(process.execPath, ['-e', '0'], { cwd: process.cwd(), timeoutMs: POLICY_LIMITS.studioBatchTimeoutMsMax + 1 }),
    /runChild: timeout exceeds limit/,
  );
});
