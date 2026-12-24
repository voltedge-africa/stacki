// The checks every gate runs, in one place: the git hooks and every agent
// harness call these functions, so a human commit and an agent edit are held
// to the same rules by the same code.
//
// Scopes, from fastest to fullest:
// - checkFiles: files an edit just touched. Format, the policy scan, lint.
// - checkStaged: the same three over the staged content of a commit (pre-commit).
// - checkChanged: everything that differs from HEAD, plus Studio's static check,
//   the type checker and the test source path scan over test/. No test runner
//   starts here.
// - The full gate, `bun run test`, is not here: it builds and runs every test.

import fs from 'node:fs';
import path from 'node:path';
import { assert } from './assert.mts';
import { runChild, type ChildResult } from './child.mts';
import { checkStudio, studioAffected } from './studioChecks.mts';
import { POLICY_LIMITS } from './limits.mts';
import { withStagedTree } from './stagedTree.mts';
import { formatViolations, isExempt, normalizePath, repositoryFiles, scanPaths } from './scan.mts';
import { sourcePathViolations } from './sourcePathScan.mts';

export type CheckOutcome = { readonly kind: 'pass' } | { readonly kind: 'fail'; readonly report: string };

// How the formatter treats the files: rewrite them in place (an agent's own edit,
// where formatting is deterministic and a round trip is waste), or only check
// them (a commit, where the author decides what is staged).
export type FormatMode = 'write' | 'check';

const LINTED_EXTENSIONS = new Set(['.cjs', '.js', '.jsx', '.mjs', '.mts', '.ts', '.tsx']);
// Each build target has its own module and library settings. The broad root
// program alone cannot catch an import that fails the Electron build.
const TYPE_PROJECTS = [
  'tsconfig.json',
  'scripts/tsconfig.json',
  'scripts/tsconfig.build.json',
  'shared/tsconfig.json',
  'electron/tsconfig.json',
  'electron/tsconfig.morph.json',
  'electron/tsconfig.preload.json',
] as const;

export function repositoryRoot(): string {
  return path.resolve(import.meta.dirname, '..', '..');
}

// Studio's own check is not here: it is the finish check's alone (checkChanged), since after
// each agent edit it re-ran on every keystroke-sized change (decision D9,
// docs/engineering-plan.md) and the owner took it out of pre-commit on 2026-12-24.
export function checkFiles(root: string, candidates: readonly string[], options: { readonly format: FormatMode }): CheckOutcome {
  const files = relevantFiles(root, candidates);
  const sections: string[] = [];
  // Batches bound each child's command line and memory; every file is checked.
  const batchSize = POLICY_LIMITS.filesPerCheckMax;
  for (let start = 0; start < files.length; start += batchSize) {
    sections.push(...checkBatch(root, files.slice(start, start + batchSize), options.format));
  }
  return outcome(sections);
}

// The staged files of a commit, judged on what the commit holds: checkFiles runs inside the
// staged tree (stagedTree.mts), so a partly staged file is checked as staged, and a file
// deleted from the disk but still staged is checked too. Findings name repository paths.
export function checkStaged(root: string): CheckOutcome {
  const files = stagedFiles(root).filter((file) => !isExempt(file));
  if (files.length === 0) {
    return { kind: 'pass' };
  }
  return withStagedTree(root, (stagedRoot) => {
    const checked = checkFiles(stagedRoot, files, { format: 'check' });
    if (checked.kind === 'pass') {
      return checked;
    }
    // A tool that prints absolute paths would name the temporary folder, which is gone by the time anyone reads the report.
    return { kind: 'fail', report: checked.report.split(`${stagedRoot}${path.sep}`).join('') };
  });
}

function checkBatch(root: string, files: readonly string[], format: FormatMode): string[] {
  assert(files.length > 0, 'checkBatch: a batch has files');
  assert(files.length <= POLICY_LIMITS.filesPerCheckMax, 'checkBatch: batch exceeds the limit');
  const sections: string[] = [];
  const formatted = runFormat(root, files, format);
  if (formatted.status !== 0) {
    sections.push(section('Format', formatted.stdout + formatted.stderr));
  }
  const violations = scanPaths(root, files);
  if (violations.length > 0) {
    sections.push(section('Policy scan', formatViolations(violations)));
  }
  const linted = files.filter((file) => LINTED_EXTENSIONS.has(path.extname(file)));
  if (linted.length > 0) {
    const lint = runLint(root, linted);
    if (lint.status !== 0) {
      sections.push(section('Lint', lint.stdout + lint.stderr));
    }
  }
  return sections;
}

export function checkChanged(root: string): CheckOutcome {
  const files = changedFiles(root);
  const fileOutcome = checkFiles(root, files, { format: 'check' });
  const sections = fileOutcome.kind === 'fail' ? [fileOutcome.report] : [];
  // Studio's static check (assemble, two compilers, lint and formatting over all of Studio, about a
  // minute; its test batches run only in the full gate) when the files touch what Studio is built from.
  if (studioAffected(files)) {
    const studio = checkStudio(root, 'check');
    if (studio.status !== 0) {
      sections.push(section('Studio', studio.stdout + studio.stderr));
    }
  }
  // Config edits and deleted modules can break compilation without leaving a
  // changed TypeScript file. Incremental checks make unconditional coverage cheap.
  const types = runTypeCheck(root);
  if (types.status !== 0) {
    sections.push(section('TypeScript', types.stdout + types.stderr));
  }
  // A static scan of the whole of test/, not a test run: a rename can leave an
  // unchanged test naming a stale path, and no test runner starts at an agent's finish.
  const paths = sourcePathViolations(root, repositoryFiles(root));
  if (paths.length > 0) {
    sections.push(section('Test source paths', formatViolations(paths)));
  }
  return outcome(sections);
}

// Files that differ from HEAD — staged, unstaged, or new and not ignored —
// that still exist. A deletion needs no check of its own.
export function changedFiles(root: string): readonly string[] {
  const tracked = git(root, ['diff', '--name-only', '-z', 'HEAD']);
  const untracked = git(root, ['ls-files', '-z', '--others', '--exclude-standard']);
  const names = new Set([...splitNul(tracked), ...splitNul(untracked)]);
  return [...names].filter((file) => fs.existsSync(path.join(root, file))).sort();
}

function stagedFiles(root: string): readonly string[] {
  const staged = git(root, ['diff', '--cached', '--name-only', '-z', '--diff-filter=ACMR']);
  return splitNul(staged);
}

export function runTypeCheck(root: string): ChildResult {
  const compiler = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc');
  const cache = path.join(root, 'node_modules', '.cache', 'tsc');
  for (const project of TYPE_PROJECTS) {
    const cacheName = project.replaceAll('/', '-').replace('.json', '.tsbuildinfo');
    const result = runChild(process.execPath, [compiler, '--project', project, '--noEmit', '--incremental', '--tsBuildInfoFile', path.join(cache, cacheName)], {
      cwd: root,
    });
    if (result.status !== 0) {
      return result;
    }
  }
  return { status: 0, stdout: '', stderr: '' };
}

/** `vp lint` over the named files, or over everything with `['.']`. The rules are in lintConfig.mts. */
export function runLint(root: string, files: readonly string[]): ChildResult {
  assert(files.length <= POLICY_LIMITS.filesPerCheckMax, 'runLint: file limit exceeded');
  // A changed file may be one the policy leaves out (a fixture, Studio's own code), which is not an error.
  return runVitePlus(root, ['lint', '--deny-warnings', '--no-error-on-unmatched-pattern', ...files]);
}

/** `vp fmt` over the named files. The options, and what is left unformatted, are in formatConfig.mts. */
export function runFormat(root: string, files: readonly string[], mode: FormatMode): ChildResult {
  assert(files.length <= POLICY_LIMITS.filesPerCheckMax, 'runFormat: file limit exceeded');
  return runVitePlus(root, ['fmt', mode === 'write' ? '--write' : '--check', '--no-error-on-unmatched-pattern', ...files]);
}

function runVitePlus(root: string, argumentsList: readonly string[]): ChildResult {
  return runChild(process.execPath, [path.join(root, 'node_modules', 'vite-plus', 'bin', 'vp'), ...argumentsList], { cwd: root });
}

// Normalized, existing, and not exempt. Bounded by the scan's file limit: a
// change larger than the repository limit is a mistake to stop at.
function relevantFiles(root: string, candidates: readonly string[]): readonly string[] {
  assert(candidates.length <= POLICY_LIMITS.scanFilesMax, 'relevantFiles: file limit exceeded');
  const files = candidates
    .map((file) => normalizePath(root, file))
    .filter((file) => !file.startsWith('..'))
    .filter((file) => !isExempt(file))
    .filter((file) => fs.existsSync(path.join(root, file)));
  return [...new Set(files)];
}

function git(root: string, argumentsList: readonly string[]): string {
  const result = runChild('git', argumentsList, { cwd: root });
  assert(result.status === 0, `git ${argumentsList.join(' ')} failed: ${result.stderr}`);
  return result.stdout;
}

function splitNul(text: string): readonly string[] {
  return text.split('\0').filter((entry) => entry.length > 0);
}

function section(title: string, body: string): string {
  return `── ${title} ──\n${body.trim()}`;
}

function outcome(sections: readonly string[]): CheckOutcome {
  if (sections.length === 0) {
    return { kind: 'pass' };
  }
  return { kind: 'fail', report: sections.join('\n\n') };
}
