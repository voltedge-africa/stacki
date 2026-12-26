// The policy every agent harness enforces, as pure functions of the tool call
// the agent is about to make. Harness adapters (hook.mts for Claude Code and
// Codex, .pi/extensions/webstudio-policy for Pi) only translate their protocol to
// these calls and back, so the three agents are held to one rule set.
//
// Two decisions are made before a tool runs:
// - commandVerdict: a shell command that would switch a gate off, or copy the
//   whole checkout (copyGuard.mts).
// - pathVerdict: an edit inside git's own directory.
// Checks after an edit, and before the agent stops, live in policy/checks.mts.

import path from 'node:path';
import { assert } from '../policy/assert.mts';
import { normalizePath } from '../policy/scan.mts';
import { COPY_REFUSAL, copiesCheckout } from './copyGuard.mts';
import { commandSegments, tokenize } from './shellWords.mts';

export { commandSegments, tokenize };

export type Verdict = { readonly kind: 'allow' } | { readonly kind: 'deny'; readonly reason: string };

const ALLOW: Verdict = { kind: 'allow' };
const COMMAND_CHARS_MAX = 200_000;

// An edit to any file in the working tree is allowed, the files that define the gates included: the
// owner ruled on 2026-12-24 that asking a human before each of those edits was too rigid, and CI
// stays the gate no edit can talk around. What is refused is damage the working tree cannot show:
// git's own state, a skipped hook, a copy of the whole checkout.
export function pathVerdict(file: string): Verdict {
  assert(!file.includes('\\'), 'pathVerdict: paths use forward slashes');
  assert(!file.startsWith('/'), 'pathVerdict: paths are repository-relative');
  if (file.startsWith('.git/')) {
    return { kind: 'deny', reason: 'The .git directory is git’s own state; use git commands.' };
  }
  return ALLOW;
}

// Git subcommands that run hooks, and so accept --no-verify.
const HOOKED_SUBCOMMANDS = new Set(['am', 'commit', 'merge', 'push', 'rebase', 'revert']);
const HOOK_SETTINGS = /^core\.hookspath\b/i;
const BYPASS_REASON =
  'This would skip the repository hooks, which hold the same checks as CI. Fix the ' + 'finding instead; if a hook itself is wrong, change the hook.';

// `cwd` is where the agent's shell is, which relative paths are read from.
export function commandVerdict(command: string, root: string, cwd: string = root): Verdict {
  assert(command.length <= COMMAND_CHARS_MAX, 'commandVerdict: command exceeds the size limit');
  assert(path.isAbsolute(root), 'commandVerdict: the root is absolute');
  if (/\.git\/hooks\b/.test(command)) {
    return { kind: 'deny', reason: `Writing git's own hook directory. ${BYPASS_REASON}` };
  }
  for (const segment of commandSegments(command)) {
    const verdict = gitSegmentVerdict(tokenize(segment));
    if (verdict.kind !== 'allow') {
      return verdict;
    }
  }
  if (copiesCheckout(command, root, cwd)) {
    return { kind: 'deny', reason: COPY_REFUSAL };
  }
  return ALLOW;
}

function gitSegmentVerdict(tokens: readonly string[]): Verdict {
  const gitIndex = tokens.findIndex((token) => token === 'git' || token.endsWith('/git'));
  if (gitIndex < 0) {
    return ALLOW;
  }
  const rest = tokens.slice(gitIndex + 1);
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    assert(token !== undefined, 'gitSegmentVerdict: index within tokens');
    // `git -c core.hooksPath=/dev/null commit …`
    if (token === '-c' || token.startsWith('--config-env')) {
      const setting = rest[index + 1] ?? '';
      if (HOOK_SETTINGS.test(setting)) {
        return { kind: 'deny', reason: `Overriding core.hooksPath. ${BYPASS_REASON}` };
      }
    }
  }
  const subcommandIndex = subcommandPosition(rest);
  const subcommand = rest[subcommandIndex];
  const arguments_ = rest.slice(subcommandIndex + 1);
  if (subcommand === 'config') {
    return configVerdict(arguments_);
  }
  if (subcommand === undefined || !HOOKED_SUBCOMMANDS.has(subcommand)) {
    return ALLOW;
  }
  if (arguments_.includes('--no-verify')) {
    return { kind: 'deny', reason: `\`git ${subcommand} --no-verify\`. ${BYPASS_REASON}` };
  }
  // `-n` is --no-verify only for commit; a cluster such as `-anm` includes it.
  if (subcommand === 'commit') {
    if (arguments_.some(isNoVerifyCluster)) {
      return { kind: 'deny', reason: `\`git commit -n\`. ${BYPASS_REASON}` };
    }
  }
  return ALLOW;
}

// Global options before the subcommand that take the next word as their
// value: `git -C ../repo commit` runs commit, not a command named ../repo.
const GLOBAL_OPTIONS_WITH_VALUE = new Set(['-C', '-c', '--config-env', '--exec-path', '--git-dir', '--namespace', '--super-prefix', '--work-tree']);

function subcommandPosition(rest: readonly string[]): number {
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    assert(token !== undefined, 'subcommandPosition: index within tokens');
    if (GLOBAL_OPTIONS_WITH_VALUE.has(token)) {
      index += 1;
      continue;
    }
    if (!token.startsWith('-')) {
      return index;
    }
  }
  return rest.length;
}

// `git config core.hooksPath` reads the setting; with a value, `--unset`, or
// `--replace-all` it changes it.
function configVerdict(arguments_: readonly string[]): Verdict {
  const keyIndex = arguments_.findIndex((token) => HOOK_SETTINGS.test(token));
  if (keyIndex < 0) {
    return ALLOW;
  }
  if (arguments_.some((token) => token === '--get' || token === '--get-all')) {
    return ALLOW;
  }
  const unsets = arguments_.some((token) => token.startsWith('--unset'));
  const hasValue = keyIndex < arguments_.length - 1;
  if (unsets || hasValue) {
    return { kind: 'deny', reason: `Changing core.hooksPath. ${BYPASS_REASON}` };
  }
  return ALLOW;
}

// A short-option cluster that includes n: `-n`, `-an`, `-nm`. A cluster stops
// at the first option that takes a value (m, F, c, C, t, S, u), since the rest
// of the token is that value (`-mnote` is a message).
function isNoVerifyCluster(token: string): boolean {
  if (!/^-[A-Za-z]+$/.test(token)) {
    return false;
  }
  for (const letter of token.slice(1)) {
    if (letter === 'n') {
      return true;
    }
    if ('mFcCtSu'.includes(letter)) {
      return false;
    }
  }
  return false;
}

// The files a Codex `apply_patch` touches, read from its patch headers.
// Every string in the tool input is searched, so the check does not depend on
// which field the harness puts the patch in.
export function patchPaths(input: unknown): readonly string[] {
  const found = new Set<string>();
  for (const text of stringsWithin(input)) {
    for (const match of text.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)) {
      found.add((match[1] ?? '').trim());
    }
    for (const match of text.matchAll(/^\*\*\* Move to: (.+)$/gm)) {
      found.add((match[1] ?? '').trim());
    }
  }
  return [...found].filter((file) => file.length > 0);
}

const STRINGS_NODES_MAX = 10_000;

function stringsWithin(input: unknown): readonly string[] {
  const strings: string[] = [];
  const pending: unknown[] = [input];
  let visited = 0;
  while (pending.length > 0) {
    visited += 1;
    assert(visited <= STRINGS_NODES_MAX, 'stringsWithin: payload exceeds the node limit');
    const value = pending.pop();
    if (typeof value === 'string') {
      strings.push(value);
    } else if (Array.isArray(value)) {
      const items: readonly unknown[] = value;
      pending.push(...items);
    } else if (typeof value === 'object' && value !== null) {
      const items: readonly unknown[] = Object.values(value);
      pending.push(...items);
    }
  }
  return strings;
}

// A path a tool names, relative to the repository with forward slashes, or
// absent when it lies outside the repository (not this repository's business).
export function repositoryPath(root: string, base: string, file: string): string | undefined {
  assert(path.isAbsolute(root), 'repositoryPath: the root is absolute');
  const relative = normalizePath(root, path.resolve(base, file));
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    return undefined;
  }
  return relative;
}
