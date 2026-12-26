// Publishing's git commands, as effects (AGENTS.md §18). Each runs through the process runner with a lifetime of its
// own, so closing the project never ends one, and keeps the helpers git may start (a credential daemon, a background gc).
// Callers that still speak Promise use `runPublishGit`, the thin edge at the end.
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import type { MessageRef } from '../../shared/core/i18n/messageReference';
import { err, ok, type AppError, type Result } from '../../shared/core/result';
import { ensureToolPath, gitEnvironment, gitFailureMessage } from '../lib/nodeTools';
import { MAIN_LIMITS } from '../lib/mainLimits';
import { captureProcess, PROCESS_LIMITS, runToResult, type ProcessCaptureFailure } from '../lib/processRunner';
import { problemOf } from '../../shared/properties/describedError';
import { described, type Described } from '../../shared/properties/i18n/messageRef';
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

/**
 * What a failed git command says, for a caller that throws it: the sentence alone. `code` and `exitCode` would travel
 * with the thrown error into whatever `Result` catches it, in place of that caller's own code.
 */
export function gitSentence(problem: PublishGitError): Described {
  return { message: problem.message, ...(problem.messageRef === undefined ? {} : { messageRef: problem.messageRef }) };
}

/** A git command that failed. `problem` is exactly what a `Result` caller answers with. */
export class PublishGitFailure extends Data.TaggedError('PublishGitFailure')<{ readonly problem: PublishGitError }> {}

/** Git answered, with something that is not what was asked for. */
export class PublishGitOutputFailure extends Data.TaggedError('PublishGitOutputFailure')<{ readonly problem: AppError }> {}

/** Runs git and answers its standard output. */
export const publishGit = Effect.fnUntraced(function* (
  root: string,
  argumentsList: readonly string[],
  options: PublishGitOptions = {},
): Effect.fn.Return<string, PublishGitFailure> {
  ensureToolPath();
  const output = yield* captureProcess(
    {
      command: 'git',
      args: argumentsList,
      cwd: root,
      env: gitEnvironment(options.env),
      shell: false,
      // Publishing writes nothing to git, so a hook that reads its input finds it at its end rather than waiting.
      input: 'none',
      timeoutMs: options.timeout ?? GIT_TIMEOUT_MS,
      lifetime: 'run',
      leftovers: 'keep',
      // Git has done its work when it exits: a daemon or a background gc may hold the output long after.
      heldOutputMs: PROCESS_LIMITS.heldMs,
    },
    // Past what one string can hold the command is stopped and says so.
    MAIN_LIMITS.gitOutputBytesMax,
  ).pipe(Effect.mapError((failure) => new PublishGitFailure({ problem: gitProblem(argumentsList, failure) })));
  return output.stdout;
});

function gitProblem(argumentsList: readonly string[], failed: ProcessCaptureFailure): PublishGitError {
  const streams = { stdout: failed.stdout, stderr: failed.stderr };
  const message = failed.reason ?? `Command failed: git ${argumentsList.join(' ')}\n${streams.stderr}`;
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
  'git.error.identityMissing',
  'git.error.locked',
  'git.error.unsafeDirectory',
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

export function parsePublishObject(value: string): Result<string> {
  return /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value) ? ok(value) : err({ code: 'git-output', ...described('publish.git.error.invalidObject') });
}

/** A step of a publish that did not succeed. `problem` is exactly what a `Result` caller answers with. */
export class PublishStepFailure extends Data.TaggedError('PublishStepFailure')<{ readonly problem: AppError }> {}

export function stepFailure(problem: AppError): PublishStepFailure {
  return new PublishStepFailure({ problem });
}

/** A step's `Result`, as the effect a converted caller yields. */
export function stepResult<Value>(result: Result<Value>): Effect.Effect<Value, PublishStepFailure> {
  return result.ok ? Effect.succeed(result.value) : Effect.fail(stepFailure(result.error));
}

export function publishFilesystemFailure(error: unknown): Result<never> {
  // Webstudio's own described refusals keep their reference; operating-system text stays as received.
  return err({
    code: 'filesystem',
    ...(error instanceof Error ? problemOf(error) : described('publish.git.error.filesystem')),
  });
}
