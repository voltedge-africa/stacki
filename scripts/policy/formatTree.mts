#!/usr/bin/env node
// Formats the whole repository the way git sees it: tracked files, plus new files that no
// ignore list hides, `.git/info/exclude` and the global excludes file included. `vp fmt .`
// walks the folder instead and reads only `.gitignore`, so a contributor's local notes
// folder failed the gate (issue #78). What the policy leaves unformatted
// (formatConfig.mts) still applies to the files named here, so a clean checkout is
// checked exactly as `vp fmt --check .` would check it.
//
//   node scripts/policy/formatTree.mts --check    names each file that is not formatted
//   node scripts/policy/formatTree.mts --write    formats them
//
// The files go in batches that keep each command line under the operating system's limit
// (about 32,000 characters on Windows).

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { repositoryRoot, runFormat, type FormatMode } from './checks.mts';
import { POLICY_LIMITS } from './limits.mts';
import { repositoryFiles } from './scan.mts';

const COMMAND_CHARS_MAX = 20_000;

/** Splits files into batches bounded by count and by total characters. */
export function batchFiles(files: readonly string[]): readonly (readonly string[])[] {
  const batches: string[][] = [];
  let current: string[] = [];
  let characters = 0;
  for (const file of files) {
    const full = characters + file.length + 1 > COMMAND_CHARS_MAX || current.length >= POLICY_LIMITS.filesPerCheckMax;
    if (full && current.length > 0) {
      batches.push(current);
      current = [];
      characters = 0;
    }
    current.push(file);
    characters += file.length + 1;
  }
  if (current.length > 0) {
    batches.push(current);
  }
  return batches;
}

/** Formats, or checks, every file git considers part of the repository; the worst status wins. */
export function formatTree(root: string, mode: FormatMode): number {
  const files = repositoryFiles(root).filter((file) => fs.statSync(path.join(root, file), { throwIfNoEntry: false })?.isFile() === true);
  let status = 0;
  for (const batch of batchFiles(files)) {
    const result = runFormat(root, batch, mode);
    if (result.status !== 0) {
      process.stdout.write(result.stdout);
      process.stderr.write(result.stderr);
      status = result.status;
    }
  }
  return status;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = formatTree(repositoryRoot(), process.argv.includes('--write') ? 'write' : 'check');
}
