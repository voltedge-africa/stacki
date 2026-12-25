// Goal: release:preflight proves exactly the tree release:ship will release: it refuses a checkout
// that is not origin/main or has any changed or untracked file, and it starts Bun without a shell
// on every platform (a bare package manager fails on Windows, the bare-package-manager-spawn class).
// Methodology: the pure checkoutProblem and bunBinary get good and bad inputs; the package
// script that runs the preflight is pinned.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'vite-plus/test';
import { bunBinary, checkoutProblem, resourceBudgetOutcome, RESOURCE_BUDGET_MODE } from '../../../scripts/release/releasePreflight.mts';

const MAIN = 'a'.repeat(40);

test('only a clean checkout of origin/main can be proven', () => {
  assert.equal(checkoutProblem({ headSha: MAIN, originSha: MAIN, dirtyPaths: [] }), undefined);
  assert.match(checkoutProblem({ headSha: 'b'.repeat(40), originSha: MAIN, dirtyPaths: [] }) ?? '', /^HEAD is bbbbbbbb but origin\/main is aaaaaaaa/);
  assert.match(checkoutProblem({ headSha: MAIN, originSha: MAIN, dirtyPaths: ['src/a.ts', 'notes.txt'] }) ?? '', /2 changed or untracked path\(s\) \(src\/a\.ts, notes\.txt\)/);
  assert.throws(() => checkoutProblem({ headSha: 'HEAD', originSha: MAIN, dirtyPaths: [] }), /HEAD is a full SHA/);
});

test('Bun starts from its own path, never through a shell', () => {
  assert.equal(bunBinary({ npm_execpath: '/home/me/.bun/bin/bun' }), '/home/me/.bun/bin/bun');
  assert.equal(bunBinary({ npm_execpath: 'C:\\Users\\me\\.bun\\bin\\bun.exe' }), 'C:\\Users\\me\\.bun\\bin\\bun.exe');
  assert.equal(bunBinary({}), undefined, 'outside `bun run` it refuses instead of guessing');
  assert.equal(bunBinary({ npm_execpath: '/usr/lib/node_modules/npm/bin/npm-cli.js' }), undefined, 'npm cannot run the gate');
});

test('the package script runs the preflight under type stripping', () => {
  const manifest: unknown = JSON.parse(readFileSync('package.json', 'utf8'));
  assert.ok(typeof manifest === 'object' && manifest !== null);
  const scripts: unknown = new Map(Object.entries(manifest)).get('scripts');
  assert.ok(typeof scripts === 'object' && scripts !== null);
  assert.equal(new Map(Object.entries(scripts)).get('release:preflight'), 'node --experimental-strip-types scripts/release/releasePreflight.mts');
});

test('a missed resource limit is always said, and stops the release only once the limits are required', () => {
  const kept = resourceBudgetOutcome({ kind: 'ran', status: 0 }, 'required');
  assert.equal(kept.stops, false);
  assert.match(kept.line, /are kept/);

  for (const end of [{ kind: 'ran', status: 1 }, { kind: 'ran', status: 2 }, { kind: 'not-packaged' }, { kind: 'not-linux', platform: 'darwin' }] as const) {
    assert.equal(resourceBudgetOutcome(end, 'required').stops, true, 'required: anything but kept limits stops the release');
    assert.equal(resourceBudgetOutcome(end, 'reported').stops, false, 'reported: the release goes on');
    assert.equal(resourceBudgetOutcome(end, 'reported').line, resourceBudgetOutcome(end, 'required').line, 'the same words either way');
  }
  assert.match(resourceBudgetOutcome({ kind: 'ran', status: 1 }, 'reported').line, /MISSED/);
  assert.match(resourceBudgetOutcome({ kind: 'ran', status: 2 }, 'reported').line, /could not run/);
  assert.match(resourceBudgetOutcome({ kind: 'not-linux', platform: 'darwin' }, 'reported').line, /not measured.*darwin/);
  // While 1.4.x ships the Electron app, the limits of the app in its shell are reported (the constant's comment says why).
  assert.equal(RESOURCE_BUDGET_MODE, 'reported');
});
