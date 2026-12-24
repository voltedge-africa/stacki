// The checkout an agent hook judges: the git top level of the folder the agent
// session works in (the payload's `cwd`), not the checkout the hook script was
// started from. Claude Code starts the hook from `$CLAUDE_PROJECT_DIR`, which for
// a session working in a git worktree can be the main checkout; judging from the
// script's own place then checked the main checkout's changes at the session's
// finish and read the session's edits as paths outside the repository, so a gate
// file edited in the worktree was neither asked about nor checked.
//
// The payload's folder is outside data (AGENTS.md §2): it is used only when it is
// an absolute path to a folder inside a checkout of this repository, meaning a
// working tree that shares the script checkout's git directory (the main checkout
// or one of its worktrees). Anything else falls back to the script's own checkout,
// the behaviour from before, and says why, so a wrong root is visible rather than
// quietly checking a different tree.

import fs from 'node:fs';
import path from 'node:path';
import { assert } from '../policy/assert.mts';
import { runChild } from '../policy/child.mts';

export type SessionRoot =
  | { readonly kind: 'session'; readonly root: string }
  // The payload's folder was missing or unusable; `root` is the script's checkout.
  | { readonly kind: 'fallback'; readonly root: string; readonly reason: string };

// Two git calls are the whole cost; a hook that waits longer than this on them has a hung git.
const GIT_TIMEOUT_MS = 10_000;

export function sessionRoot(cwd: string | undefined, scriptRoot: string): SessionRoot {
  assert(path.isAbsolute(scriptRoot), 'sessionRoot: the script root is absolute');
  if (cwd === undefined) {
    return fallback(scriptRoot, 'the hook payload names no cwd');
  }
  if (!path.isAbsolute(cwd)) {
    return fallback(scriptRoot, `the hook payload's cwd is not absolute (${cwd})`);
  }
  const stat = fs.statSync(cwd, { throwIfNoEntry: false });
  if (stat === undefined) {
    return fallback(scriptRoot, `the hook payload's cwd does not exist (${cwd})`);
  }
  if (!stat.isDirectory()) {
    return fallback(scriptRoot, `the hook payload's cwd is not a folder (${cwd})`);
  }
  const session = checkoutOf(cwd);
  if (session === undefined) {
    return fallback(scriptRoot, `${cwd} is not inside a git checkout`);
  }
  if (session.topLevel === realPath(scriptRoot)) {
    return { kind: 'session', root: session.topLevel };
  }
  const script = checkoutOf(scriptRoot);
  if (script === undefined) {
    return fallback(scriptRoot, `the hook's own checkout ${scriptRoot} is not a git checkout`);
  }
  if (session.commonDirectory === script.commonDirectory) {
    return { kind: 'session', root: session.topLevel };
  }
  return fallback(scriptRoot, `${session.topLevel} is a checkout of another repository`);
}

interface Checkout {
  // The working tree's top folder, with symbolic links resolved.
  readonly topLevel: string;
  // The git directory every worktree of one repository shares.
  readonly commonDirectory: string;
}

function checkoutOf(folder: string): Checkout | undefined {
  const result = runChild('git', ['-C', folder, 'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir'], {
    cwd: folder,
    timeoutMs: GIT_TIMEOUT_MS,
  });
  if (result.status !== 0) {
    return undefined;
  }
  const lines = result.stdout.split('\n').filter((line) => line.length > 0);
  assert(lines.length === 2, `sessionRoot: git rev-parse printed ${lines.length} lines, expected the top level and the common directory`);
  const [topLevel, commonDirectory] = lines;
  assert(topLevel !== undefined, 'sessionRoot: git rev-parse printed the top level');
  assert(commonDirectory !== undefined, 'sessionRoot: git rev-parse printed the common directory');
  return { topLevel: realPath(topLevel), commonDirectory: realPath(commonDirectory) };
}

// One spelling per folder, so two names of the same checkout compare equal.
function realPath(folder: string): string {
  return fs.realpathSync.native(path.resolve(folder));
}

function fallback(scriptRoot: string, reason: string): SessionRoot {
  return { kind: 'fallback', root: scriptRoot, reason };
}
