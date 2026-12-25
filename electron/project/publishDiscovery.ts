import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { inspectRepository } from './publishRepositories';
import { record } from '../../shared/core/boundary';
import {
  parseDiscoveryRequest,
  parsePublishDiscovery,
  discoveryList,
  discoveryIdentifier,
  connectionFailureMessage,
  type ConnectionFailure,
  type ConnectionProblem,
  type DiscoveryProvider,
  type PublishAccount,
  type DiscoveryRequest,
  type PublishDiscovery,
  type PublishProject,
} from '../../shared/properties/publishDiscovery';
import { providerCommand, readReply, DiscoveryCommandError, type ProviderFailure } from './publishDiscoveryCommand';
import { findCloudflareAccounts, findCloudflarePages, findCloudflareWorkers } from './publishDiscoveryCloudflare';
import { findVercelAccounts, findVercelProjects } from './publishDiscoveryVercel';
import { findNetlifyAccounts, findNetlifyProjects } from './publishNetlify';
import { findLinkedProject } from './publishLinkedProject';

/** This boundary returns sanitized failures, never CLI output that could contain credentials. */
export function publishingDiscovery(root: string, input: DiscoveryRequest): Effect.Effect<PublishDiscovery> {
  return Effect.suspend(() => {
    const request = parseDiscoveryRequest(input);
    return discoverProvider(root, request).pipe(
      // A result that does not parse is a fault here; the catch below still answers the screen.
      Effect.map(parsePublishDiscovery),
      // Whatever went wrong, the screen is told why in one sentence.
      Effect.catchCause((cause) => Effect.succeed(failedDiscovery(request.provider, failureReason(cause)))),
    );
  });
}

/** The Promise edge of `publishingDiscovery`, for callers not yet converted. */
export function discoverPublishing(root: string, input: DiscoveryRequest): Promise<PublishDiscovery> {
  return Effect.runPromise(publishingDiscovery(root, input));
}

function failedDiscovery(provider: DiscoveryProvider, reason: ConnectionFailure): PublishDiscovery {
  return { kind: 'failed', ...connectionProblem(provider, reason) };
}

const PROVIDER_LABELS: Readonly<Record<DiscoveryProvider, string>> = {
  // i18n-ignore: product and tool names (GitHub, Vercel, Cloudflare, Wrangler), shown as written in every language.
  cloudflare: 'Cloudflare',
  // i18n-ignore: product and tool names (GitHub, Vercel, Cloudflare, Wrangler), shown as written in every language.
  'cloudflare-workers': 'Cloudflare',
  linked: 'hosting',
  // i18n-ignore: product and tool names (GitHub, Vercel, Cloudflare, Wrangler), shown as written in every language.
  vercel: 'Vercel',
  // i18n-ignore: product and tool names (GitHub, Vercel, Cloudflare, Wrangler), shown as written in every language.
  github: 'GitHub',
  // i18n-ignore: a product name, shown as written in every language.
  netlify: 'Netlify',
};

export function connectionProblem(provider: DiscoveryProvider, reason: ConnectionFailure): ConnectionProblem {
  return { reason, message: connectionFailureMessage(PROVIDER_LABELS[provider], reason) };
}

// Only a classified command failure says why; anything else (a malformed reply, a bound) is unknown.
function failureReason(cause: Cause.Cause<unknown>): ConnectionFailure {
  const error = Cause.squash(cause);
  return error instanceof DiscoveryCommandError ? error.reason : 'unknown';
}

// A missing tool or login blocks publishing even when a linked project can still be listed.
function blocksPublishing(reason: ConnectionFailure): boolean {
  switch (reason) {
    case 'missing-cli':
    case 'signed-out':
    case 'expired':
      return true;
    case 'network':
    case 'unknown':
      return false;
    default: {
      const exhaustive: never = reason;
      return exhaustive;
    }
  }
}

const discoverProvider = Effect.fnUntraced(function* (root: string, request: DiscoveryRequest): Effect.fn.Return<PublishDiscovery, ProviderFailure> {
  if (request.provider === 'linked') {
    const results = yield* Effect.forEach(['linked', 'vercel', 'netlify'] as const, (provider) => Effect.exit(findLinkedProject(root, provider)), {
      concurrency: 'unbounded',
    });
    return { kind: 'ready', accounts: [], projects: results.flatMap((result) => (Exit.isSuccess(result) ? result.value : [])) };
  }
  if (request.provider === 'github') {
    return yield* discoverGitHub(root);
  }
  if (request.account) {
    const lists = hostingLists(request.provider);
    const projects = yield* lists.projects(root, request.account);
    return { kind: 'ready', accounts: [], projects };
  }
  return yield* discoverHosting(root, request.provider);
});

const discoverGitHub = Effect.fnUntraced(function* (root: string): Effect.fn.Return<PublishDiscovery, ProviderFailure> {
  const answer = yield* providerCommand(root, 'gh', ['auth', 'status', '--hostname', 'github.com', '--json', 'hosts']);
  const entries = yield* readReply(() => discoveryList(record(record(answer)['hosts'])['github.com'] ?? []));
  const connected = yield* inspectRepository(root).pipe(Effect.catchCause(() => Effect.succeed(undefined)));
  const owner = connected?.connected.split('/')[0];
  const accounts = yield* readReply(() =>
    entries
      .map(record)
      .filter((value) => value['state'] === 'success')
      .sort((left, right) => Number(right['login'] === owner) - Number(left['login'] === owner))
      .map((value) => {
        const id = discoveryIdentifier(value['login']);
        return { id, name: id };
      }),
  );
  return { kind: 'ready', accounts, projects: [] };
});

type HostingProvider = 'cloudflare' | 'cloudflare-workers' | 'vercel' | 'netlify';
type ListProjects = (root: string, account: string) => Effect.Effect<readonly PublishProject[], ProviderFailure>;
interface HostingLists {
  readonly accounts: (root: string) => Effect.Effect<readonly PublishAccount[], ProviderFailure>;
  // The reads that list one account's projects.
  readonly reads: readonly ListProjects[];
  readonly projects: ListProjects;
}

function hostingLists(provider: HostingProvider): HostingLists {
  switch (provider) {
    case 'cloudflare':
      return { accounts: findCloudflareAccounts, reads: [findCloudflarePages, findCloudflareWorkers], projects: findCloudflarePages };
    case 'cloudflare-workers':
      return { accounts: findCloudflareAccounts, reads: [findCloudflareWorkers], projects: findCloudflareWorkers };
    case 'vercel':
      return { accounts: findVercelAccounts, reads: [findVercelProjects], projects: findVercelProjects };
    case 'netlify':
      return { accounts: findNetlifyAccounts, reads: [findNetlifyProjects], projects: findNetlifyProjects };
    default: {
      const exhaustive: never = provider;
      return exhaustive;
    }
  }
}

const discoverHosting = Effect.fnUntraced(function* (root: string, provider: HostingProvider): Effect.fn.Return<PublishDiscovery, ProviderFailure> {
  const lists = hostingLists(provider);
  const [linked, connected] = yield* Effect.all([Effect.exit(findLinkedProject(root, provider)), Effect.exit(lists.accounts(root))], {
    concurrency: 'unbounded',
  });
  const linkedProjects = Exit.isSuccess(linked) ? linked.value : [];
  if (Exit.isFailure(connected) && linkedProjects.length === 0) {
    // Keep the classified reason: it decides whether the settings offer install, sign-in or refresh.
    const error = Cause.squash(connected.cause);
    return yield* error instanceof DiscoveryCommandError
      ? error
      : readReply((): never => {
          throw new Error('No accessible provider connection.');
        });
  }
  const accounts = Exit.isSuccess(connected) ? connected.value : [];
  if (accounts.length > 20) {
    return yield* readReply((): never => {
      throw new Error('Discovery supports at most twenty accounts per provider.');
    });
  }
  const requests = accounts.flatMap((account) => lists.reads.map((read) => read(root, account.id)));
  const results = yield* Effect.forEach(requests, (request) => Effect.exit(request), { concurrency: 'unbounded' });
  const projects = results.flatMap((result) => (Exit.isSuccess(result) ? result.value : []));
  const unique = yield* readReply(() => mergeProjects(projects, linkedProjects));
  return {
    kind: 'ready',
    accounts,
    projects: unique,
    ...discoveryNotice(provider, Exit.isFailure(connected) ? failureReason(connected.cause) : undefined, results),
  };
});

function mergeProjects(projects: readonly PublishProject[], linkedProjects: readonly PublishProject[]): readonly PublishProject[] {
  discoveryList(projects);
  const unique = new Map(projects.map((project) => [discoveryProjectKey(project), project]));
  for (const project of linkedProjects) {
    const key = discoveryProjectKey(project);
    const listed = unique.get(key);
    // A Netlify link names only a site id; the listed entry also knows its name and team.
    if (listed?.account === undefined) {
      unique.set(key, project);
    }
  }
  return [...unique.values()];
}

function discoveryNotice(
  provider: DiscoveryProvider,
  connection: ConnectionFailure | undefined,
  results: readonly Exit.Exit<unknown, unknown>[],
): { readonly notice?: ConnectionProblem } {
  if (connection !== undefined) {
    if (blocksPublishing(connection)) {
      return { notice: connectionProblem(provider, connection) };
    }
  }
  if (connection !== undefined || results.some((result) => Exit.isFailure(result))) {
    // The screen shows the sentence for the reason, so a partly loaded list reports as that reason rather than a second, unshown text.
    return { notice: connectionProblem(provider, connection ?? 'unknown') };
  }
  return {};
}

function discoveryProjectKey(project: PublishProject): string {
  const hosting = project.hosting;
  switch (hosting.provider) {
    case 'none':
      return 'none';
    case 'cloudflare':
    case 'cloudflare-workers':
      return `${hosting.provider}/${hosting.accountId}/${hosting.project}`;
    case 'vercel':
      // i18n-ignore: HTTP header value or request path, protocol text.
      return `vercel/${hosting.organizationId}/${hosting.projectId}`;
    case 'netlify':
      // i18n-ignore: an internal key, not text.
      return `netlify/${hosting.siteId}`;
  }
}
