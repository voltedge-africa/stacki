// Publishing a destination's branch: the current files are sent to that branch on GitHub and nowhere else. The person's
// branch, index and files are never changed, and nothing is ever forced: the push has no `+`, so GitHub itself
// refuses anything that is not a fast forward.
//
// The branch it pushes can never be production's: not the checked-out branch, not the repository's default branch
// (asked of GitHub at the moment of pushing, and refused when it cannot be told), and not a conventional production
// name. A branch holding someone's own commits is refused as diverged. Commits Webstudio made for a destination carry a
// trailer, so its next publish (from any computer) may build on them; their history stays in the branch.
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import { described, type Described } from '../../shared/properties/i18n/messageRef';
import { isProductionBranchName } from '../../shared/properties/publishDestinationConflicts';
import type { Destination } from '../../shared/properties/publishDestinations';
import { gitSentence, parsePublishObject, publishGit, type PublishGitFailure } from './publishGitCommand';
import { remoteHolds, type PublishRepository } from './publishCommit';
import type { PublishRun } from './publishRun';
import type { PublishSource } from './publishSnapshot';

/** The name is the preview build's, kept so branches it published to stay publishable. */
const DESTINATION_TRAILER = 'Webstudio-Staging: true';
type Problem = { readonly message: string; readonly messageRef?: Described['messageRef'] };

export interface DestinationBranchTarget {
  readonly branch: Extract<Destination['target'], { readonly kind: 'github-branch' }>['branch'];
  readonly label: Destination['label'];
  /** Branches the host is known to deploy as production, beyond the conventional names. */
  readonly productionBranches: readonly string[];
}

export interface DestinationBranchCheck {
  /** The branch's commit on GitHub, absent until the destination's first publish. */
  readonly remoteHead: string | undefined;
}

/** A destination's branch cannot be published to. `problem` is the sentence a caller shows. */
export class DestinationBranchFailure extends Data.TaggedError('DestinationBranchFailure')<{ readonly problem: Problem }> {}

function refused(problem: Problem): DestinationBranchFailure {
  return new DestinationBranchFailure({ problem });
}

// Git's own failure keeps only its sentence here: the destination's answer carries no code.
function git(root: string, argumentsList: readonly string[], options: Parameters<typeof publishGit>[2] = {}): Effect.Effect<string, DestinationBranchFailure> {
  return publishGit(root, argumentsList, options).pipe(Effect.mapError((failure: PublishGitFailure) => refused(gitSentence(failure.problem))));
}

/** Everything that can be refused before building: a production branch, or a branch with other people's work. */
export const checkBranch = Effect.fnUntraced(function* (
  root: string,
  repository: PublishRepository,
  target: DestinationBranchTarget,
  head: string | undefined,
): Effect.fn.Return<DestinationBranchCheck, DestinationBranchFailure> {
  const { branch, label, productionBranches } = target;
  const same = () => refused(described('publish.destination.error.sameAsProduction', { label }));
  if (isProductionBranchName(branch, productionBranches)) {
    return yield* same();
  }
  if (isProductionBranchName(branch, [repository.branch])) {
    return yield* refused(described('publish.destination.error.currentBranch', { label, branch }));
  }
  const options = { env: repository.environment, timeout: 120_000 };
  const symbolic = yield* git(root, ['ls-remote', '--symref', repository.remote, 'HEAD'], options);
  const defaultBranch = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(symbolic)?.[1];
  // In an empty repository the first branch pushed becomes the default one, so a destination must never go first.
  if (defaultBranch === undefined) {
    return yield* refused(described('publish.destination.error.defaultUnknown', { label }));
  }
  if (isProductionBranchName(branch, [defaultBranch])) {
    return yield* same();
  }
  const reference = `refs/heads/${branch}`;
  const advertised = yield* git(root, ['ls-remote', '--refs', repository.remote, reference], options);
  if (advertised.trim() === '') {
    return { remoteHead: undefined };
  }
  const [commit, name] = advertised.trim().split('\t');
  const parsed = parsePublishObject(commit ?? '');
  if (!parsed.ok || name !== reference) {
    return yield* refused(described('publish.git.error.differentRemote'));
  }
  yield* git(root, ['fetch', '--no-tags', '--no-write-fetch-head', repository.remote, parsed.value], options);
  if (head !== undefined && (yield* isAncestor(root, parsed.value, head))) {
    return { remoteHead: parsed.value };
  }
  const message = yield* git(root, ['show', '--no-patch', '--format=%B', parsed.value]);
  const ours = message.split('\n').some((line) => line.trim() === DESTINATION_TRAILER);
  if (!ours) {
    return yield* refused(described('publish.destination.error.diverged', { branch }));
  }
  return { remoteHead: parsed.value };
});

/** A push a stoppable publish makes: `confirmed` runs once GitHub is known to hold the files. */
export interface TrackedPush<Failure extends { readonly problem: Problem }> {
  readonly run: PublishRun;
  readonly confirmed: Effect.Effect<void, Failure>;
}

/** Pushes the captured files to the destination's branch only. Checked again here, because a build may have taken minutes. */
export const pushBranch = Effect.fnUntraced(function* <Failure extends { readonly problem: Problem } = never>(
  root: string,
  repository: PublishRepository,
  target: DestinationBranchTarget,
  source: PublishSource,
  tracked?: TrackedPush<Failure>,
): Effect.fn.Return<void, DestinationBranchFailure | Failure> {
  const checked = yield* checkBranch(root, repository, target, source.head);
  const commit = yield* destinationCommit(root, source, checked.remoteHead, target.label);
  if (commit === checked.remoteHead) {
    // GitHub already holds these files, so what follows is bookkeeping of a publish that happened: a stop never cuts it.
    yield* Effect.uninterruptible(tracked?.confirmed ?? Effect.void);
    return;
  }
  const refspec = `${commit}:refs/heads/${target.branch}`;
  // Tags are never pushed along: a tag can start a production release.
  const push = git(root, ['push', '--no-follow-tags', repository.remote, refspec], { env: repository.environment, timeout: 120_000 });
  if (tracked === undefined) {
    yield* push;
    return;
  }
  tracked.run.runningOwnCode();
  tracked.run.sending('github');
  yield* tracked.run.attempt(push, { landed: remoteHolds(root, repository, target.branch, commit), confirmed: () => tracked.confirmed });
});

const destinationCommit = Effect.fnUntraced(function* (
  root: string,
  source: PublishSource,
  remoteHead: string | undefined,
  label: string,
): Effect.fn.Return<string, DestinationBranchFailure> {
  if (remoteHead !== undefined && (yield* tree(root, remoteHead)) === source.tree) {
    return remoteHead;
  }
  const behind = remoteHead === undefined || (source.head !== undefined && (yield* isAncestor(root, remoteHead, source.head)));
  if (behind && source.head !== undefined && (yield* tree(root, source.head)) === source.tree) {
    return source.head;
  }
  // A commit of its own, so uncommitted work reaches the branch without being committed to the person's branch.
  const parents = [...(behind ? [] : [remoteHead]), source.head].flatMap((parent) => (parent === undefined ? [] : ['-p', parent]));
  // i18n-ignore: the commit message is written to the repository history, not shown in Webstudio.
  const created = yield* git(root, ['commit-tree', source.tree, ...parents, '-m', `Publish to ${label}`, '-m', DESTINATION_TRAILER]);
  const parsed = parsePublishObject(created.trim());
  if (!parsed.ok) {
    return yield* refused(parsed.error);
  }
  return parsed.value;
});

function isAncestor(root: string, commit: string, descendant: string): Effect.Effect<boolean> {
  return publishGit(root, ['merge-base', '--is-ancestor', commit, descendant]).pipe(Effect.match({ onSuccess: () => true, onFailure: () => false }));
}

function tree(root: string, commit: string): Effect.Effect<string | undefined> {
  return publishGit(root, ['rev-parse', `${commit}^{tree}`]).pipe(Effect.match({ onSuccess: (output) => output.trim(), onFailure: () => undefined }));
}
