// Reviews push an immutable snapshot to a separate branch and leave the draft base alone.
import { Effect } from 'effect';
import { studioGit, publishObject, type PublishGit } from '../publishing/publishGit';
import { studioRefused, studioResult, toResult, StudioFailure } from '../publishing/publishFailure';
import type { PublishSource } from '../publishing/publishSource';
import type { PublishConnection } from '../../shared/publishConnection';
import type { Result } from '../../../vendor/webstudio/shared/core/result';
import { reviewBranch, type ReviewReceipt } from '../../../vendor/webstudio/shared/properties/publishReview';
import { openReview } from '../../../vendor/webstudio/electron/project/publishReviewRequest';
import { overlaySource } from './nativePublish';

interface ReviewOptions {
  readonly localParent?: string;
  readonly behind: 'allowed' | 'refused';
}

export const pushReview = Effect.fnUntraced(function* (
  source: PublishSource,
  parent: string,
  connection: PublishConnection,
  options: ReviewOptions,
): Effect.fn.Return<ReviewReceipt, StudioFailure> {
  const git = { ...source.git, authorization: connection.token };
  const remote = `https://github.com/${connection.repository}.git`;
  yield* studioGit(git, ['fetch', '--quiet', '--depth=1', '--filter=blob:none', '--no-tags', remote, 'refs/heads/' + connection.branch]);
  const head = yield* studioGit(git, ['rev-parse', 'FETCH_HEAD']);
  // Behind GitHub: refused unless the caller asked to open the review on the draft's own base anyway (publish.ts says
  // when). The review branch then starts from `parent`, and GitHub shows the reviewer what changed since.
  if (head !== parent && options.behind === 'refused') {
    return yield* studioRefused({
      code: 'github_changed',
      // i18n-ignore: Studio server reply with a stable code, relayed as received.
      message: 'Sync incoming changes before submitting a review.',
    });
  }
  const commitParent = options.localParent ?? parent;
  yield* studioGit(git, ['merge-base', '--is-ancestor', parent, commitParent]).pipe(
    // i18n-ignore: Studio server reply with a stable code, relayed as received.
    Effect.catch(() => studioRefused({ code: 'github_changed', message: 'Pull from GitHub before submitting a review.' })),
  );
  const original = yield* studioGit(git, ['rev-parse', commitParent + '^{tree}']);
  const tree = yield* overlaySource(git, source, commitParent);
  if (tree === original && commitParent === parent) {
    // i18n-ignore: Studio server reply with a stable code, relayed as received.
    return yield* studioRefused({ code: 'review-empty', message: 'There are no changes to submit for review.' });
  }
  const branch = reviewBranch(parent, tree);
  const commit = yield* reviewCommit(git, remote, branch, tree, commitParent);
  return yield* openReview({
    repository: connection.repository,
    token: connection.token,
    base: connection.branch,
    branch,
    sha: commit,
  }).pipe(Effect.mapError((failure) => new StudioFailure({ problem: failure.problem })));
});

/** The Promise edge of `pushReview`, for callers not yet converted. */
export function nativeReview(source: PublishSource, parent: string, connection: PublishConnection, options: ReviewOptions): Promise<Result<ReviewReceipt>> {
  return toResult(pushReview(source, parent, connection, options));
}

const reviewCommit = Effect.fnUntraced(function* (
  git: PublishGit,
  remote: string,
  branch: string,
  tree: string,
  parent: string,
): Effect.fn.Return<string, StudioFailure> {
  const existing = yield* studioGit(git, ['ls-remote', '--refs', remote, 'refs/heads/' + branch]);
  if (existing !== '') {
    const commit = yield* studioResult(publishObject(existing.split('\t')[0] ?? ''));
    yield* studioGit(git, ['fetch', '--quiet', '--no-tags', remote, commit]);
    const identity = yield* studioGit(git, ['show', '--no-patch', '--format=%T %P', commit]);
    if (identity !== `${tree} ${parent}`) {
      return yield* studioRefused({
        code: 'review-changed',
        // i18n-ignore: Studio server reply with a stable code, relayed as received.
        message: 'This review branch was changed externally. Review it on GitHub before retrying.',
      });
    }
    return commit;
  }
  const created = yield* studioGit(git, ['commit-tree', tree, '-p', parent, '-m', 'Submit website changes for review']);
  const commit = yield* studioResult(publishObject(created));
  yield* studioGit(git, ['push', '--quiet', remote, `${commit}:refs/heads/${branch}`]);
  return commit;
});
