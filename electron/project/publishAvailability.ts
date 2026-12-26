import { deploysFromWebstudio, type PublishConfig } from '../../shared/properties/publishConfig';
import {
  UNKNOWN_PUBLISH_AVAILABILITY,
  parseGitHubPush,
  type DestinationStatus,
  type PublishAvailability,
  type PublishDestinationState,
} from '../../shared/properties/publishState';
import * as Effect from 'effect/Effect';
import { ensureToolPath } from '../lib/nodeTools';
import { readPublishConfig } from './publishConfig';
import { publishingRemote } from './publishGitHub';
import { publishGit } from './publishGitCommand';
import { deploymentConfiguration, destinationConfiguration, findReceipt } from './publishReceipt';
import type { Destination } from '../../shared/properties/publishDestinations';
import { readPublishDestinations } from './publishDestination';
import { publishedSourceTree, type PublishCaptureFailure } from './publishSnapshot';

export const publishAvailability = Effect.fnUntraced(function* (root: string): Effect.fn.Return<PublishAvailability> {
  ensureToolPath();
  let config: PublishConfig;
  try {
    config = readPublishConfig(root);
  } catch {
    // Invalid or unreadable settings must remain actionable through the setup dialog.
    return UNKNOWN_PUBLISH_AVAILABILITY;
  }
  const [github, hosting, production, destinations] = yield* Effect.all(
    [
      githubAvailability(root, config).pipe(answeredOr(() => ({ github: 'unknown' as const }))),
      hostingAvailability(root, config).pipe(answeredOr(() => 'unknown' as const)),
      findReceipt(root).pipe(answeredOr(() => undefined)),
      // An unreadable destinations file offers no destination rows; the settings say why.
      destinationsAvailability(root, config).pipe(answeredOr(() => undefined)),
    ],
    { concurrency: 'unbounded' },
  );
  const publishedAtMs = production?.publishedAtMs;
  return {
    ...github,
    hosting,
    ...(publishedAtMs === undefined || hosting === 'unconfigured' ? {} : { hostingPublishedAtMs: publishedAtMs }),
    ...(destinations === undefined || destinations.length === 0 ? {} : { destinations }),
  };
});

export function readPublishAvailability(root: string): Promise<PublishAvailability> {
  return Effect.runPromise(publishAvailability(root));
}

// A status row is a reading, never a job: whatever keeps one from being read, it says so and the others still answer.
function answeredOr<Instead>(instead: () => Instead) {
  return <Value, Failure>(read: Effect.Effect<Value, Failure>): Effect.Effect<Value | Instead> => read.pipe(Effect.catchCause(() => Effect.succeed(instead())));
}

/** One status each, from that destination's own record. The files to publish are read at most once for all of them. */
const destinationsAvailability = Effect.fnUntraced(function* (root: string, config: PublishConfig): Effect.fn.Return<readonly DestinationStatus[]> {
  const { destinations } = readPublishDestinations(root);
  const readTree = yield* Effect.cached(publishedSourceTree(root));
  return yield* Effect.forEach(
    destinations,
    (destination) => destinationAvailability(root, config, destination, readTree).pipe(answeredOr(() => ({ id: destination.id, state: 'unknown' as const }))),
    { concurrency: 'unbounded' },
  );
});

const destinationAvailability = Effect.fnUntraced(function* (
  root: string,
  config: PublishConfig,
  destination: Destination,
  readTree: Effect.Effect<string, PublishCaptureFailure>,
) {
  const { id } = destination;
  const receipt = yield* findReceipt(root, id);
  // A receipt for other settings says nothing about this destination: another target's address is not this one's.
  if (receipt === undefined || receipt.configuration !== destinationConfiguration(config, destination)) {
    return { id, state: 'pending' } satisfies DestinationStatus;
  }
  const last = {
    ...(receipt.publishedAtMs === undefined ? {} : { publishedAtMs: receipt.publishedAtMs }),
    ...(receipt.url === undefined ? {} : { url: receipt.url }),
  };
  const tree = yield* readTree.pipe(Effect.orElseSucceed(() => undefined));
  if (tree === undefined) {
    return { id, state: 'unknown', ...last } satisfies DestinationStatus;
  }
  return { id, state: receipt.tree === tree ? 'current' : 'pending', ...last } satisfies DestinationStatus;
});

const githubAvailability = Effect.fnUntraced(function* (root: string, config: PublishConfig) {
  const remoteUrl = yield* publishingRemote(root, config);
  const trimmed = (argumentsList: readonly string[]) => publishGit(root, argumentsList).pipe(Effect.map((output) => output.trim()));
  const branch = yield* trimmed(['symbolic-ref', '--short', 'HEAD']);
  const head = yield* trimmed(['rev-parse', '--verify', 'HEAD']).pipe(Effect.orElseSucceed(() => undefined));
  const remote = yield* trimmed(['rev-parse', '--verify', `refs/remotes/origin/${branch}`]).pipe(Effect.orElseSucceed(() => undefined));
  const count = head === undefined ? '0' : yield* trimmed(['rev-list', '--count', remote === undefined ? head : `${remote}..${head}`]);
  const headTree = head === undefined ? undefined : yield* trimmed(['rev-parse', `${head}^{tree}`]);
  // Publish stages the complete worktree, so staged-only differences must not add a
  // phantom commit. Its isolated index compares exactly the snapshot Publish will use.
  const source = yield* publishedSourceTree(root).pipe(Effect.orElseSucceed(() => undefined));
  if (source === undefined) {
    return { github: 'unknown' as const };
  }
  const dirty = headTree !== source;
  const githubPush = parseGitHubPush({
    commits: Number(count) + (dirty ? 1 : 0),
    repositoryUrl: remoteUrl.replace(/^git@github\.com:/, 'https://github.com/').replace(/\.git$/, ''),
  });
  return { github: !dirty && head === remote ? ('current' as const) : ('pending' as const), githubPush };
});

const hostingAvailability = Effect.fnUntraced(function* (root: string, config: PublishConfig) {
  if (!deploysFromWebstudio(config)) {
    return 'unconfigured' satisfies PublishDestinationState;
  }
  const receipt = yield* findReceipt(root);
  if (receipt === undefined) {
    return 'pending' satisfies PublishDestinationState;
  }
  if (receipt.configuration !== deploymentConfiguration(config)) {
    return 'pending' satisfies PublishDestinationState;
  }
  // Compare the actual deploy input, including uncommitted and untracked files.
  // A hosting-only deployment need not create a Git commit to become current.
  const source = yield* publishedSourceTree(root).pipe(Effect.orElseSucceed(() => undefined));
  if (source === undefined) {
    return 'unknown' satisfies PublishDestinationState;
  }
  return (receipt.tree === source ? 'current' : 'pending') satisfies PublishDestinationState;
});
