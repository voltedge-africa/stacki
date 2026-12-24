import { Data, Effect } from 'effect';
import { run } from '../lib/nodeTools';
import { runOrThrow } from '../lib/processRunner';
import { gitSentence, publishGit, PublishGitFailure } from './publishGitCommand';
import type { PublishConfig } from '../../shared/properties/publishConfig';
import { described, type Described } from '../../shared/properties/i18n/messageRef';
import { DescribedError } from '../../shared/properties/describedError';

/** The publishing account or repository cannot be used. `problem` is the sentence a caller shows. */
export class GitHubConnectionFailure extends Data.TaggedError('GitHubConnectionFailure')<{ readonly problem: Described }> {}

/** URL-based pushes need an explicit tracking update so availability sees the confirmed commit. */
export const recordPublished = Effect.fnUntraced(function* (root: string, branch: string, commit: string): Effect.fn.Return<void, PublishGitFailure> {
  const reference = `refs/remotes/origin/${branch}`;
  const previous = yield* publishGit(root, ['rev-parse', '--verify', reference]).pipe(
    Effect.map((output) => output.trim()),
    Effect.orElseSucceed(() => undefined),
  );
  if (previous !== undefined) {
    // A concurrent fetch may already know a newer commit; never move it backwards.
    const newer = yield* publishGit(root, ['merge-base', '--is-ancestor', commit, previous]).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (newer) {
      return;
    }
  }
  // Compare-and-swap also protects against a fetch racing this local bookkeeping.
  yield* publishGit(root, ['update-ref', reference, commit, previous ?? '0'.repeat(commit.length)]);
});

/** Resolve the selected account without changing gh's global active account. */
export const publishingEnvironment = Effect.fnUntraced(function* (
  root: string,
  config: PublishConfig,
): Effect.fn.Return<NodeJS.ProcessEnv, GitHubConnectionFailure> {
  if (!config.githubAccount) {
    return { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  }
  const account = config.githubAccount;
  const environment = { ...process.env };
  delete environment['GH_TOKEN'];
  delete environment['GITHUB_TOKEN'];
  const result = yield* Effect.tryPromise({
    try: (signal) => run('gh', ['auth', 'token', '--hostname', 'github.com', '--user', account], root, { env: environment, signal }),
    catch: () => new GitHubConnectionFailure({ problem: described('publish.github.signInOnce', { account }) }),
  });
  const token = result.stdout.trim();
  if (!/^[\w-]{10,512}$/.test(token)) {
    return yield* new GitHubConnectionFailure({ problem: described('publish.github.invalidCredential') });
  }
  // The token lives only in the child environment, never in argv or repository config.
  return {
    ...environment,
    GH_TOKEN: token,
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: '3',
    GIT_CONFIG_KEY_0: 'credential.helper',
    GIT_CONFIG_VALUE_0: '',
    GIT_CONFIG_KEY_1: 'credential.https://github.com.helper',
    GIT_CONFIG_VALUE_1: '!gh auth git-credential',
    GIT_CONFIG_KEY_2: 'url.https://github.com/.insteadOf',
    GIT_CONFIG_VALUE_2: 'git@github.com:',
  };
});

export const publishingRemote = Effect.fnUntraced(function* (
  root: string,
  config: PublishConfig,
): Effect.fn.Return<string, PublishGitFailure | GitHubConnectionFailure> {
  // Validate the configured identity; transport URL rewrites still apply when Git connects.
  const remote = (yield* publishGit(root, ['config', '--get', 'remote.origin.url'])).trim();
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(remote);
  if (!match?.[1]) {
    return yield* new GitHubConnectionFailure({ problem: described('publish.github.connectRepository') });
  }
  // HTTPS lets a pinned account override an unrelated SSH identity without rewriting origin.
  return config.githubAccount ? `https://github.com/${match[1]}.git` : remote;
});

// The Promise edges, for callers not yet converted.

function connectionError(failure: PublishGitFailure | GitHubConnectionFailure): DescribedError {
  return new DescribedError(failure instanceof PublishGitFailure ? gitSentence(failure.problem) : failure.problem);
}

export function recordPublishedGitHub(root: string, branch: string, commit: string): Promise<void> {
  return runOrThrow(recordPublished(root, branch, commit), connectionError);
}

export function publishingGitEnvironment(root: string, config: PublishConfig): Promise<NodeJS.ProcessEnv> {
  return runOrThrow(publishingEnvironment(root, config), connectionError);
}

export function publishingGitRemote(root: string, config: PublishConfig): Promise<string> {
  return runOrThrow(publishingRemote(root, config), connectionError);
}
