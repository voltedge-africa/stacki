#!/usr/bin/env node
// The dead-code check: files nothing loads, and exports nothing imports, measured by knip
// (docs/dependencies.md says why knip). Run alone with `bun run check:dead-code`; the gate runs it
// among its static checks.
//
// What fails:
//   - Any unused file. Every file is reached from an entry in scripts/gate/knipConfig.mts, or it is
//     dead and is deleted. A file loaded only by a path string, a spawn, a fork, a worker or an
//     esbuild entry string is invisible to knip: it goes into the config's `entry` list with a
//     comment naming the line that loads it.
//   - More unused exports, or more unused types, than scripts/gate/deadCodeBaseline.json records.
//     The counts only go down, as adapter-surface's do (adapterSurface.ts): a new unused export
//     fails, and a count below its baseline is reported so the baseline is lowered in the same
//     change. An export used only in its own file loses `export`; one used nowhere is deleted.
//
// Everything else knip reports (dependencies it thinks unused or unlisted, duplicate exports) is
// printed as a count and never fails: knip cannot see how Electron, sharp or the build tools load
// some packages, so those findings are a person's to judge (`--list` prints them).
//
// `--list` prints every unused export and type, and every other finding, under the summary.
//
// Style: a short synchronous child-process wrapper compiled to CommonJS like the other gate scans
// (adapterSurface.ts, testTimingScan.ts), not an Effect program (AGENTS.md §18): it owns no
// resource beyond one child it waits for and one temporary file, and the gate runs it as a whole
// process with its own time and memory bounds.

import childProcess = require('node:child_process');
import fs = require('node:fs');
import os = require('node:os');
import path = require('node:path');
import { repositoryRoot } from '../lib/repoRoot';

/** The counts the check holds; each may only shrink. */
export interface DeadCodeBaseline {
  readonly exports: number;
  readonly types: number;
}

/** One finding of knip's: the file it is in, and the name knip gives it. */
export interface DeadCodeFinding {
  readonly file: string;
  readonly name: string;
  /** 1-based, when knip gives one. */
  readonly line: number | undefined;
}

/** Knip's report, grouped by issue type (`files`, `exports`, `types`, `dependencies`, …). */
export interface DeadCodeReport {
  readonly byType: ReadonlyMap<string, readonly DeadCodeFinding[]>;
}

const BASELINE_FILE = 'scripts/gate/deadCodeBaseline.json';
const CONFIG_FILE = 'scripts/gate/knipConfig.mts';
const HELD_TYPES = ['exports', 'types'] as const;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** The committed baseline, parsed: `{ "exports": <count>, "types": <count> }`. */
export function parseDeadCodeBaseline(input: unknown): DeadCodeBaseline {
  if (!isRecord(input)) {
    throw new Error(`${BASELINE_FILE}: expected an object`);
  }
  const exportsCount = input['exports'];
  const typesCount = input['types'];
  if (!isCount(exportsCount)) {
    throw new Error(`${BASELINE_FILE}: "exports" must be a count`);
  }
  if (!isCount(typesCount)) {
    throw new Error(`${BASELINE_FILE}: "types" must be a count`);
  }
  return { exports: exportsCount, types: typesCount };
}

function parseNamed(file: string, input: unknown): DeadCodeFinding {
  if (!isRecord(input) || typeof input['name'] !== 'string') {
    throw new Error(`knip report: a finding in ${file} has no name`);
  }
  const line = input['line'];
  return { file, name: input['name'], line: isCount(line) ? line : undefined };
}

function parseFinding(file: string, input: unknown): DeadCodeFinding {
  if (!Array.isArray(input)) {
    return parseNamed(file, input);
  }
  // A duplicate is a group: the names one export goes by (`[{ name: 'A' }, { name: 'B' }]`), reported as `A = B`.
  const group = input.map((member) => parseNamed(file, member));
  const first = group[0];
  if (first === undefined) {
    throw new Error(`knip report: an empty group in ${file}`);
  }
  return { file, name: group.map((member) => member.name).join(' = '), line: first.line };
}

/** Knip's JSON report (`--reporter json`): `{ issues: [{ file, <type>: [{ name, line? }] }] }`. Every array-valued
 * field of an issue is one issue type; `owners` names code owners, not findings. */
export function parseDeadCodeReport(input: unknown): DeadCodeReport {
  if (!isRecord(input) || !Array.isArray(input['issues'])) {
    throw new Error('knip report: expected an object with an issues list');
  }
  const byType = new Map<string, DeadCodeFinding[]>();
  for (const issue of input['issues']) {
    if (!isRecord(issue) || typeof issue['file'] !== 'string') {
      throw new Error('knip report: an issue has no file');
    }
    const file = issue['file'];
    for (const [type, findings] of Object.entries(issue)) {
      if (type === 'owners' || !Array.isArray(findings)) {
        continue;
      }
      const list = byType.get(type) ?? [];
      for (const finding of findings) {
        list.push(parseFinding(file, finding));
      }
      byType.set(type, list);
    }
  }
  return { byType };
}

function findingsOf(report: DeadCodeReport, type: string): readonly DeadCodeFinding[] {
  return report.byType.get(type) ?? [];
}

/** Runs knip over the repository and returns its parsed report. The report goes through a temporary file, so its
 * size is bounded by nothing but the tree it describes. */
function runKnip(root: string): DeadCodeReport {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-dead-code-'));
  const output = path.join(folder, 'knip.json');
  try {
    const knip = path.join(root, 'node_modules', 'knip', 'bin', 'knip.js');
    const argumentsList = [knip, '--config', CONFIG_FILE, '--reporter', 'json', '--output-file', `json=${output}`, '--no-progress', '--no-exit-code'];
    // Knip's configuration hints (an entry pattern that matches nothing) reach the reader on stderr.
    const run = childProcess.spawnSync(process.execPath, argumentsList, { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
    if (run.error !== undefined) {
      throw run.error;
    }
    if (run.status !== 0) {
      throw new Error(`knip exited with ${String(run.status ?? run.signal)} before it reported`);
    }
    const parsed: unknown = JSON.parse(fs.readFileSync(output, 'utf8'));
    return parseDeadCodeReport(parsed);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

function describe(finding: DeadCodeFinding): string {
  return `${finding.file}${finding.line === undefined ? '' : `:${finding.line}`} ${finding.name}`;
}

function main(): void {
  const root = repositoryRoot();
  const baselineInput: unknown = JSON.parse(fs.readFileSync(path.join(root, BASELINE_FILE), 'utf8'));
  const baseline = parseDeadCodeBaseline(baselineInput);
  const report = runKnip(root);
  const listing = process.argv.includes('--list');
  let failed = false;

  const files = findingsOf(report, 'files');
  console.log(`${String(files.length).padStart(5)} unused files (held at 0)`);
  for (const file of files) {
    console.error(`      ${file.name}`);
  }
  if (files.length > 0) {
    failed = true;
    console.error(`      delete each file nothing loads, or add it to \`entry\` in ${CONFIG_FILE} with the line that loads it.`);
  }

  for (const type of HELD_TYPES) {
    const found = findingsOf(report, type);
    const held = baseline[type];
    console.log(`${String(found.length).padStart(5)} unused ${type} (baseline ${held})`);
    if (found.length > held) {
      failed = true;
      const how = 'remove `export` where the name is used only in its own file, or delete what nothing uses';
      console.error(`      grew by ${found.length - held}: ${how} (\`bun run check:dead-code -- --list\` lists them).`);
    } else if (found.length < held) {
      console.log(`      ${held - found.length} below baseline — lower "${type}" in ${BASELINE_FILE}.`);
    }
  }

  const reported = [...report.byType.entries()].filter(([type, found]) => type !== 'files' && !HELD_TYPES.some((held) => held === type) && found.length > 0);
  for (const [type, found] of reported) {
    console.log(`${String(found.length).padStart(5)} ${type} (reported, not held)`);
  }

  if (listing) {
    for (const [type, found] of report.byType) {
      for (const finding of found) {
        console.log(`  ${type} ${describe(finding)}`);
      }
    }
  }
  if (failed) {
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main();
}
