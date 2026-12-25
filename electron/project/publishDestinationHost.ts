// The questions only a host can answer before a destination is published: which branch a Pages project treats as
// production, which domains a project serves, and which repository it builds from. Every one is a read, through the
// person's own signed-in CLI, and every reply is parsed here (publishDestinationReplies.ts). A question that fails is a
// refusal, never a guess.
import * as Effect from 'effect/Effect';
import { providerCommand, readReply, type ProviderFailure } from './publishDiscoveryCommand';
import { cloudflareRead, signInCloudflare } from './publishDiscoveryCloudflare';
import { findNetlifySite } from './publishNetlify';
import {
  PAGES_DOMAINS_PER_PAGE,
  parseNetlifyProject,
  parsePagesProductionBranch,
  parsePagesProject,
  parseVercelProduction,
  parseVercelProject,
  parseWorkerHostnames,
  readPagesDomains,
  readVercelDomains,
  type HostProject,
  type NetlifyHosting,
  type PagesHosting,
  type PagesProject,
  type VercelHosting,
} from './publishDestinationReplies';

type Question<Value> = Effect.Effect<Value, ProviderFailure>;

export interface HostQuestions {
  /** Only the branch the project deploys as production, for a publish that must stay off it. */
  readonly pagesProductionBranch: (root: string, hosting: PagesHosting) => Question<string>;
  readonly pagesProject: (root: string, hosting: PagesHosting) => Question<PagesProject>;
  readonly vercelHasProduction: (root: string, hosting: VercelHosting) => Question<boolean>;
  readonly vercelProject: (root: string, hosting: VercelHosting) => Question<HostProject>;
  readonly netlifyProject: (root: string, hosting: NetlifyHosting) => Question<HostProject>;
  /** The hostnames Cloudflare serves from one Worker through its custom domains. */
  readonly workerHostnames: (root: string, accountId: string, worker: string) => Question<readonly string[]>;
}

export const HOST_QUESTIONS: HostQuestions = {
  pagesProductionBranch: (root, hosting) => pagesProductionBranch(root, hosting),
  pagesProject: (root, hosting) => pagesProject(root, hosting),
  vercelHasProduction: (root, hosting) => vercelHasProduction(root, hosting),
  vercelProject: (root, hosting) => vercelProject(root, hosting),
  netlifyProject: (root, hosting) => netlifyProject(root, hosting),
  workerHostnames: (root, accountId, worker) => workerHostnames(root, accountId, worker),
};

/** One signed-in reader of Cloudflare's API, under one account. */
const cloudflareAccount = Effect.fnUntraced(function* (root: string, accountId: string) {
  const headers = yield* signInCloudflare(root);
  return (path: string) => cloudflareRead(`https://api.cloudflare.com/client/v4/accounts/${accountId}/${path}`, headers);
});

const pagesProductionBranch = Effect.fnUntraced(function* (root: string, hosting: PagesHosting) {
  const read = yield* cloudflareAccount(root, hosting.accountId);
  const project = yield* read(`pages/projects/${hosting.project}`);
  return yield* readReply(() => parsePagesProductionBranch(project, hosting));
});

const pagesProject = Effect.fnUntraced(function* (root: string, hosting: PagesHosting) {
  const read = yield* cloudflareAccount(root, hosting.accountId);
  const endpoint = `pages/projects/${hosting.project}`;
  const project = yield* read(endpoint);
  const custom = yield* readPagesDomains((page) => read(`${endpoint}/domains?page=${page}&per_page=${PAGES_DOMAINS_PER_PAGE}`));
  return yield* readReply(() => parsePagesProject(project, custom, hosting));
});

const workerHostnames = Effect.fnUntraced(function* (root: string, accountId: string, worker: string) {
  const read = yield* cloudflareAccount(root, accountId);
  const answer = yield* read(`workers/domains?service=${encodeURIComponent(worker)}`);
  return yield* readReply(() => parseWorkerHostnames(answer, worker));
});

function vercelGet(root: string, hosting: VercelHosting, endpoint: string): Effect.Effect<unknown, ProviderFailure> {
  return providerCommand(root, 'vercel', ['api', endpoint, '--method', 'GET', '--raw', '--scope', hosting.organizationId]);
}

const vercelHasProduction = Effect.fnUntraced(function* (root: string, hosting: VercelHosting) {
  const endpoint = `/v7/deployments?projectId=${encodeURIComponent(hosting.projectId)}&target=production&state=READY&limit=1`;
  const answer = yield* vercelGet(root, hosting, endpoint);
  return yield* readReply(() => parseVercelProduction(answer, hosting));
});

const vercelProject = Effect.fnUntraced(function* (root: string, hosting: VercelHosting) {
  const endpoint = `/v9/projects/${encodeURIComponent(hosting.projectId)}`;
  const project = yield* vercelGet(root, hosting, endpoint);
  const domains = yield* readVercelDomains(hosting, (until) =>
    vercelGet(root, hosting, `${endpoint}/domains?limit=100${until === undefined ? '' : `&until=${until}`}`),
  );
  return yield* readReply(() => parseVercelProject(project, domains, hosting));
});

const netlifyProject = Effect.fnUntraced(function* (root: string, hosting: NetlifyHosting) {
  const site = yield* findNetlifySite(root, hosting);
  return yield* readReply(() => parseNetlifyProject(site, hosting));
});
