// Capture a review commit without staging, committing, or switching the user's branch.
// The branch name identifies its exact parent and tree, making retries idempotent.
import * as Effect from 'effect/Effect';
import { run } from '../lib/nodeTools';
import { runToResult } from '../lib/processRunner';
import { err, type AppError, type Result } from '../../shared/core/result';
import { reviewBranch, type ReviewReceipt } from '../../shared/properties/publishReview';
import {
  publishGit,
  parsePublishObject,
  publishFilesystemFailure,
  stepFailure,
  stepResult,
  type PublishGitFailure,
  type PublishStepFailure,
} from './publishGitCommand';
import type { PublishSource } from './publishSnapshot';
import { remoteHolds, type PublishRepository } from './publishCommit';
import type { PublishRun } from './publishRun';
import { openReview, type ReviewRequestFailure } from './publishReviewRequest';
import { described } from '../../shared/properties/i18n/messageRef';

/** What sending a review can fail with. Each carries the value a `Result` caller answers with. */
export type PublishReviewFailure = PublishStepFailure | PublishGitFailure | ReviewRequestFailure;

export const submitReview = Effect.fnUntraced(function* (
  root: string,
  source: PublishSource,
  repository: PublishRepository,
  transport: typeof fetch = fetch,
  run?: PublishRun,
): Effect.fn.Return<ReviewReceipt, PublishReviewFailure> {
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(repository.remote);
  const name = match?.[1];
  if (!name) {
    return yield* stepFailure({ code: 'review', ...described('error.publish.reviewNeedsRepository') });
  }
  const parent = yield* reviewBase(root, source, repository);
  const branch = reviewBranch(parent, source.tree);
  const sha = yield* reviewCommit(root, source.tree, parent, branch, repository, run);
  const token = yield* reviewCredential(root, repository.environment);
  const open = openReview({ repository: name, token, base: repository.branch, branch, sha }, transport);
  if (run === undefined) {
    return yield* open;
  }
  run.sending('review');
  return yield* run.attempt(open, {
    confirmed: (receipt) => Effect.sync(() => (receipt === undefined ? undefined : run.decide({ kind: 'review-open', ...receipt }))),
  });
});

const reviewBase = Effect.fnUntraced(function* (
  root: string,
  source: PublishSource,
  repository: PublishRepository,
): Effect.fn.Return<string, PublishReviewFailure> {
  const options = { env: repository.environment, timeout: 120000 };
  const advertised = yield* publishGit(root, ['ls-remote', '--refs', repository.remote, 'refs/heads/' + repository.branch], options);
  const parent = parsePublishObject(advertised.split('\t')[0] ?? '');
  if (!parent.ok) {
    return yield* stepFailure({ code: 'review-base', ...described('error.publish.reviewNeedsPush') });
  }
  yield* publishGit(root, ['fetch', '--no-tags', '--no-write-fetch-head', repository.remote, parent.value], options);
  if (source.head === undefined) {
    return yield* stepFailure({ code: 'review-base', ...described('error.publish.reviewNeedsBase') });
  }
  yield* publishGit(root, ['merge-base', '--is-ancestor', parent.value, source.head]).pipe(
    Effect.mapError(() => stepFailure({ code: 'review-base', ...described('error.publish.reviewNeedsPull') })),
  );
  const original = yield* publishGit(root, ['rev-parse', parent.value + '^{tree}']);
  if (original.trim() === source.tree) {
    return yield* stepFailure({ code: 'review-empty', ...described('error.publish.reviewNoChanges') });
  }
  return parent.value;
});

const reviewCommit = Effect.fnUntraced(function* (
  root: string,
  tree: string,
  parent: string,
  branch: string,
  repository: PublishRepository,
  run: PublishRun | undefined,
): Effect.fn.Return<string, PublishReviewFailure> {
  const options = { env: repository.environment, timeout: 120000 };
  const existing = yield* publishGit(root, ['ls-remote', '--refs', repository.remote, 'refs/heads/' + branch], options);
  if (existing.trim() !== '') {
    const commit = yield* stepResult(parsePublishObject(existing.split('\t')[0] ?? ''));
    yield* publishGit(root, ['fetch', '--no-tags', '--no-write-fetch-head', repository.remote, commit], options);
    const identity = yield* publishGit(root, ['show', '--no-patch', '--format=%T %P', commit]);
    if (identity.trim() !== `${tree} ${parent}`) {
      return yield* stepFailure({ code: 'review-changed', ...described('error.publish.reviewBranchChanged') });
    }
    return commit;
  }
  // i18n-ignore: the commit message is written to the repository history, not shown in Webstudio.
  const created = yield* publishGit(root, ['commit-tree', tree, '-p', parent, '-m', 'Submit website changes for review']);
  const commit = yield* stepResult(parsePublishObject(created.trim()));
  const push = publishGit(root, ['push', repository.remote, `${commit}:refs/heads/${branch}`], options);
  if (run === undefined) {
    yield* push;
    return commit;
  }
  run.runningOwnCode();
  run.sending('github');
  yield* run.attempt(push, {
    landed: remoteHolds(root, repository, branch, commit),
    confirmed: () => Effect.sync(() => run.parts.add('github')),
  });
  return commit;
});

const reviewCredential = Effect.fnUntraced(function* (root: string, environment: NodeJS.ProcessEnv): Effect.fn.Return<string, PublishStepFailure> {
  const configured = environment['GH_TOKEN'];
  if (configured !== undefined) {
    if (!/^[\w-]{10,512}$/.test(configured)) {
      return yield* stepFailure({ code: 'review-auth', ...described('error.publish.reviewInvalidCredential') });
    }
    return configured;
  }
  const response = yield* Effect.tryPromise({
    try: (signal) => run('gh', ['auth', 'token', '--hostname', 'github.com'], root, { env: environment, timeout: 30000, signal }),
    catch: (error: unknown) => error,
  }).pipe(Effect.catch((error) => stepResult<{ readonly stdout: string }>(publishFilesystemFailure(error))));
  const token = environment['GH_TOKEN'] ?? response.stdout.trim();
  if (!/^[\w-]{10,512}$/.test(token)) {
    return yield* stepFailure({ code: 'review-auth', ...described('error.publish.reviewNeedsSignIn') });
  }
  return token;
});

/** The Promise edge of `submitReview`, for callers not yet converted. */
export async function submitPublishReview(
  root: string,
  source: PublishSource,
  repository: PublishRepository,
  transport: typeof fetch = fetch,
): Promise<Result<ReviewReceipt, AppError>> {
  const result = await runToResult(submitReview(root, source, repository, transport));
  return result.ok ? result : err(result.error.problem);
}
