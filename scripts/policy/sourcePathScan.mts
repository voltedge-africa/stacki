// Test source paths: tests name repository files in the one spelling the layout
// tool (scripts/move/moveSources.mts) can follow when a file moves — a whole
// repository path in one string, repoPath('src/editor/pageEdits.ts') — so a move
// can never leave a test reading the wrong file or stubbing nothing.
//
// Each test file under test/ is read line by line and every spelling the tool
// cannot see is reported: `'..'` path pieces and `../src/` relative paths (they
// break when the test moves), a regular expression over a source folder (it stops
// matching when the folder moves, silently), and a stale `.js` name for a
// TypeScript file. This was a Vitest suite until the owner ruled that no test
// runner starts at an agent's finish; as a plain scan it needs no build and no
// runner, so the finish check, `check:local` and the policy scan all run it.
//
// It scans the whole of test/, not only changed files: renaming `src/a.js` to
// `src/a.ts` makes an unchanged test that still says `src/a.js` stale.

import fs from 'node:fs';
import path from 'node:path';
import { assert } from './assert.mts';
import type { Violation } from './scan.mts';

interface SourcePathRule {
  readonly pattern: RegExp;
  // A line this matches is allowed even when the pattern matches it.
  readonly unless?: RegExp;
  readonly message: string;
}

const ROOTS = 'src|dist|electron|shared|scripts|test';
const RULE_ID = 'test-source-path';
const RULES: readonly SourcePathRule[] = [
  {
    pattern: new RegExp(`'\\.\\.'\\s*,\\s*'(?:${ROOTS})'`),
    message: "path pieces after '..': write repoPath('src/…')",
  },
  {
    pattern: /['"`](?:\.\.\/)+dist\//,
    message: 'build output relative to the test: write #dist/…',
  },
  {
    // A relative module specifier is followed by the tool; the same path in a
    // string (an esbuild stdin, a file read) is not.
    pattern: new RegExp(`['"\`](?:\\.\\./)+(?:${ROOTS}|node_modules)/`),
    unless: /^\s*(?:import\b|export\b.*\bfrom\b|\}\s*from\b|.*\brequire\(\s*['"])/,
    message: "a path relative to the test: write repoPath('src/…')",
  },
  {
    // Package imports do not add extensions: `#dist/electron/x` finds nothing.
    pattern: /#dist\/[\w./-]+(?<!\.js|\.mjs|\.json)['"]/,
    message: 'a #dist import names its file with the extension: #dist/…/x.js',
  },
  {
    // A test's own folder is not where the fixtures are once the test moves.
    pattern: /__dirname,\s*'(?:corpus|fixtures|helpers)'/,
    message: "a test folder from __dirname: write repoPath('test/corpus') and the like",
  },
  {
    pattern: /import\.meta\.dirname,\s*'\.\./,
    message: 'the repository root from import.meta.dirname: use the working directory',
  },
  {
    pattern: /__dirname,\s*'\.\./,
    message: 'the repository root from __dirname: use ROOT or repoPath',
  },
  {
    pattern: /\\\/(?:src|electron|shared)\\\//,
    message: 'a regular expression over a source folder: stub by file (stubSources)',
  },
];
const STALE_NAME = new RegExp(`(?<![\\w./#$-])(?:#|\\./)?((?:${ROOTS})/[\\w./-]+)\\.(js|jsx)\\b`, 'g');
// The file kinds the rule has always covered: the test suites and the plain
// helpers beside them.
const SCANNED = /\.(?:[cm]?js|ts)$/;
// Byte-exact inputs, which are tested as written.
const UNSCANNED_PREFIXES = ['test/fixtures/', 'test/corpus/'];
// Files that hold these spellings as data (the move tool's test and the lint
// rules' cases), and the helper that is the one place the root is found from
// __dirname. This module holds them too, but it sits outside test/.
const EXEMPT = new Set(['test/scripts/eslintPlugin/eslintPlugin.test.ts', 'test/scripts/move/moveSources.test.ts', 'test/helpers/sources.ts']);

// Each spelling a rule names, and two that no rule may reject: checked on every
// scan, so a pattern edited until it catches nothing crashes loudly instead of
// passing every file (AGENTS.md §9).
const CAUGHT_SAMPLES = [
  "path.join(__dirname, '..', 'src', 'Sample.tsx')",
  "require('../dist/electron/main.js')",
  "path.join(__dirname, '../src/Sample.tsx')",
  "'../node_modules/.webstudio-test/sample.bundle.js'",
  "require('#dist/electron/sample')",
  "path.join(__dirname, 'corpus')",
  'build.onLoad({ filter: /\\/src\\/panels\\/[^/]+$/ })',
] as const;
const ALLOWED_SAMPLES = ["repoPath('src/Sample.tsx')", "import { a } from '../../scripts/policy/scan.mts';"] as const;

/**
 * Every test source path finding in the named repository files. `files` is the
 * repository listing (scan.mts repositoryFiles); only test files are read.
 */
export function sourcePathViolations(root: string, files: readonly string[]): readonly Violation[] {
  assert(path.isAbsolute(root), 'sourcePathViolations: the root is absolute');
  assertRulesCatchSamples();
  const found: Violation[] = [];
  for (const file of files.filter(isScanned)) {
    const absolute = path.join(root, file);
    // A file deleted in the working tree has no source left to inspect.
    if (fs.existsSync(absolute)) {
      found.push(...sourcePathFileViolations(file, fs.readFileSync(absolute, 'utf8'), (name) => fs.existsSync(path.join(root, name))));
    }
  }
  return found;
}

/** The findings in one test file. `exists` says whether a repository-relative path names a file. */
export function sourcePathFileViolations(file: string, text: string, exists: (name: string) => boolean): readonly Violation[] {
  assert(!path.isAbsolute(file), 'sourcePathFileViolations: paths are repository-relative');
  const found: Violation[] = [];
  const lines = text.split('\n');
  for (const [index, line] of lines.entries()) {
    for (const rule of RULES) {
      if (ruleCatches(rule, line)) {
        found.push({ file, line: index + 1, rule: RULE_ID, message: rule.message });
      }
    }
    for (const match of line.matchAll(STALE_NAME)) {
      const stem = match[1];
      const extension = match[2];
      assert(stem !== undefined, 'sourcePathFileViolations: a stale-name match has its stem');
      assert(extension !== undefined, 'sourcePathFileViolations: a stale-name match has its extension');
      const written = `${stem}.${extension}`;
      const typed = [`${stem}.ts`, `${stem}.tsx`].find(exists);
      if (typed !== undefined && !exists(written)) {
        found.push({ file, line: index + 1, rule: RULE_ID, message: `${written} is ${typed}` });
      }
    }
  }
  return found;
}

function isScanned(file: string): boolean {
  if (!file.startsWith('test/')) {
    return false;
  }
  if (!SCANNED.test(file)) {
    return false;
  }
  if (EXEMPT.has(file)) {
    return false;
  }
  return !UNSCANNED_PREFIXES.some((prefix) => file.startsWith(prefix));
}

function ruleCatches(rule: SourcePathRule, line: string): boolean {
  if (!rule.pattern.test(line)) {
    return false;
  }
  if (rule.unless === undefined) {
    return true;
  }
  return !rule.unless.test(line);
}

function assertRulesCatchSamples(): void {
  for (const sample of CAUGHT_SAMPLES) {
    assert(
      RULES.some((rule) => ruleCatches(rule, sample)),
      `source path rules: no rule catches ${sample}`,
    );
  }
  for (const sample of ALLOWED_SAMPLES) {
    assert(!RULES.some((rule) => ruleCatches(rule, sample)), `source path rules: a rule rejects ${sample}`);
  }
  // The sample names no real file, so the move tool never rewrites it.
  const stale = [..."load('src/sample.js')".matchAll(STALE_NAME)].map((match) => match[1]);
  assert(stale.length === 1, 'source path rules: the stale-name sample is found once');
  assert(stale[0] === 'src/sample', 'source path rules: the stale-name sample keeps its stem');
}
