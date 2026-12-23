// Goal: release:preflight proves exactly the tree release:ship will release: it refuses a checkout
// that is not origin/main or has any changed or untracked file, and it starts Bun without a shell
// on every platform (a bare package manager fails on Windows, the bare-package-manager-spawn class).
// Methodology: the pure checkoutProblem and bunBinary get good and bad inputs; the package
// script that runs the preflight is pinned.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'vite-plus/test';
import { bunBinary, checkoutProblem } from '../../../scripts/release/releasePreflight.mts';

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
