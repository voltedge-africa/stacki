import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import { run } from '../lib/nodeTools';
import { runOrThrow } from '../lib/processRunner';
import { gitSentence, publishGit, PublishGitFailure } from './publishGitCommand';
import { sameFilesystemPath } from '../lib/platform';
import { record, list } from '../../shared/core/boundary';
import { parseGitHubRepository } from '../../shared/ipc/githubRepository';
import {
  classifyCreateFailure,
  classifyOrganizationFailure,
  mergeOrganizations,
  ORGANIZATION_PAGE_SIZE,
  ORGANIZATION_PAGES_MAX,
  parseOrganizationMemberships,
  parseRepositoryRequest,
  REPOSITORIES_MAX,
  type OrganizationAccess,
  type RepositoryRequest,
  type RepositoryResult,
  type PublishingRepositories,
} from '../../shared/ipc/publishRepository';
import { DEFAULT_PUBLISH_CONFIG } from '../../shared/properties/publishConfig';
import { DescribedError } from '../../shared/properties/describedError';
import { described, type Described, type MessageKey } from '../../shared/properties/i18n/messageRef';
import type { MessageParams } from '../../shared/core/i18n/catalog';
import { publishingEnvironment } from './publishGitHub';

/** Repository setup could not go on. `cause` is what was thrown, which the classifiers read. */
export class RepositoryFailure extends Data.TaggedError('RepositoryFailure')<{ readonly cause: unknown }> {}

function repositoryFailure(cause: unknown): RepositoryFailure {
  return new RepositoryFailure({ cause });
}

// What a parser or a filesystem read refuses is about the repository, not a fault of Webstudio's.
function reading<Value>(read: () => Value): Effect.Effect<Value, RepositoryFailure> {
  return Effect.try({ try: read, catch: repositoryFailure });
}

/** Repository setup never commits, pulls, or pushes project files. */
export function publishingRepositories(root: string, input: RepositoryRequest): Promise<RepositoryResult> {
  const request = parseRepositoryRequest(input);
  const answered = repositoryRequest(root, request).pipe(
    // The IPC edge says one sentence whatever went wrong, so nothing a CLI printed can leave this process.
    Effect.catchCause(() =>
      Effect.succeed(failure(request.action === 'create' ? 'publish.repositories.error.createFailed' : 'publish.repositories.error.accessFailed')),
    ),
  );
  return Effect.runPromise(answered);
}

const repositoryRequest = Effect.fnUntraced(function* (root: string, request: RepositoryRequest) {
  const state = yield* inspectRepository(root);
  if (request.action === 'list') {
    return { ok: true as const, value: yield* repositoryList(root, request.account, state) };
  }
  const environment = yield* publishingEnvironment(root, { ...DEFAULT_PUBLISH_CONFIG, githubAccount: request.account });
  if (request.action === 'create') {
    // The owner is the person's choice (their account or an organization); the credential stays the account's.
    const repository = yield* reading(() => parseGitHubRepository(`${request.owner}/${request.name}`));
    return yield* repositoryCommand(root, ['repo', 'create', repository, request.private ? '--private' : '--public'], environment).pipe(
      Effect.match({
        onSuccess: (): RepositoryResult => ({ ok: true, value: { ...state, repositories: [repository] } }),
        onFailure: (refused): RepositoryResult => createFailure(refused.cause, request.owner, repository),
      }),
    );
  }
  const access = yield* repositoryJSON(root, ['api', `repos/${request.repository}`], environment);
  const canPush = yield* reading(() => record(record(access)['permissions'])['push'] === true);
  if (!canPush) {
    return failure('publish.repositories.error.noWriteAccess');
  }
  return yield* connectRepository(root, request);
});

// The English sentence stays in `error`; the reference beside it lets the screen show the person's language.
function failure(key: MessageKey, params?: MessageParams): Extract<RepositoryResult, { readonly ok: false }> {
  const problem: Described = described(key, params);
  return problem.messageRef === undefined ? { ok: false, error: problem.message } : { ok: false, error: problem.message, errorRef: problem.messageRef };
}

// Expected refusals (name taken, organization approval, no permission) are told apart so the person knows what to change.
function createFailure(failureValue: unknown, owner: string, repository: string): Extract<RepositoryResult, { readonly ok: false }> {
  const kind = classifyCreateFailure(commandErrorText(failureValue));
  switch (kind) {
    case 'exists':
      return failure('publish.repositories.error.exists', { repository });
    case 'approval':
      return failure('publish.repositories.error.organizationApproval', { owner });
    case 'forbidden':
      return failure('publish.repositories.error.organizationForbids', { owner });
    case 'other':
      return failure('publish.repositories.error.createFailed');
    default: {
      const exhaustive: never = kind;
      return exhaustive;
    }
  }
}

function commandErrorText(failureValue: unknown): string {
  if (typeof failureValue !== 'object' || failureValue === null) {
    return '';
  }
  const stderr: unknown = Reflect.get(failureValue, 'stderr');
  const message: unknown = Reflect.get(failureValue, 'message');
  return `${typeof stderr === 'string' ? stderr : ''}\n${typeof message === 'string' ? message : ''}`;
}

export const inspectRepository = Effect.fnUntraced(function* (root: string): Effect.fn.Return<PublishingRepositories, RepositoryFailure | PublishGitFailure> {
  const top = yield* repositoryRoot(root);
  if (top) {
    const same = yield* reading(() => sameFilesystemPath(realpathSync.native(top), realpathSync.native(root)));
    if (!same) {
      return yield* repositoryFailure(new Error('Open the repository root to change its connection.'));
    }
  }
  let remote = '';
  if (top) {
    const remotes = (yield* publishGit(root, ['remote'])).trim().split('\n');
    if (remotes.includes('origin')) {
      remote = (yield* publishGit(root, ['remote', 'get-url', 'origin'])).trim();
    }
  }
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(remote);
  const connected = match?.[1] ? yield* reading(() => parseGitHubRepository(match[1])) : '';
  return {
    connected,
    revision: createHash('sha256').update(remote).digest('hex'),
    repositories: connected ? [connected] : [],
    mode: 'editable',
    organizations: [],
    organizationAccess: 'available',
    notice: '',
  };
});

const connectRepository = Effect.fnUntraced(function* (
  root: string,
  request: Extract<RepositoryRequest, { readonly action: 'connect' }>,
): Effect.fn.Return<RepositoryResult, RepositoryFailure | PublishGitFailure> {
  const current = yield* inspectRepository(root);
  if (current.revision !== request.revision) {
    return failure('publish.repositories.error.changed');
  }
  if (!(yield* repositoryRoot(root))) {
    yield* publishGit(root, ['init', '--initial-branch=main']);
  }
  const remotes = (yield* publishGit(root, ['remote'])).trim().split('\n');
  yield* publishGit(root, ['remote', remotes.includes('origin') ? 'set-url' : 'add', 'origin', `https://github.com/${request.repository}.git`]);
  const saved = yield* inspectRepository(root);
  if (saved.connected !== request.repository) {
    return failure('publish.repositories.error.changedWhileSaving');
  }
  return { ok: true, value: saved };
});

// The folder that is not in a repository has no root; that is an answer, not a failure.
function repositoryRoot(root: string): Effect.Effect<string | undefined> {
  return publishGit(root, ['rev-parse', '--show-toplevel']).pipe(
    Effect.map((output) => output.trim()),
    Effect.orElseSucceed(() => undefined),
  );
}

const listRepositories = Effect.fnUntraced(function* (root: string, account: string, environment: NodeJS.ProcessEnv) {
  const repositories: string[] = [];
  for (let page = 1; page <= 5; page++) {
    const query = `user/repos?per_page=100&page=${page}&sort=pushed&` + 'affiliation=owner,collaborator,organization_member';
    const answer = yield* repositoryJSON(root, ['api', query], environment);
    const count = yield* reading(() => {
      const values = list(record)(answer);
      if (values.length > 100) {
        throw new Error('GitHub repository page exceeds its limit.');
      }
      for (const value of values) {
        if (record(value['permissions'])['push'] === true) {
          repositories.push(parseGitHubRepository(value['full_name']));
        }
      }
      if (repositories.length > REPOSITORIES_MAX) {
        throw new Error('Too many repositories.');
      }
      return values.length;
    });
    if (count < 100) {
      // Owned repositories come first; accessible organization repositories remain selectable.
      return repositories.sort((left, right) => Number(right.startsWith(`${account}/`)) - Number(left.startsWith(`${account}/`)));
    }
  }
  return yield* repositoryFailure(new Error('More than 500 repositories are available. Narrow repository access first.'));
});

/**
 * The organizations the account can create in. A failure here never fails the repository list: the
 * result says why the organizations are missing, so the screen can offer the fix instead of hiding them.
 */
function listOrganizations(
  root: string,
  environment: NodeJS.ProcessEnv,
): Effect.Effect<{ readonly organizations: readonly string[]; readonly organizationAccess: OrganizationAccess }> {
  return Effect.gen(function* () {
    const pages: Array<readonly string[]> = [];
    for (let page = 1; page <= ORGANIZATION_PAGES_MAX; page++) {
      const query = `user/memberships/orgs?state=active&per_page=${ORGANIZATION_PAGE_SIZE}&page=${page}`;
      const memberships = yield* repositoryJSON(root, ['api', query], environment);
      const entries = yield* reading(() => {
        const count = list(record)(memberships).length;
        pages.push(parseOrganizationMemberships(memberships));
        return count;
      });
      if (entries < ORGANIZATION_PAGE_SIZE) {
        break;
      }
    }
    const organizations = yield* reading(() => mergeOrganizations(pages));
    return { organizations, organizationAccess: 'available' as const };
  }).pipe(Effect.catch((failed) => Effect.succeed({ organizations: [], organizationAccess: classifyOrganizationFailure(commandErrorText(failed.cause)) })));
}

const repositoryJSON = Effect.fnUntraced(function* (root: string, args: readonly string[], environment: NodeJS.ProcessEnv) {
  const output = yield* repositoryCommand(root, args, environment);
  return yield* reading((): unknown => JSON.parse(output));
});

function repositoryCommand(root: string, args: readonly string[], environment: NodeJS.ProcessEnv): Effect.Effect<string, RepositoryFailure> {
  return Effect.tryPromise({
    try: (signal) => run('gh', args, root, { env: environment, timeout: 30_000, signal }),
    catch: repositoryFailure,
  }).pipe(Effect.map((result) => result.stdout));
}

function repositoryList(root: string, account: string, state: PublishingRepositories): Effect.Effect<PublishingRepositories> {
  return Effect.gen(function* () {
    const environment = yield* publishingEnvironment(root, { ...DEFAULT_PUBLISH_CONFIG, githubAccount: account });
    const [repositories, organizations] = yield* Effect.all([listRepositories(root, account, environment), listOrganizations(root, environment)], {
      concurrency: 'unbounded',
    });
    return { ...state, repositories, ...organizations };
  }).pipe(
    Effect.catchCause(() => {
      const notice = described('publish.repositories.error.listFailed');
      return Effect.succeed({ ...state, notice: notice.message, noticeRef: notice.messageRef });
    }),
  );
}

// The Promise edges, for callers not yet converted.

function repositoryError(failed: RepositoryFailure | PublishGitFailure): Error {
  if (failed instanceof PublishGitFailure) {
    return new DescribedError(gitSentence(failed.problem));
  }
  return failed.cause instanceof Error ? failed.cause : new Error(String(failed.cause));
}

export function repositoryState(root: string): Promise<PublishingRepositories> {
  return runOrThrow(inspectRepository(root), repositoryError);
}

export function connectPublishingRepository(root: string, request: Extract<RepositoryRequest, { readonly action: 'connect' }>): Promise<RepositoryResult> {
  return runOrThrow(connectRepository(root, request), repositoryError);
}
