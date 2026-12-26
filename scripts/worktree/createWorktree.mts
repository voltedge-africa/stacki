#!/usr/bin/env node
// Makes a git worktree for one agent: its own branch, its own folder outside the
// repository, and its own install of node_modules.
//
//   node scripts/worktree/createWorktree.mts --branch <name> [--base <ref>] [--target <folder>] [--install-only]
//
// Why: agents that shared one checkout raced on files and on `dist/`, and one
// agent's hooks refused another agent's half-done files. The owner's ruling is
// one worktree per agent (docs/agent-worktrees.md). The install is a real one
// with the lockfile frozen, never a link to another checkout's node_modules:
// linked installs share writable caches, and one install already rewrote main's
// lockfile through such a link.
//
// Steps, in order:
//   1. checks, before anything is written: the branch name, the base, the target
//      folder (outside every worktree of this repository, not yet there), and that
//      the branch neither exists nor is checked out anywhere;
//   2. `git worktree add -b <branch> <target> <base>`;
//   3. `bun install --frozen-lockfile` in the target. Its postinstall builds the
//      Desktop runtime (`bun run build:runtime`) and installs the git hooks;
//   4. `npm ci` in `<target>/studio`: Studio is a package of its own that keeps npm;
//   5. Studio's build (`npm run build` in `<target>/studio`), which Desktop's local
//      Studio preview serves from `studio/dist`. `--install-only` stops after step 4.
//
// It runs no tests or gates. It never deletes or changes an existing worktree, and
// it never writes to the main checkout's files (git records the new worktree in the
// shared `.git` folder, which is how worktrees work). When a step fails after the
// worktree was made, the worktree is left as it is and the message says how to
// remove it by hand: a half-made install is easier to finish than to rebuild.
//
// The default target is a folder beside the repository's main checkout, named after
// it, holding one folder per branch: for a main checkout at `~/code/webstudio` and the
// branch `agent/fix-menu`, `~/code/webstudio-worktrees/agent-fix-menu`.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Cause, Data, Effect, Exit } from 'effect';
import { assert } from '../policy/assert.mts';

export const WORKTREE_LIMITS = {
  /** One git query or `git worktree add`: they take well under a second on this repository. */
  gitTimeoutMs: 120_000,
  /**
   * One install or build: a runaway guard, not a budget. A cold `bun install` with its postinstall
   * runtime build takes a few minutes on a developer's machine; this stays ten times above that.
   */
  stepTimeoutMs: 45 * 60_000,
  /** Bytes kept from one captured git query: a runaway guard; a worktree list is a few kilobytes. */
  capturedBytesMax: 8_000_000,
  /** Characters in a branch name: git itself has no limit, but a folder name derives from it. */
  branchCharsMax: 200,
  /** Command-line arguments read: a runaway guard; the script takes at most seven. */
  argumentsMax: 64,
} as const satisfies Record<string, number>;

const USAGE = `Usage: node scripts/worktree/createWorktree.mts --branch <name> [--base <ref>] [--target <folder>] [--install-only]

  --branch <name>    The new branch the worktree works on (required). It must not exist yet.
  --base <ref>       What the branch starts from. Default: main.
  --target <folder>  Where the worktree goes: outside the repository, not existing yet.
                     Default: <repository>-worktrees/<branch with / as -> beside the main checkout.
  --install-only     Install node_modules but skip Studio's build.
  --help             Print this text.`;

const DEFAULT_BASE = 'main';

// ---------------------------------------------------------------------------
// Pure parts: no file system, no processes, so they can be tested alone.
// ---------------------------------------------------------------------------

export type Build = 'studio' | 'none';

export type WorktreeRequest = {
  readonly branch: string;
  readonly base: string;
  /** As typed; resolved against the working directory later. Absent means the default. */
  readonly target: string | undefined;
  readonly build: Build;
};

export type ParsedArguments =
  | { readonly kind: 'help' }
  | { readonly kind: 'create'; readonly request: WorktreeRequest }
  | { readonly kind: 'invalid'; readonly message: string };

const VALUE_FLAGS = ['--branch', '--base', '--target'] as const;
type ValueFlag = (typeof VALUE_FLAGS)[number];

function isValueFlag(flag: string): flag is ValueFlag {
  return VALUE_FLAGS.some((each) => each === flag);
}

/** Reads the command line (without node and the script). Long-form flags only, as `--flag value` or `--flag=value`. */
export function parseArguments(argv: readonly string[]): ParsedArguments {
  if (argv.length > WORKTREE_LIMITS.argumentsMax) {
    return { kind: 'invalid', message: `Too many arguments (${argv.length}).` };
  }
  const values = new Map<ValueFlag, string>();
  let build: Build = 'studio';
  let index = 0;
  while (index < argv.length) {
    const argument = argv[index] ?? '';
    index += 1;
    if (argument === '--help') {
      return { kind: 'help' };
    }
    if (argument === '--install-only') {
      build = 'none';
      continue;
    }
    const equals = argument.indexOf('=');
    const flag = equals === -1 ? argument : argument.slice(0, equals);
    if (!isValueFlag(flag)) {
      return { kind: 'invalid', message: `Unknown argument: ${argument}. Only long-form flags are taken; see --help.` };
    }
    let value: string;
    if (equals === -1) {
      const next = argv[index];
      if (next === undefined) {
        return { kind: 'invalid', message: `${flag} needs a value.` };
      }
      if (next.startsWith('--')) {
        return { kind: 'invalid', message: `${flag} needs a value, not the flag ${next}.` };
      }
      value = next;
      index += 1;
    } else {
      value = argument.slice(equals + 1);
    }
    if (values.has(flag)) {
      return { kind: 'invalid', message: `${flag} is given twice.` };
    }
    if (value.trim().length === 0) {
      return { kind: 'invalid', message: `${flag} needs a value that is not empty.` };
    }
    values.set(flag, value);
  }
  const branch = values.get('--branch');
  if (branch === undefined) {
    return { kind: 'invalid', message: '--branch <name> is required.' };
  }
  const branchProblem = branchNameProblem(branch);
  if (branchProblem !== undefined) {
    return { kind: 'invalid', message: `--branch ${branch}: ${branchProblem}` };
  }
  const base = values.get('--base') ?? DEFAULT_BASE;
  if (base.startsWith('-')) {
    return { kind: 'invalid', message: `--base ${base}: a ref does not start with "-".` };
  }
  return { kind: 'create', request: { branch, base, target: values.get('--target'), build } };
}

/**
 * Why a branch name is refused, or undefined when it is fine. Stricter than git's own rules
 * (`git check-ref-format --branch`, which runs as well): the name also becomes a folder name,
 * so it keeps to letters, digits and `._/-`.
 */
export function branchNameProblem(branch: string): string | undefined {
  if (branch.length > WORKTREE_LIMITS.branchCharsMax) {
    return `longer than ${WORKTREE_LIMITS.branchCharsMax} characters.`;
  }
  if (!/^[A-Za-z0-9._/-]+$/.test(branch)) {
    return 'use only letters, digits, ".", "_", "-" and "/".';
  }
  if (branch.startsWith('-')) {
    return 'a branch name does not start with "-".';
  }
  if (branch.startsWith('/')) {
    return 'a branch name does not start with "/".';
  }
  if (branch.endsWith('/')) {
    return 'a branch name does not end with "/".';
  }
  if (branch.includes('//')) {
    return 'a branch name has no empty part ("//").';
  }
  if (branch.includes('..')) {
    return 'a branch name has no "..".';
  }
  if (branch.endsWith('.lock')) {
    return 'a branch name does not end with ".lock".';
  }
  if (branch.endsWith('.')) {
    return 'a branch name does not end with ".".';
  }
  if (branch.split('/').some((part) => part.startsWith('.'))) {
    return 'no part of a branch name starts with ".".';
  }
  if (branch === 'HEAD') {
    return '"HEAD" is not a branch name.';
  }
  return undefined;
}

/** The folder name a branch gets: its parts joined with "-", so one branch is one folder. */
export function branchSlug(branch: string): string {
  assert(branchNameProblem(branch) === undefined, 'branchSlug: the branch name was checked');
  return branch.split('/').join('-');
}

/** The default target: `<main checkout>-worktrees/<branch slug>`, beside the main checkout. */
export function defaultTarget(mainRoot: string, branch: string): string {
  assert(path.isAbsolute(mainRoot), 'defaultTarget: the main checkout is an absolute path');
  const parent = path.dirname(mainRoot);
  assert(parent !== mainRoot, 'defaultTarget: the main checkout is not the file system root');
  return path.join(parent, `${path.basename(mainRoot)}-worktrees`, branchSlug(branch));
}

/** Whether `file` is `folder` or lies under it. Compared without case, as macOS and Windows file names are. */
export function isWithin(folder: string, file: string): boolean {
  assert(path.isAbsolute(folder), 'isWithin: the folder is absolute');
  assert(path.isAbsolute(file), 'isWithin: the file is absolute');
  const relative = path.relative(folder.toLowerCase(), file.toLowerCase());
  if (path.isAbsolute(relative)) {
    return false; // Another drive on Windows.
  }
  return relative !== '..' && !relative.startsWith(`..${path.sep}`);
}

export type WorktreeEntry = {
  readonly path: string;
  /** The full ref (`refs/heads/x`); absent for a detached or bare entry. */
  readonly branch: string | undefined;
};

/** Reads `git worktree list --porcelain -z`: records of NUL-ended lines, each record ended by an empty line. */
export function parseWorktreeList(porcelain: string): readonly WorktreeEntry[] {
  const entries: WorktreeEntry[] = [];
  let current: { path: string; branch: string | undefined } | undefined;
  // Bounded by the input: one pass over its lines.
  for (const line of porcelain.split('\0')) {
    if (line.length === 0) {
      if (current !== undefined) {
        entries.push(current);
      }
      current = undefined;
    } else if (line.startsWith('worktree ')) {
      assert(current === undefined, 'parseWorktreeList: a record starts after the previous one ended');
      current = { path: line.slice('worktree '.length), branch: undefined };
    } else if (line.startsWith('branch ')) {
      assert(current !== undefined, 'parseWorktreeList: a branch line belongs to a record');
      current.branch = line.slice('branch '.length);
    }
  }
  if (current !== undefined) {
    entries.push(current);
  }
  return entries;
}

/** Why the target is refused given every worktree of the repository, or undefined when it is fine. */
export function targetProblem(target: string, mainRoot: string, worktrees: readonly string[]): string | undefined {
  if (isWithin(mainRoot, target)) {
    const inside = path.relative(mainRoot, target).split(path.sep)[0] === '.claude';
    const where = inside ? "under the repository's .claude folder (never put worktrees in .claude/worktrees)" : 'inside the repository';
    return `${target} is ${where}. A worktree goes outside the repository's folder; leave --target out for the default.`;
  }
  if (isWithin(target, mainRoot)) {
    return `${target} contains the repository. Pick a new folder outside it.`;
  }
  for (const worktree of worktrees) {
    if (isWithin(worktree, target)) {
      return `${target} is inside the existing worktree ${worktree}. Pick a folder outside every worktree.`;
    }
    if (isWithin(target, worktree)) {
      return `${target} contains the existing worktree ${worktree}. Pick a new folder.`;
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Errors: the expected failures, as values in the error channel (AGENTS.md §3, §18).
// ---------------------------------------------------------------------------

/** A check before anything was written refused the request; nothing was created. */
export class WorktreeRefusedError extends Data.TaggedError('WorktreeRefusedError')<{
  readonly message: string;
}> {}

/** A program could not start, ran past its time limit, or printed more than is kept. */
export class ChildProcessError extends Data.TaggedError('ChildProcessError')<{
  readonly command: string;
  readonly reason: 'start' | 'timeout' | 'output';
  readonly detail: string;
}> {}

/** A step after `git worktree add` failed; the worktree and branch exist and are left for a person. */
export class WorktreeStepError extends Data.TaggedError('WorktreeStepError')<{
  readonly step: string;
  readonly detail: string;
  readonly target: string;
  readonly branch: string;
}> {}

// ---------------------------------------------------------------------------
// Effects: git, the file system and the installs.
// ---------------------------------------------------------------------------

type ChildSpec = {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  /** `capture`: stdout and stderr are kept for the caller. `show`: they go to this terminal as they come. */
  readonly output: 'capture' | 'show';
  readonly timeoutMs: number;
};

type ChildOutcome = {
  /** Undefined when a signal ended the program. */
  readonly exitCode: number | undefined;
  readonly stdout: string;
  readonly stderr: string;
};

function commandLine(spec: Pick<ChildSpec, 'command' | 'args'>): string {
  return [spec.command, ...spec.args].join(' ');
}

// One program run. Interrupting the effect (its time limit included) stops the program.
function runChild(spec: ChildSpec): Effect.Effect<ChildOutcome, ChildProcessError> {
  assert(spec.timeoutMs > 0, 'runChild: every run has a time limit');
  assert(path.isAbsolute(spec.cwd), 'runChild: the working directory is absolute');
  const command = commandLine(spec);
  const run = Effect.callback<ChildOutcome, ChildProcessError>((resume) => {
    // Windows starts `npm` and `bun` through their `.cmd` shims, which need a shell. The shell sees only
    // this script's fixed install arguments: a branch name and a ref go to git, which runs without one.
    const shell = process.platform === 'win32' && spec.command !== 'git';
    const child = spawn(spec.command, [...spec.args], {
      cwd: spec.cwd,
      env: process.env,
      shell,
      stdio: spec.output === 'capture' ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'inherit', 'inherit'],
      windowsHide: true,
    });
    const kept: { readonly stdout: Buffer[]; readonly stderr: Buffer[]; bytes: number } = { stdout: [], stderr: [], bytes: 0 };
    let settled = false;
    const settle = (effect: Effect.Effect<ChildOutcome, ChildProcessError>): void => {
      if (!settled) {
        settled = true;
        resume(effect);
      }
    };
    const keep = (stream: 'stdout' | 'stderr', chunk: Buffer): void => {
      kept.bytes += chunk.length;
      if (kept.bytes > WORKTREE_LIMITS.capturedBytesMax) {
        child.kill('SIGTERM');
        settle(Effect.fail(new ChildProcessError({ command, reason: 'output', detail: `printed more than ${WORKTREE_LIMITS.capturedBytesMax} bytes` })));
      } else {
        kept[stream].push(chunk);
      }
    };
    child.stdout?.on('data', (chunk: Buffer) => keep('stdout', chunk));
    child.stderr?.on('data', (chunk: Buffer) => keep('stderr', chunk));
    child.on('error', (error) => settle(Effect.fail(new ChildProcessError({ command, reason: 'start', detail: error.message }))));
    child.on('close', (code) => {
      settle(
        Effect.succeed({
          exitCode: code ?? undefined,
          stdout: Buffer.concat(kept.stdout).toString('utf8'),
          stderr: Buffer.concat(kept.stderr).toString('utf8'),
        }),
      );
    });
    // Runs when the effect is interrupted: the time limit below, or Ctrl-C at the edge.
    return Effect.sync(() => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
      }
    });
  });
  return run.pipe(
    Effect.timeoutOrElse({
      duration: spec.timeoutMs,
      orElse: () => Effect.fail(new ChildProcessError({ command, reason: 'timeout', detail: `ran past its limit of ${spec.timeoutMs} ms` })),
    }),
  );
}

// A git query whose answer is its exit code and output.
function git(cwd: string, args: readonly string[]): Effect.Effect<ChildOutcome, ChildProcessError> {
  return runChild({ command: 'git', args, cwd, output: 'capture', timeoutMs: WORKTREE_LIMITS.gitTimeoutMs });
}

// A git query that must succeed; a failure is a refusal that quotes git.
const gitOrRefuse = Effect.fnUntraced(function* (cwd: string, args: readonly string[], what: string) {
  const outcome = yield* git(cwd, args);
  if (outcome.exitCode === 0) {
    return outcome.stdout;
  }
  return yield* new WorktreeRefusedError({ message: `${what}: git ${args.join(' ')} failed: ${outcome.stderr.trim()}` });
});

// The path with symlinks resolved, for a path that need not exist yet: `/tmp/x` and
// `/private/tmp/x` are one folder, and a link into the repository must read as inside it.
function realPath(file: string): string {
  let existing = path.resolve(file);
  const missing: string[] = [];
  // Bounded by the path's own depth: each turn moves one folder up until the root.
  while (!fs.existsSync(existing) && path.dirname(existing) !== existing) {
    missing.unshift(path.basename(existing));
    existing = path.dirname(existing);
  }
  return path.join(fs.realpathSync.native(existing), ...missing);
}

type Plan = {
  readonly branch: string;
  readonly base: string;
  readonly baseCommit: string;
  readonly target: string;
  readonly build: Build;
};

// Every check runs before anything is written; a refusal leaves nothing behind.
const planWorktree = Effect.fnUntraced(function* (request: WorktreeRequest, scriptRoot: string, workingDirectory: string) {
  const formatted = yield* git(scriptRoot, ['check-ref-format', '--branch', request.branch]);
  if (formatted.exitCode !== 0) {
    return yield* new WorktreeRefusedError({ message: `--branch ${request.branch}: git does not take it as a branch name.` });
  }
  const commonDirectory = (yield* gitOrRefuse(scriptRoot, ['rev-parse', '--path-format=absolute', '--git-common-dir'], 'Finding the repository')).trim();
  if (path.basename(commonDirectory) !== '.git') {
    return yield* new WorktreeRefusedError({
      message: `The repository's git folder is ${commonDirectory}, not a main checkout's .git; this script needs one.`,
    });
  }
  const mainRoot = realPath(path.dirname(commonDirectory));
  const baseCommit = (yield* git(scriptRoot, ['rev-parse', '--verify', '--quiet', `${request.base}^{commit}`])).stdout.trim();
  if (baseCommit.length === 0) {
    return yield* new WorktreeRefusedError({ message: `--base ${request.base}: no such commit or branch here. Fetch it, or name another base.` });
  }
  const existing = yield* git(scriptRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${request.branch}`]);
  if (existing.exitCode === 0) {
    return yield* new WorktreeRefusedError({
      message: `The branch ${request.branch} exists already. Pick a new name, or work in the worktree that has it (git worktree list).`,
    });
  }
  const listed = parseWorktreeList(yield* gitOrRefuse(scriptRoot, ['worktree', 'list', '--porcelain', '-z'], 'Listing worktrees'));
  const holder = listed.find((entry) => entry.branch === `refs/heads/${request.branch}`);
  if (holder !== undefined) {
    return yield* new WorktreeRefusedError({ message: `The branch ${request.branch} is checked out in ${holder.path}. Pick a new name, or work there.` });
  }
  const target = realPath(request.target === undefined ? defaultTarget(mainRoot, request.branch) : path.resolve(workingDirectory, request.target));
  const problem = targetProblem(
    target,
    mainRoot,
    listed.map((entry) => realPath(entry.path)),
  );
  if (problem !== undefined) {
    return yield* new WorktreeRefusedError({ message: problem });
  }
  if (fs.lstatSync(target, { throwIfNoEntry: false }) !== undefined) {
    return yield* new WorktreeRefusedError({ message: `${target} exists already. Pick a new folder with --target, or remove it if it is yours.` });
  }
  const plan: Plan = { branch: request.branch, base: request.base, baseCommit, target, build: request.build };
  return plan;
});

// One install or build step in the new worktree, its output shown as it comes.
const runStep = Effect.fnUntraced(function* (plan: Plan, step: string, spec: Pick<ChildSpec, 'command' | 'args' | 'cwd'>) {
  console.log(`\ncreateWorktree: ${step}: ${commandLine(spec)} (in ${spec.cwd})`);
  const outcome = yield* runChild({ ...spec, output: 'show', timeoutMs: WORKTREE_LIMITS.stepTimeoutMs }).pipe(
    Effect.mapError((error) => new WorktreeStepError({ step, detail: `${error.command}: ${error.detail}`, target: plan.target, branch: plan.branch })),
  );
  if (outcome.exitCode !== 0) {
    const ending = outcome.exitCode === undefined ? 'was ended by a signal' : `exited with ${outcome.exitCode}`;
    return yield* new WorktreeStepError({ step, detail: `${commandLine(spec)} ${ending}`, target: plan.target, branch: plan.branch });
  }
});

/** Makes the worktree, installs it and builds it. Fails with a refusal (nothing made) or a step error (worktree left). */
export const createWorktree = Effect.fnUntraced(function* (request: WorktreeRequest, scriptRoot: string, workingDirectory: string) {
  const plan = yield* planWorktree(request, scriptRoot, workingDirectory);
  console.log(`createWorktree: branch ${plan.branch} from ${plan.base} (${plan.baseCommit.slice(0, 12)}) at ${plan.target}`);
  // `git worktree add` refuses on its own if anything changed since the checks; it undoes its own half-made folder.
  const added = yield* git(scriptRoot, ['worktree', 'add', '-b', plan.branch, plan.target, plan.baseCommit]);
  if (added.exitCode !== 0) {
    return yield* new WorktreeRefusedError({ message: `git worktree add failed: ${added.stderr.trim()}` });
  }
  assert(fs.existsSync(path.join(plan.target, '.git')), 'createWorktree: git worktree add made the folder with its .git file');
  yield* runStep(plan, 'Desktop install (its postinstall builds the runtime)', { command: 'bun', args: ['install', '--frozen-lockfile'], cwd: plan.target });
  const studio = path.join(plan.target, 'studio');
  yield* runStep(plan, 'Studio install', { command: 'npm', args: ['ci'], cwd: studio });
  switch (plan.build) {
    case 'studio':
      yield* runStep(plan, 'Studio build', { command: 'npm', args: ['run', 'build'], cwd: studio });
      break;
    case 'none':
      console.log('\ncreateWorktree: --install-only: Studio was not built (npm --prefix studio run build builds it).');
      break;
    default: {
      const exhaustive: never = plan.build;
      return exhaustive;
    }
  }
  return plan;
});

// ---------------------------------------------------------------------------
// The edge: arguments in, the effect run once, an exit code out.
// ---------------------------------------------------------------------------

function report(error: WorktreeRefusedError | WorktreeStepError | ChildProcessError): void {
  switch (error._tag) {
    case 'WorktreeRefusedError':
      console.error(`createWorktree: refused, nothing was created. ${error.message}`);
      break;
    case 'ChildProcessError':
      console.error(`createWorktree: refused, nothing was created. ${error.command}: ${error.detail}`);
      break;
    case 'WorktreeStepError':
      console.error(
        [
          `createWorktree: ${error.step} failed: ${error.detail}`,
          `The worktree ${error.target} and the branch ${error.branch} were created and are left as they are.`,
          `To finish by hand, fix the cause and run the remaining steps there (see the top of scripts/worktree/createWorktree.mts).`,
          `To remove them by hand: git worktree remove --force ${error.target} && git branch -D ${error.branch}`,
        ].join('\n'),
      );
      break;
    default: {
      const exhaustive: never = error;
      console.error(String(exhaustive));
    }
  }
}

async function main(): Promise<number> {
  const parsed = parseArguments(process.argv.slice(2));
  switch (parsed.kind) {
    case 'help':
      console.log(USAGE);
      return 0;
    case 'invalid':
      console.error(`createWorktree: ${parsed.message}\n\n${USAGE}`);
      return 2;
    case 'create':
      break;
    default: {
      const exhaustive: never = parsed;
      return exhaustive;
    }
  }
  const scriptRoot = path.resolve(import.meta.dirname, '..', '..');
  const exit = await Effect.runPromiseExit(createWorktree(parsed.request, scriptRoot, process.cwd()));
  if (Exit.isSuccess(exit)) {
    const plan = exit.value;
    console.log(`\ncreateWorktree: ready. cd ${plan.target}  (branch ${plan.branch}; hand the branch over when done, do not merge or push main)`);
    return 0;
  }
  const failure = Cause.findErrorOption(exit.cause);
  if (failure._tag === 'Some') {
    report(failure.value);
    return 1;
  }
  // A defect (a failed assertion) is a programmer error and crashes loudly (AGENTS.md §9).
  throw Cause.squash(exit.cause);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = await main();
}
