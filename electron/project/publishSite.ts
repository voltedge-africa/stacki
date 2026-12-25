import { boolean, record, text } from '../../shared/core/boundary';
import { parsePublishSource, type Hosting } from '../../shared/properties/publishConfig';
import * as Effect from 'effect/Effect';
import { runOrThrow } from '../lib/processRunner';
import { publishingDiscovery } from './publishDiscovery';
import { findWorkerSiteURL } from './publishLinkedProject';
import { discoveryList } from '../../shared/properties/publishDiscovery';
import { parsePublishedSiteURL } from '../../shared/properties/publishSite';
import { cloudflareRead, signInCloudflare } from './publishDiscoveryCloudflare';
import { providerError, readReply, type ProviderFailure } from './publishDiscoveryCommand';
import { readVercelPages } from './publishDiscoveryVercel';
import { findNetlifySite, netlifySiteDomains } from './publishNetlify';

export const findProjectSiteURL = Effect.fnUntraced(function* (
  root: string,
  source: string | undefined,
): Effect.fn.Return<string | undefined, ProviderFailure> {
  const config = yield* readReply(() => parsePublishSource(source));
  if (source !== undefined) {
    return yield* findSiteURL(root, config.hosting);
  }
  // The menu detects existing provider links before settings are saved. URL discovery
  // must use that same destination without creating settings or guessing between projects.
  const result = yield* publishingDiscovery(root, { provider: 'linked', account: '' });
  if (result.kind !== 'ready') {
    return undefined;
  }
  if (result.projects.length !== 1) {
    return undefined;
  }
  const project = result.projects[0];
  return project === undefined ? undefined : yield* findSiteURL(root, project.hosting);
});

export const findSiteURL = Effect.fnUntraced(function* (root: string, hosting: Hosting): Effect.fn.Return<string | undefined, ProviderFailure> {
  if (hosting.provider === 'cloudflare-workers') {
    const configured = yield* findWorkerSiteURL(root, hosting);
    if (configured !== undefined) {
      return configured;
    }
  }
  switch (hosting.provider) {
    case 'none':
      return undefined;
    case 'vercel':
      return yield* vercelSiteURL(root, hosting);
    case 'netlify': {
      const site = yield* findNetlifySite(root, hosting);
      return yield* readReply(() => preferredSiteDomain(netlifySiteDomains(site)));
    }
    case 'cloudflare':
    case 'cloudflare-workers':
      return yield* cloudflareSiteURL(root, hosting);
  }
});

type CloudflareHosting = Extract<Hosting, { readonly provider: 'cloudflare' | 'cloudflare-workers' }>;
type ReadCloudflare = (suffix: string) => Effect.Effect<unknown, ProviderFailure>;

const cloudflareSiteURL = Effect.fnUntraced(function* (root: string, hosting: CloudflareHosting): Effect.fn.Return<string | undefined, ProviderFailure> {
  const headers = yield* signInCloudflare(root);
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${hosting.accountId}`;
  const read: ReadCloudflare = (suffix) =>
    cloudflareRead(`${endpoint}${suffix}`, headers).pipe(
      Effect.flatMap((answer) =>
        readReply((): unknown => {
          const value = record(answer);
          if (value['success'] !== true) {
            throw new Error('Could not discover the published site.');
          }
          return value['result'];
        }),
      ),
    );
  if (hosting.provider === 'cloudflare') {
    const answer = yield* read(`/pages/projects/${hosting.project}`);
    return yield* readReply(() => {
      const project = record(answer);
      return preferredSiteDomain([...discoveryList(project['domains'] ?? []), ...(project['subdomain'] === undefined ? [] : [project['subdomain']])]);
    });
  }
  return yield* workerSiteURL(hosting.project, read);
});

const workerSiteURL = Effect.fnUntraced(function* (project: string, read: ReadCloudflare): Effect.fn.Return<string | undefined, ProviderFailure> {
  // Domain permissions can be narrower than Worker permissions; still try workers.dev.
  const domains = yield* read(`/workers/domains?service=${project}&environment=production`).pipe(
    Effect.flatMap((answer) => readReply(() => workerDomains(answer, project))),
    Effect.orElseSucceed((): readonly unknown[] => []),
  );
  const custom = yield* readReply(() => preferredSiteDomain(domains));
  if (custom !== undefined) {
    return custom;
  }
  const subdomain = yield* read(`/workers/scripts/${project}/subdomain`);
  const enabled = yield* readReply(() => record(subdomain)['enabled'] === true);
  if (!enabled) {
    return undefined;
  }
  const account = yield* read('/workers/subdomain');
  return yield* readReply(() => preferredSiteDomain([`${project}.${text(record(account)['subdomain'])}.workers.dev`]));
});

function workerDomains(input: unknown, project: string): readonly unknown[] {
  return discoveryList(input).flatMap((entry) => {
    const value = record(entry);
    if (value['service'] !== project) {
      return [];
    }
    if (value['environment'] !== 'production') {
      return [];
    }
    // Older API responses omit enabled; those domains were always routable.
    const enabled = value['enabled'] === undefined ? true : boolean(value['enabled']);
    return enabled ? [value['hostname']] : [];
  });
}

const vercelSiteURL = Effect.fnUntraced(function* (
  root: string,
  hosting: Extract<Hosting, { readonly provider: 'vercel' }>,
): Effect.fn.Return<string | undefined, ProviderFailure> {
  const entries = yield* readVercelPages(root, `/v9/projects/${hosting.projectId}/domains`, 'domains', hosting.organizationId);
  return yield* readReply(() => preferredSiteDomain(vercelDomains(entries)));
});

function vercelDomains(entries: readonly unknown[]): readonly unknown[] {
  return entries.flatMap((entry) => {
    const value = record(entry);
    if (value['verified'] !== true) {
      return [];
    }
    if (value['gitBranch']) {
      return [];
    }
    // A redirect is an alias, not the project's canonical public domain.
    return value['redirect'] ? [] : [value['name']];
  });
}

// The Promise edges, for callers not yet converted.

export function publishedProjectSiteURL(root: string, source: string | undefined): Promise<string | undefined> {
  return runOrThrow(findProjectSiteURL(root, source), providerError);
}

export function publishedSiteURL(root: string, hosting: Hosting): Promise<string | undefined> {
  return runOrThrow(findSiteURL(root, hosting), providerError);
}

export function preferredSiteDomain(input: readonly unknown[]): string | undefined {
  const domains = discoveryList(input).map((entry) => {
    const domain = text(entry).toLowerCase();
    if (domain.length > 253) {
      throw new Error('Published domain exceeds limit.');
    }
    if (!/^[a-z0-9.-]+$/.test(domain)) {
      throw new Error('Invalid published domain.');
    }
    return parsePublishedSiteURL(`https://${domain}`);
  });
  const ordered = [...domains].sort((left, right) => {
    const rank = (url: string) => Number(['.workers.dev', '.pages.dev', '.vercel.app', '.netlify.app'].some((suffix) => url.endsWith(suffix)));
    return rank(left) - rank(right) || left.localeCompare(right);
  });
  return ordered[0];
}
