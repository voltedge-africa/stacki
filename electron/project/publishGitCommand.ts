import type { ExecFileOptions } from 'node:child_process';
import type { MessageRef } from '../../shared/core/i18n/messageReference';
import { err, ok, type Result } from '../../shared/core/result';
import { ensureToolPath, git } from '../lib/nodeTools';
import { problemOf } from '../../shared/properties/describedError';
import { described } from '../../shared/properties/i18n/messageRef';
import { referenceOfError } from '../../shared/core/i18n/referencedMessage';
import { explainGitFailure } from '../lib/gitFailure';

export interface PublishGitError {
  readonly code: 'git';
  readonly message: string;
  readonly messageRef?: MessageRef | undefined;
  readonly exitCode: number | undefined;
}

/** Convert only child-process failures; invariant checks execute outside this boundary. */
export async function runPublishGit(root: string, argumentsList: readonly string[], options: ExecFileOptions = {}): Promise<Result<string, PublishGitError>> {
  ensureToolPath();
  return git(root, argumentsList, options).then(
    (output) => ok(output.stdout),
    (error: unknown) => {
      const exitCode = error instanceof Error && 'code' in error && typeof error.code === 'number' ? error.code : undefined;
      // Git's own words may embed credential-helper output, so they never reach the interface: a failure the Git panel knows how to
      // explain (sign-in, offline, a rejected push) is said with its sentence, and anything else by the operation's name alone.
      return err({ code: 'git', ...publishFailureWords(error, argumentsList[0] ?? 'command'), exitCode });
    },
  );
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

export async function readPublishHead(root: string): Promise<Result<string | undefined>> {
  const result = await runPublishGit(root, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  if (!result.ok) {
    return result.error.exitCode === 1 ? ok(undefined) : result;
  }
  return parsePublishObject(result.value.trim());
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
