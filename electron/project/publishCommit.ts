import path from 'node:path';
import { writeFile } from 'node:fs/promises';
import * as Effect from 'effect/Effect';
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
import type { PublishRun } from './publishRun';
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
  run?: PublishRun,
): Effect.fn.Return<string, PublishCommitFailure> {
  assert(parsePublishObject(source.tree).ok, 'Publish source carries a valid tree');
  assert(branch.length > 0, 'Publish commits belong to a named branch');
  yield* checkIdentity(root, source, branch);
  const current = yield* publishTreeOf(root, source.index);
  if (current !== source.tree) {
    return yield* changedProject();
  }
  // The real index is written here. Git killed in the middle can leave its lock behind, so a stop waits for these two.
  const stagedTree = yield* Effect.uninterruptible(
    publishGit(root, ['add', '--all', '--', '.'], { timeout: 600_000 }).pipe(
      Effect.andThen(publishGit(root, ['write-tree'])),
      // A stop waiting behind these would replace their failure.
      Effect.tapError((failure) => Effect.sync(() => run?.fail(failure.problem))),
    ),
  );
  if (stagedTree.trim() !== source.tree) {
    return yield* changedProject();
  }
  yield* checkIdentity(root, source, branch);
  yield* commitChanges(root, source, message, run);
  return yield* verifyCommit(root, source.tree, branch);
});

const commitChanges = Effect.fnUntraced(function* (
  root: string,
  source: PublishSource,
  message: string | undefined,
  run: PublishRun | undefined,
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
  const commit = publishGit(root, ['commit', '--quiet', '--file', file], {
    // Commit hooks run here as they do from the Git panel, so publishing allows them the same time.
    timeout: MAIN_LIMITS.commitTimeoutMs,
  });
  if (run === undefined) {
    yield* commit;
    return;
  }
  run.runningOwnCode();
  // A hook may still be running after the commit is made, so a stop asks HEAD whether it was.
  yield* run.attempt(commit, {
    landed: publishHead(root).pipe(
      Effect.map((head) => head !== source.head),
      Effect.orElseSucceed(() => false),
    ),
    confirmed: () => Effect.sync(() => run.madeCommit()),
  });
});

/** Time for one question to GitHub after a stopped push; the run stays running meanwhile. */
const PUSH_CHECK_TIMEOUT_MS = 20_000;

/** Whether the branch on GitHub is at this commit: asked after a stopped push. Not knowing is `false`. */
export function remoteHolds(root: string, repository: PublishRepository, branch: string, commit: string): Effect.Effect<boolean> {
  const reference = `refs/heads/${branch}`;
  const options = { env: repository.environment, timeout: PUSH_CHECK_TIMEOUT_MS };
  return publishGit(root, ['ls-remote', '--refs', repository.remote, reference], options).pipe(
    Effect.map((advertised) => advertised.trim() === `${commit}\t${reference}`),
    Effect.orElseSucceed(() => false),
  );
}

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
