import path from 'node:path';
import { writeFile } from 'node:fs/promises';
import { Effect } from 'effect';
import { assert } from '../../shared/core/assert';
import { err, type AppError, type Result } from '../../shared/core/result';
import { runToResult } from '../lib/processRunner';
import { publishTreeOf, type PublishSource } from './publishSnapshot';
import {
  parsePublishObject,
  publishFilesystemFailure,
  publishGit,
  publishHead,
  stepFailure,
  stepResult,
  type PublishGitFailure,
  type PublishGitOutputFailure,
  type PublishStepFailure,
} from './publishGitCommand';
import { described } from '../../shared/properties/i18n/messageRef';
import { MAIN_LIMITS } from '../lib/mainLimits';

export interface PublishRepository {
  readonly branch: string;
  readonly remote: string;
  readonly environment: NodeJS.ProcessEnv;
}

/** What saving the captured files to the branch can fail with. Each carries the value a `Result` caller answers with. */
export type PublishCommitFailure = PublishStepFailure | PublishGitFailure | PublishGitOutputFailure;

export const requireMessage = Effect.fnUntraced(function* (
  root: string,
  source: PublishSource,
  message: string | undefined,
): Effect.fn.Return<void, PublishCommitFailure> {
  if (source.head !== undefined) {
    const headTree = yield* publishGit(root, ['rev-parse', `${source.head}^{tree}`]);
    if (headTree.trim() === source.tree) {
      return;
    }
  }
  if (message === undefined) {
    return yield* stepFailure({ code: 'message-required', ...described('error.publish.commitMessageMissing') });
  }
});

/** Fetch objects without moving refs or working files; the existing Pull flow owns merges. */
export const checkIncoming = Effect.fnUntraced(function* (
  root: string,
  repository: PublishRepository,
  head: string | undefined,
): Effect.fn.Return<void, PublishCommitFailure> {
  const reference = `refs/heads/${repository.branch}`;
  const options = { env: repository.environment, timeout: 120_000 };
  const advertised = yield* publishGit(root, ['ls-remote', '--refs', repository.remote, reference], options);
  if (advertised === '') {
    return;
  }
  const [commit, remoteReference] = advertised.trim().split('\t');
  if (remoteReference !== reference || commit === undefined) {
    return yield* stepFailure({ code: 'git-output', ...described('publish.git.error.differentRemote') });
  }
  yield* stepResult(parsePublishObject(commit));
  if (head === undefined) {
    return yield* incomingChanges();
  }
  yield* publishGit(root, ['fetch', '--no-tags', '--no-write-fetch-head', repository.remote, commit], options);
  yield* publishGit(root, ['merge-base', '--is-ancestor', commit, head]).pipe(
    Effect.catchIf(
      (failure) => failure.problem.exitCode === 1,
      () => incomingChanges(),
    ),
  );
});

export const commitSource = Effect.fnUntraced(function* (
  root: string,
  source: PublishSource,
  branch: string,
  message: string | undefined,
): Effect.fn.Return<string, PublishCommitFailure> {
  assert(parsePublishObject(source.tree).ok, 'Publish source carries a valid tree');
  assert(branch.length > 0, 'Publish commits belong to a named branch');
  yield* checkIdentity(root, source, branch);
  const current = yield* publishTreeOf(root, source.index);
  if (current !== source.tree) {
    return yield* changedProject();
  }
  yield* publishGit(root, ['add', '--all', '--', '.'], { timeout: 600_000 });
  const stagedTree = yield* publishGit(root, ['write-tree']);
  if (stagedTree.trim() !== source.tree) {
    return yield* changedProject();
  }
  yield* checkIdentity(root, source, branch);
  yield* commitChanges(root, source, message);
  return yield* verifyCommit(root, source.tree, branch);
});

const commitChanges = Effect.fnUntraced(function* (
  root: string,
  source: PublishSource,
  message: string | undefined,
): Effect.fn.Return<void, PublishCommitFailure> {
  if (source.head !== undefined) {
    const headTree = yield* publishGit(root, ['rev-parse', `${source.head}^{tree}`]);
    if (headTree.trim() === source.tree) {
      return;
    }
  }
  // The message is required before staging; reaching this branch without it is a caller defect.
  assert(message !== undefined, 'Changed publish source has a commit message');
  assert(message.length > 0, 'Publish commit message is nonempty');
  // A message of any length reaches Git as a file: a process argument list has a hard size limit.
  const file = path.join(source.temporary, 'message');
  yield* Effect.tryPromise({ try: () => writeFile(file, message, 'utf8'), catch: (error: unknown) => error }).pipe(
    Effect.catch((error) => stepResult<void>(publishFilesystemFailure(error))),
  );
  yield* publishGit(root, ['commit', '--quiet', '--file', file], {
    // Commit hooks run here as they do from the Git panel, so publishing allows them the same time.
    timeout: MAIN_LIMITS.commitTimeoutMs,
  });
});

const checkIdentity = Effect.fnUntraced(function* (root: string, source: PublishSource, branch: string): Effect.fn.Return<void, PublishCommitFailure> {
  const currentBranch = yield* publishGit(root, ['symbolic-ref', '--short', 'HEAD']);
  if (currentBranch.trim() !== branch) {
    return yield* changedProject();
  }
  const head = yield* publishHead(root);
  if (head !== source.head) {
    return yield* changedProject();
  }
});

const verifyCommit = Effect.fnUntraced(function* (root: string, tree: string, branch: string): Effect.fn.Return<string, PublishCommitFailure> {
  const head = yield* publishHead(root);
  if (head === undefined) {
    return yield* changedProject();
  }
  const identity = yield* publishGit(root, ['symbolic-ref', '--short', 'HEAD']);
  if (identity.trim() !== branch) {
    return yield* changedProject();
  }
  const committedTree = yield* publishGit(root, ['rev-parse', `${head}^{tree}`]);
  if (committedTree.trim() !== tree) {
    return yield* stepFailure({ code: 'commit-changed', ...described('error.publish.hooksChangedSource') });
  }
  return head;
});

function changedProject(): Effect.Effect<never, PublishStepFailure> {
  return Effect.fail(stepFailure({ code: 'source-changed', ...described('error.publish.projectChanged') }));
}

function incomingChanges(): Effect.Effect<never, PublishStepFailure> {
  return Effect.fail(stepFailure({ code: 'incoming', ...described('error.publish.incomingChanges') }));
}

// The Promise edges, for callers not yet converted.

async function commitResult<Value>(effect: Effect.Effect<Value, PublishCommitFailure>): Promise<Result<Value, AppError>> {
  const result = await runToResult(effect);
  return result.ok ? result : err(result.error.problem);
}

export function commitPublishSource(root: string, source: PublishSource, branch: string, message: string | undefined): Promise<Result<string>> {
  return commitResult(commitSource(root, source, branch, message));
}
