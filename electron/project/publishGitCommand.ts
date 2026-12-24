// Publishing's git commands, as effects (AGENTS.md §18). Each runs through the process runner with a lifetime of its
// own, so closing the project never ends one, and keeps the helpers git may start (a credential daemon, a background gc).
// Callers that still speak Promise use `runPublishGit` and `readPublishHead`, the thin edges at the end.
import { Data, Effect } from 'effect';
import type { MessageRef } from '../../shared/core/i18n/messageReference';
import { err, ok, type AppError, type Result } from '../../shared/core/result';
import { ensureToolPath, gitEnvironment, gitFailureMessage } from '../lib/nodeTools';
import { MAIN_LIMITS } from '../lib/mainLimits';
import { runProcess, runToResult, type ProcessError } from '../lib/processRunner';
import { problemOf } from '../../shared/properties/describedError';
import { described } from '../../shared/properties/i18n/messageRef';
import { referenceOfError } from '../../shared/core/i18n/referencedMessage';
import { explainGitFailure } from '../lib/gitFailure';

const GIT_TIMEOUT_MS = 60_000;

export interface PublishGitOptions {
  /** The environment the command starts from; git's own switches go over it. */
  readonly env?: NodeJS.ProcessEnv;
  readonly timeout?: number;
}

export interface PublishGitError {
  readonly code: 'git';
  readonly message: string;
  readonly messageRef?: MessageRef | undefined;
  readonly exitCode: number | undefined;
}

/** A git command that failed. `problem` is exactly what a `Result` caller answers with. */
export class PublishGitFailure extends Data.TaggedError('PublishGitFailure')<{ readonly problem: PublishGitError }> {}

/** Git answered, with something that is not what was asked for. */
export class PublishGitOutputFailure extends Data.TaggedError('PublishGitOutputFailure')<{ readonly problem: AppError }> {}

/** What a command that did not succeed left behind, in the shape `explainGitFailure` reads. */
interface Failed {
  readonly code: number | string | undefined;
  readonly killed: boolean;
  /** Node's own words when the program could not be started. */
  readonly message?: string;
}

/** Runs git and answers its standard output. */
export const publishGit = Effect.fnUntraced(function* (
  root: string,
  argumentsList: readonly string[],
  options: PublishGitOptions = {},
): Effect.fn.Return<string, PublishGitFailure> {
  ensureToolPath();
  // Each stream is kept whole, up to what one string can hold; past that the command is stopped and says so.
  const printed: Readonly<Record<'stdout' | 'stderr', { readonly chunks: string[]; bytes: number }>> = {
    stdout: { chunks: [], bytes: 0 },
    stderr: { chunks: [], bytes: 0 },
  };
  const overflow = new AbortController();
  const keep = (text: string, stream: 'stdout' | 'stderr'): void => {
    const kept = printed[stream];
    kept.bytes += Buffer.byteLength(text, 'utf8');
    if (kept.bytes > MAIN_LIMITS.gitOutputBytesMax) {
      overflow.abort();
    } else {
      kept.chunks.push(text);
    }
  };
  const run = runProcess(
    {
      command: 'git',
      args: argumentsList,
      cwd: root,
      env: gitEnvironment(options.env),
      shell: false,
      // A pipe nobody writes to or closes, as git has always had here: a hook that reads it waits for the time limit.
      input: 'open',
      timeoutMs: options.timeout ?? GIT_TIMEOUT_MS,
      outputCharsMax: MAIN_LIMITS.gitMessageCharsMax,
      onOutput: keep,
      lifetime: 'run',
      leftovers: 'keep',
    },
    { signal: overflow.signal },
  );
  const failed = yield* run.pipe(Effect.match({ onSuccess: () => undefined, onFailure: (failure: ProcessError) => failedCommand(failure) }));
  const stdout = printed.stdout.chunks.join('');
  if (failed === undefined) {
    return stdout;
  }
  return yield* new PublishGitFailure({ problem: gitProblem(argumentsList, failed, { stdout, stderr: printed.stderr.chunks.join('') }) });
});

/** Absent when the command succeeded after all. */
function failedCommand(failure: ProcessError): Failed | undefined {
  switch (failure._tag) {
    case 'ProcessSpawnError':
      return { code: failure.code, killed: false, message: failure.message };
    case 'ProcessExitError':
      return { code: failure.exitCode, killed: false };
    case 'ProcessTimeoutError':
      // Git had finished and only a helper still held its output: a clean exit stands, as it does for the Git panel.
      if (failure.exited?.exitCode === 0) {
        return undefined;
      }
      return { code: failure.exited?.exitCode, killed: true };
    case 'ProcessCancelledError':
      // Nothing outside this module can cancel the run, so the cancel is its own: too much output.
      return { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', killed: false };
    default: {
      const exhaustive: never = failure;
      return exhaustive;
    }
  }
}

function gitProblem(argumentsList: readonly string[], failed: Failed, streams: { readonly stdout: string; readonly stderr: string }): PublishGitError {
  const message = failed.message ?? `Command failed: git ${argumentsList.join(' ')}\n${streams.stderr}`;
  const error = Object.assign(new Error(gitFailureMessage(message, streams)), { code: failed.code, killed: failed.killed, ...streams });
  const exitCode = typeof failed.code === 'number' ? failed.code : undefined;
  // Git's own words may embed credential-helper output, so they never reach the interface: a failure the Git panel knows how to
  // explain (sign-in, offline, a rejected push) is said with its sentence, and anything else by the operation's name alone.
  return { code: 'git', ...publishFailureWords(error, argumentsList[0] ?? 'command'), exitCode };
}

// A commit's output is mostly its hooks' (a linter, a test run), whose words can look like a network or branch verdict:
// for a commit only the explanations about committing itself apply.
const COMMIT_EXPLANATIONS: ReadonlySet<string> = new Set([
  'git.error.notInstalled',
  'git.error.outputTooLarge',
  'git.error.timedOut',
  'git.error.signingFailed',
  'git.error.operationInProgress',
]);

function publishFailureWords(error: unknown, command: string): { readonly message: string; readonly messageRef: MessageRef } {
  const explained = explainGitFailure(error);
  const messageRef = referenceOfError(explained);
  if (messageRef !== undefined && (command !== 'commit' || COMMIT_EXPLANATIONS.has(messageRef.key))) {
    if (explained instanceof Error) {
      return { message: explained.message, messageRef };
    }
  }
  return described('error.publish.commandFailed', { command });
}

/** The commit `HEAD` names, or undefined before the first one. */
export const publishHead = Effect.fnUntraced(function* (root: string): Effect.fn.Return<string | undefined, PublishGitFailure | PublishGitOutputFailure> {
  const output = yield* publishGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD']).pipe(
    Effect.catchIf(
      (failure) => failure.problem.exitCode === 1,
      () => Effect.succeed(undefined),
    ),
  );
  if (output === undefined) {
    return undefined;
  }
  const parsed = parsePublishObject(output.trim());
  if (!parsed.ok) {
    return yield* new PublishGitOutputFailure({ problem: parsed.error });
  }
  return parsed.value;
});

/** The Promise edge of `publishGit`, for callers not yet converted. */
export async function runPublishGit(root: string, argumentsList: readonly string[], options: PublishGitOptions = {}): Promise<Result<string, PublishGitError>> {
  const result = await runToResult(publishGit(root, argumentsList, options));
  return result.ok ? result : err(result.error.problem);
}

/** The Promise edge of `publishHead`. */
export async function readPublishHead(root: string): Promise<Result<string | undefined>> {
  const result = await runToResult(publishHead(root));
  return result.ok ? result : err(result.error.problem);
}

export function parsePublishObject(value: string): Result<string> {
  return /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value) ? ok(value) : err({ code: 'git-output', ...described('publish.git.error.invalidObject') });
}

export function publishFilesystemFailure(error: unknown): Result<never> {
  // Stacki's own described refusals keep their reference; operating-system text stays as received.
  return err({
    code: 'filesystem',
    ...(error instanceof Error ? problemOf(error) : described('publish.git.error.filesystem')),
  });
}
