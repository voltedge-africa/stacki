// The staged tree: what a commit contains, written out where the checks can
// read it. Pre-commit judges the commit, not the working tree; with a file
// partly staged the two differ, and checking the disk copy judged content the
// commit did not hold (committee action 6, 2026-12-24).
//
// Method: `git checkout-index --all` writes every index entry into a fresh
// temporary folder, so the folder holds the commit's whole tree, its own
// vite.config.mts and lint and format policy included. The checks then run
// there exactly as they run in the checkout: the same vp binary, configuration
// found from the folder's root, and type-aware lint resolving imports against
// the staged versions of the other files. What git ignores and the tools need
// to resolve — installs (node_modules) and build output (dist, which
// `#dist/*` imports name) — is the environment, not content, so it is linked
// in from the checkout rather than copied. The index is the repository's
// tracked files, a few megabytes, never the installs or the agent worktrees.
//
// The folder is removed on every path out, the links first so removal can
// never reach through one into the checkout. A process killed outright leaves
// it in the system's temporary folder, named webstudio-staged-*.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assert } from './assert.mts';
import { runChild } from './child.mts';
import { POLICY_LIMITS } from './limits.mts';

// Ignored folders the checks resolve against: installs and build output, at any depth.
const ENVIRONMENT_FOLDER = /(?:^|\/)(?:node_modules|dist)\/$/;
// Whole checkouts of other branches: never linked, never walked.
const AGENT_WORKTREES = /^\.claude\//;

/** Runs `check` with the root of a temporary folder that holds the staged tree, and removes the folder afterwards. */
export function withStagedTree<Result>(root: string, check: (stagedRoot: string) => Result): Result {
  assert(path.isAbsolute(root), 'withStagedTree: the root is absolute');
  const stagedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-staged-'));
  const links: string[] = [];
  try {
    // The trailing separator makes the prefix a folder: git joins prefix and path as text.
    const exported = runChild('git', ['checkout-index', '--all', `--prefix=${stagedRoot}${path.sep}`], { cwd: root });
    assert(exported.status === 0, `withStagedTree: git checkout-index failed: ${exported.stderr}`);
    for (const folder of environmentFolders(root)) {
      links.push(linkInto(root, stagedRoot, folder));
    }
    return check(stagedRoot);
  } finally {
    for (const link of links) {
      fs.unlinkSync(link);
    }
    fs.rmSync(stagedRoot, { recursive: true, force: true });
  }
}

// Ignored installs and build output that exist in the checkout, repository-relative, without the trailing slash.
function environmentFolders(root: string): readonly string[] {
  const listing = runChild('git', ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory'], { cwd: root });
  assert(listing.status === 0, `withStagedTree: git ls-files failed: ${listing.stderr}`);
  const entries = listing.stdout.split('\0').filter((entry) => entry.length > 0);
  assert(entries.length <= POLICY_LIMITS.scanFilesMax, 'withStagedTree: more ignored entries than the limit');
  return entries
    .filter((entry) => ENVIRONMENT_FOLDER.test(entry))
    .filter((entry) => !AGENT_WORKTREES.test(entry))
    .map((entry) => entry.slice(0, -1));
}

function linkInto(root: string, stagedRoot: string, folder: string): string {
  const link = path.join(stagedRoot, folder);
  assert(!fs.existsSync(link), `withStagedTree: ${folder} is ignored, so the index has nothing there`);
  fs.mkdirSync(path.dirname(link), { recursive: true });
  // A junction on Windows needs no developer mode; elsewhere the type is ignored.
  fs.symlinkSync(path.join(root, folder), link, 'junction');
  return link;
}
