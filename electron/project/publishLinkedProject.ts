import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseTOML } from 'smol-toml';
import { parseConfigFileTextToJson } from 'typescript';
import { record } from '../../shared/core/boundary';
import type { Hosting } from '../../shared/properties/publishConfig';
import { parsePublishedSiteURL } from '../../shared/properties/publishSite';
import { discoveryIdentifier, discoveryList, type DiscoveryProvider, type PublishProject } from '../../shared/properties/publishDiscovery';
import * as Effect from 'effect/Effect';
import { runOrThrow } from '../lib/processRunner';
import { findCloudflareAccounts, findCloudflarePages, findCloudflareWorkers } from './publishDiscoveryCloudflare';
import { providerError, readReply, ProviderReplyFailure, type ProviderFailure } from './publishDiscoveryCommand';

// Read existing links only: discovery never creates or relinks a remote project.
export const findLinkedProject = Effect.fnUntraced(function* (
  root: string,
  provider: DiscoveryProvider,
): Effect.fn.Return<readonly PublishProject[], ProviderFailure> {
  if (provider === 'vercel') {
    const source = yield* linkedSource(root, '.vercel/project.json');
    return source === undefined ? [] : yield* readReply(() => parseVercelLink(source));
  }
  if (provider === 'netlify') {
    const source = yield* linkedSource(root, '.netlify/state.json');
    return source === undefined ? [] : yield* readReply(() => parseNetlifyLink(source));
  }
  if (provider === 'cloudflare' || provider === 'cloudflare-workers' || provider === 'linked') {
    const value = yield* linkedWranglerConfig(root);
    if (value !== undefined) {
      const projects = yield* linkedCloudflare(root, value);
      return provider === 'linked' || provider === 'cloudflare' ? projects : projects.filter((project) => project.hosting.provider === provider);
    }
  }
  return [];
});

function parseVercelLink(source: string): readonly PublishProject[] {
  const input: unknown = JSON.parse(source);
  const value = record(input);
  return [
    {
      // i18n-ignore: a project name written into the Vercel link file, not interface text.
      name: 'Linked Vercel project',
      hosting: {
        provider: 'vercel',
        organizationId: discoveryIdentifier(value['orgId']),
        projectId: discoveryIdentifier(value['projectId']),
      },
    },
  ];
}

// `netlify link` writes the site id here. A build or `netlify dev` can leave the file without one.
function parseNetlifyLink(source: string): readonly PublishProject[] {
  const input: unknown = JSON.parse(source);
  const siteId = record(input)['siteId'];
  if (siteId === undefined) {
    return [];
  }
  // i18n-ignore: a project name for a link that records no name, as for a linked Vercel project.
  return [{ name: 'Linked Netlify site', hosting: { provider: 'netlify', siteId: discoveryIdentifier(siteId) } }];
}

// Explicit custom domains are usable without provider API credentials. Match the complete
// destination so a saved hosting change cannot open an unrelated Wrangler project's site.
export const findWorkerSiteURL = Effect.fnUntraced(function* (
  root: string,
  hosting: Extract<Hosting, { readonly provider: 'cloudflare-workers' }>,
): Effect.fn.Return<string | undefined, ProviderFailure> {
  const value = yield* linkedWranglerConfig(root);
  return value === undefined ? undefined : yield* readReply(() => workerDomain(value, hosting));
});

function workerDomain(value: Readonly<Record<string, unknown>>, hosting: Extract<Hosting, { readonly provider: 'cloudflare-workers' }>): string | undefined {
  if (value['name'] !== hosting.project) {
    return undefined;
  }
  if (value['account_id'] !== hosting.accountId) {
    return undefined;
  }
  const routes = value['routes'] ?? (value['route'] === undefined ? [] : [value['route']]);
  const domains = discoveryList(routes).flatMap((route) => {
    if (typeof route === 'string') {
      return [];
    }
    const entry = record(route);
    if (entry['custom_domain'] !== true) {
      return [];
    }
    if (typeof entry['pattern'] !== 'string') {
      return [];
    }
    // Route patterns and paths are not origins; only literal custom domains qualify.
    try {
      return [parsePublishedSiteURL(`https://${entry['pattern'].toLowerCase()}`)];
    } catch {
      return [];
    }
  });
  return domains.sort()[0];
}

const linkedWranglerConfig = Effect.fnUntraced(function* (root: string): Effect.fn.Return<Readonly<Record<string, unknown>> | undefined, ProviderFailure> {
  for (const filename of ['wrangler.json', 'wrangler.jsonc', 'wrangler.toml']) {
    const source = yield* linkedSource(root, filename);
    if (source !== undefined) {
      return yield* readReply(() => parseWrangler(filename, source));
    }
  }
  return undefined;
});

// Parse data only: discovering a link must never execute project code.
function parseWrangler(filename: string, source: string): Readonly<Record<string, unknown>> {
  const parsed = filename.endsWith('.toml') ? { config: parseTOML(source), error: undefined } : parseConfigFileTextToJson(filename, source);
  if (parsed.error) {
    throw new Error('Cannot read existing Wrangler configuration.');
  }
  return record(parsed.config);
}

const linkedCloudflare = Effect.fnUntraced(function* (
  root: string,
  value: Readonly<Record<string, unknown>>,
): Effect.fn.Return<readonly PublishProject[], ProviderFailure> {
  if (!value['name']) {
    return [];
  }
  const name = yield* readReply(() => discoveryIdentifier(value['name']));
  const named = value['account_id'] ? yield* readReply(() => discoveryIdentifier(value['account_id'])) : undefined;
  if (!value['pages_build_output_dir']) {
    const accountId = named ?? (yield* linkedWorkerAccount(root, name));
    return [{ name, hosting: { provider: 'cloudflare-workers', accountId, project: name } }];
  }
  const account = named ?? (yield* singleCloudflareAccount(root));
  if (!account) {
    return [];
  }
  const pages = value['pages_build_output_dir'];
  const projects = yield* findCloudflarePages(root, account);
  const project = projects.find((item) => item.name === name);
  if (!project) {
    return [];
  }
  if (project.hosting.provider === 'cloudflare') {
    const directory = yield* readReply(() => discoveryDirectory(pages));
    return [{ ...project, hosting: { ...project.hosting, directory } }];
  }
  return [project];
});

function linkedSource(root: string, filename: string): Effect.Effect<string | undefined, ProviderReplyFailure> {
  return Effect.tryPromise({
    try: () => readLinkFile(path.join(root, filename)),
    catch: (cause: unknown) => new ProviderReplyFailure({ cause }),
  });
}

async function readLinkFile(file: string): Promise<string | undefined> {
  try {
    const metadata = await stat(file);
    if (metadata.size > 65_536) {
      throw new Error('Provider configuration exceeds 64 KiB.');
    }
    const source = await readFile(file, 'utf8');
    if (source.length > 65_536) {
      throw new Error('Provider configuration exceeds 64 KiB.');
    }
    return source;
  } catch (error: unknown) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
}

function singleCloudflareAccount(root: string): Effect.Effect<string | undefined, ProviderFailure> {
  // Never guess between accounts: require an explicit account_id when more than one is available.
  return findCloudflareAccounts(root).pipe(Effect.map((accounts) => (accounts.length === 1 ? accounts[0]?.id : undefined)));
}

function discoveryDirectory(input: unknown): string {
  if (typeof input !== 'string') {
    throw new Error('Wrangler output directory must be a string.');
  }
  return input.replace(/^\.\//, '');
}

// The one account that has this Worker, or an empty string when that cannot be told: the person then chooses.
function linkedWorkerAccount(root: string, name: string): Effect.Effect<string> {
  return Effect.gen(function* () {
    const accounts = yield* findCloudflareAccounts(root);
    if (accounts.length > 5) {
      return '';
    }
    const matches = yield* Effect.forEach(
      accounts,
      (account) =>
        findCloudflareWorkers(root, account.id).pipe(
          Effect.map((workers) => (workers.some((worker) => worker.name === name) ? account.id : undefined)),
          Effect.orElseSucceed(() => undefined),
        ),
      { concurrency: 'unbounded' },
    );
    const found = matches.filter((match) => match !== undefined);
    return found.length === 1 ? (found[0] ?? '') : '';
  }).pipe(Effect.orElseSucceed(() => ''));
}

// The Promise edges, for callers not yet converted.

export function linkedPublishProject(root: string, provider: DiscoveryProvider): Promise<readonly PublishProject[]> {
  return runOrThrow(findLinkedProject(root, provider), providerError);
}

export function configuredWorkerSiteURL(root: string, hosting: Extract<Hosting, { readonly provider: 'cloudflare-workers' }>): Promise<string | undefined> {
  return runOrThrow(findWorkerSiteURL(root, hosting), providerError);
}
