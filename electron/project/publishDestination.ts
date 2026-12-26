// Publishing to a destination, host by host. Every path here is separate from production's, and each one is refused,
// never adjusted, when it cannot be shown to leave production and every other destination alone:
//
// - First what the settings alone can prove (publishDestinationConflicts.ts).
// - Cloudflare Workers: publishDestinationWorker.ts, then the Worker must not already serve a protected hostname.
// - A Pages preview of production's project: the project's real production branch is asked of Cloudflare first; the
//   settings' copy may be wrong, and `pages deploy --branch <that branch>` is a production deploy.
// - A Vercel preview: a new project's FIRST deployment is production even without `--prod`, so the project must
//   already have a ready production deployment. `--prod` is never passed.
// - A Netlify draft: `--alias` without `--prod` is a draft deploy. `--prod` and `--prod-if-unlocked` are never passed.
// - An account and project of the destination's own is published as that project's live site, so the host is asked
//   what that project is. It is refused when it serves a protected hostname, when it builds from this repository while
//   Webstudio does not deploy production itself (it may be production), or when it is the linked project Publish would
//   treat as production.
// - A custom host: only the destination's branch is pushed, or only its script or its link is used.
//
// A failed or unreadable check refuses the publish. Checks run before anything is built or pushed, and again at the
// moment of deploying.
import { existsSync } from 'node:fs';
import path from 'node:path';
import * as Effect from 'effect/Effect';
import { assert } from '../../shared/core/assert';
import { toArray, toRecord } from '../../shared/core/record';
import { described } from '../../shared/properties/i18n/messageRef';
import { hostingCommand, type PublishCommand } from '../../shared/properties/publishCommands';
import { destinationConflict, destinationSiteHosts, previewName } from '../../shared/properties/publishDestinationConflicts';
import { parseDestinationsSource, type Destination, type OwnHosting, type PublishDestinations } from '../../shared/properties/publishDestinations';
import type { Hosting, PublishConfig } from '../../shared/properties/publishConfig';
import { parseDeploymentURL } from '../../shared/properties/publishState';
import { WORKER_SETUP_NEEDED_KEY } from '../../shared/properties/publishWorkerSetup';
import { readProjectMetadata } from './projectMetadata';
import { publishToolInstalled } from './publishExecutable';
import { providerError } from './publishDiscoveryCommand';
import { publishCommand, publishScripts, type CommandWatch, type PublishCommandFailure } from './publishCommands';
import { checkBuildOutput, checkNetlifySite, netlifyDeployCommand, netlifyDeployResult, planNetlifyBuild, NetlifyDeployFailure } from './publishNetlifyDeploy';
import {
  checkWorkerPlace,
  claimsHost,
  destinationRefused,
  destinationUnusable,
  productionHostsOf,
  planWorkerDeploy,
  workerPlace,
  DestinationFailure,
  type WorkerCheck,
  type WorkerPlace,
} from './publishDestinationWorker';
import { deployWithTemporaryConfig, workerConfigParse } from './publishWorkerConfig';
import { HOST_QUESTIONS, type HostQuestions } from './publishDestinationHost';
import type { HostProject, HostRepository, NetlifyHosting, PagesHosting, VercelHosting } from './publishDestinationReplies';
import { requireDeployScript } from './publishCustom';
import { findLinkedProject } from './publishLinkedProject';
import { bindDeployLink } from './deployLinkStore';
import { readSiteFile, type SiteFileFailure } from './publishSiteBuild';
import type { ExecutableCommand } from './publishExecutable';

type Checked = Effect.Effect<void, DestinationFailure>;

/** The host's answers and the tools; a test stands in for them so nothing reaches a real host. */
export interface DestinationServices extends HostQuestions {
  readonly workerToolInstalled: (root: string) => boolean;
  readonly run: (root: string, command: ExecutableCommand, watch?: CommandWatch) => Effect.Effect<string, PublishCommandFailure>;
  readonly netlifySite: typeof checkNetlifySite;
}

export const DESTINATION_SERVICES: DestinationServices = {
  ...HOST_QUESTIONS,
  workerToolInstalled: (root) => publishToolInstalled(root, 'wrangler'),
  run: (root, command, watch) => publishCommand(root, command, 'keep', watch),
  netlifySite: checkNetlifySite,
};

/** One destination being checked or deployed, beside everything it must leave alone. */
export interface DestinationJob {
  /** The person's project folder. */
  readonly project: string;
  /** The folder being checked: the project's, or the built copy about to be deployed. */
  readonly root: string;
  readonly config: PublishConfig;
  readonly destination: Destination;
  readonly others: readonly Destination[];
}

/**
 * Variables of this computer a destination's command never inherits: each can send a Wrangler deploy somewhere other
 * than where its arguments say.
 */
const WITHHELD: readonly string[] = ['WRANGLER_CI_OVERRIDE_NAME', 'WRANGLER_CI_MATCH_TAG', 'CLOUDFLARE_ENV'];

export function readPublishDestinations(root: string): PublishDestinations {
  const metadata = readProjectMetadata(root, 'publishDestinations');
  if (!metadata.ok) {
    throw new Error(metadata.error.message);
  }
  return parseDestinationsSource(metadata.value.source);
}

/**
 * What a destination's build, hooks and scripts see. Every destination is not-production, so the first two say
 * `staging` for all of them; the id says which one. The site decides what that means (drafts, noindex).
 */
export function destinationEnvironment(destination: Destination): Readonly<Record<string, string>> {
  const { target } = destination;
  return {
    WEBSTUDIO_PUBLISH_ENV: 'staging',
    WEBSTUDIO_PUBLISH_TARGET: 'staging',
    WEBSTUDIO_PUBLISH_DESTINATION: destination.id,
    // The Cloudflare Vite adapter picks the Wrangler environment while building, not while deploying.
    ...(target.kind === 'cloudflare-environment' ? { CLOUDFLARE_ENV: target.environment } : {}),
  };
}

export function destinationScripts(
  root: string,
  destination: Destination,
  scripts: readonly string[],
  watch?: CommandWatch,
): Effect.Effect<void, PublishCommandFailure> {
  return publishScripts(root, scripts, destinationEnvironment(destination), WITHHELD, watch);
}

/** The destination's own readiness, asked before anything is built or pushed. Git and deploy links are checked apart. */
export const checkDestination = Effect.fnUntraced(function* (job: DestinationJob, services: DestinationServices): Effect.fn.Return<void, DestinationFailure> {
  const conflict = destinationConflict(job.config, job.destination, job.others);
  if (!conflict.ok) {
    return yield* destinationRefused(conflict.error);
  }
  const { target } = job.destination;
  const place = workerPlace(job.config, job.destination);
  if (place !== undefined) {
    return yield* checkWorker(job, place, services);
  }
  switch (target.kind) {
    case 'cloudflare-pages':
      return yield* checkPagesPreview(job, target.branch, services);
    case 'vercel':
      return yield* checkVercelPreview(job, services);
    case 'netlify':
      return yield* netlifyPlan(job.root, ['branch-deploy', target.alias]).pipe(Effect.asVoid);
    case 'host':
      assert(target.hosting.provider !== 'cloudflare-workers', 'A destination’s own Worker was checked as a Worker');
      return yield* checkOwnProject(job, target.hosting, services);
    case 'script':
      return yield* requireDeployScript(job.root, target.script).pipe(Effect.mapError((failure) => destinationRefused(failure.problem)));
    case 'github-branch':
    case 'link':
      return;
    case 'cloudflare-environment':
    case 'cloudflare-worker':
      throw new Error('A Worker destination was checked as a Worker.');
    default: {
      const exhaustive: never = target;
      return exhaustive;
    }
  }
});

// What the Netlify and site-file steps refuse, said as every destination refusal is.
function netlifyRefused(failure: NetlifyDeployFailure | SiteFileFailure): DestinationFailure {
  return failure instanceof NetlifyDeployFailure ? destinationRefused(failure.problem) : destinationUnusable(failure.cause);
}

function netlifyPlan(root: string, contexts: readonly string[] = ['production']) {
  return planNetlifyBuild(root, contexts).pipe(Effect.mapError(netlifyRefused));
}

function workerCheck(job: DestinationJob, place: WorkerPlace): WorkerCheck {
  const { config, destination, others } = job;
  const roots = job.root === job.project ? [job.project] : [job.project, job.root];
  return { production: config, destination, others, place, roots };
}

const checkWorker = Effect.fnUntraced(function* (
  job: DestinationJob,
  place: WorkerPlace,
  services: DestinationServices,
): Effect.fn.Return<void, DestinationFailure> {
  const worker = yield* checkWorkerPlace(workerCheck(job, place));
  if (!services.workerToolInstalled(job.root)) {
    return yield* destinationRefused(described(WORKER_SETUP_NEEDED_KEY));
  }
  yield* checkWorkerHostnames(job, place.account, worker, services);
});

/** A Worker given production's custom domain in Cloudflare's dashboard serves it whatever the Wrangler file says. */
const checkWorkerHostnames = Effect.fnUntraced(function* (
  job: DestinationJob,
  account: string,
  checked: { readonly worker: string; readonly protectedHosts: readonly string[] },
  services: DestinationServices,
): Effect.fn.Return<void, DestinationFailure> {
  if (checked.protectedHosts.length === 0) {
    return;
  }
  const served = yield* services.workerHostnames(job.root, account, checked.worker).pipe(Effect.mapError(() => unconfirmed(job)));
  yield* checkDomains(job, served, checked.protectedHosts);
});

/** Refuses a project or Worker that serves a hostname production or another destination uses. */
function checkDomains(job: DestinationJob, served: readonly string[], protectedHosts: readonly string[]): Checked {
  return Effect.suspend(() => {
    assert(
      protectedHosts.every((host) => host === host.toLowerCase()),
      'Hostnames are compared in lowercase',
    );
    const taken = served.find((domain) => protectedHosts.some((host) => claimsHost(domain, host)));
    return taken === undefined
      ? Effect.void
      : Effect.fail(destinationRefused(described('publish.destination.error.servesAddress', { label: job.destination.label, host: taken })));
  });
}

const checkPagesPreview = Effect.fnUntraced(function* (
  job: DestinationJob,
  branch: string,
  services: DestinationServices,
): Effect.fn.Return<void, DestinationFailure> {
  const { hosting } = job.config;
  assert(hosting.provider === 'cloudflare', 'A Pages preview belongs to Pages production');
  const { label } = job.destination;
  const production = yield* services
    .pagesProductionBranch(job.root, hosting)
    .pipe(Effect.mapError(() => destinationRefused(described('publish.destination.error.pagesUnconfirmed', { label }))));
  // Two branch names can share one preview address, so a name that shortens to production's counts as production's.
  const same = production.toLowerCase() === branch.toLowerCase() || previewName(production) === previewName(branch);
  if (same) {
    return yield* destinationRefused(described('publish.destination.error.sameAsProduction', { label }));
  }
});

const checkVercelPreview = Effect.fnUntraced(function* (job: DestinationJob, services: DestinationServices): Effect.fn.Return<void, DestinationFailure> {
  const { hosting } = job.config;
  assert(hosting.provider === 'vercel', 'A Vercel preview belongs to Vercel production');
  const { label } = job.destination;
  const exists = yield* services
    .vercelHasProduction(job.root, hosting)
    .pipe(Effect.mapError(() => destinationRefused(described('publish.destination.error.vercelUnconfirmed', { label }))));
  if (!exists) {
    return yield* destinationRefused(described('publish.destination.error.vercelFirstDeploy', { label }));
  }
});

type ProjectHosting = Exclude<OwnHosting, { provider: 'cloudflare-workers' }>;

const checkOwnProject = Effect.fnUntraced(function* (
  job: DestinationJob,
  hosting: ProjectHosting,
  services: DestinationServices,
): Effect.fn.Return<void, DestinationFailure> {
  if (yield* isLinkedProduction(job, hosting)) {
    return yield* destinationRefused(described('publish.destination.error.linkedProject', { label: job.destination.label }));
  }
  if (hosting.provider === 'netlify') {
    yield* netlifyPlan(job.root);
  }
  const project = yield* readOwnProject(job.root, hosting, services).pipe(Effect.mapError(() => unconfirmed(job)));
  yield* checkProject(job, project);
});

function unconfirmed(job: DestinationJob): DestinationFailure {
  return destinationRefused(described('publish.destination.error.hostUnconfirmed', { label: job.destination.label }));
}

function readOwnProject(root: string, hosting: PagesHosting | VercelHosting | NetlifyHosting, services: DestinationServices) {
  switch (hosting.provider) {
    case 'cloudflare':
      return services.pagesProject(root, hosting);
    case 'vercel':
      return services.vercelProject(root, hosting);
    case 'netlify':
      return services.netlifyProject(root, hosting);
  }
}

/** What the host said about a destination's own project, held against production and the other destinations. */
const checkProject = Effect.fnUntraced(function* (job: DestinationJob, project: HostProject): Effect.fn.Return<void, DestinationFailure> {
  const protectedHosts = [...(yield* productionHostsOf(job.config, job.project)), ...destinationSiteHosts(job.others)];
  // With no hostname to protect, there is nothing the domains could clash with.
  if (protectedHosts.length > 0) {
    if (project.domains.kind === 'unread') {
      return yield* unconfirmed(job);
    }
    yield* checkDomains(job, [...project.domains.hosts, ...(yield* vercelAliases(job))], protectedHosts);
  }
  // Where Webstudio does not deploy production itself, a project that builds from this repository may be production.
  if (job.config.hosting.provider === 'none') {
    yield* checkRepository(job, project.repository);
  }
});

const checkRepository = Effect.fnUntraced(function* (job: DestinationJob, connected: HostRepository): Effect.fn.Return<void, DestinationFailure> {
  switch (connected.kind) {
    case 'not-connected':
    case 'elsewhere':
      return;
    case 'unread':
      return yield* unconfirmed(job);
    case 'github': {
      const { repository } = yield* bindDeployLink(job.project).pipe(Effect.mapError((failure) => destinationUnusable(failure.cause)));
      if (repository.toLowerCase() === connected.repository) {
        return yield* destinationRefused(described('publish.destination.error.sameRepository', { label: job.destination.label }));
      }
      return;
    }
    default: {
      const exhaustive: never = connected;
      return exhaustive;
    }
  }
});

/** Domains a `vercel.json` hands to a production deploy of whatever project it is run against. */
const vercelAliases = Effect.fnUntraced(function* (job: DestinationJob): Effect.fn.Return<readonly string[], DestinationFailure> {
  const { target } = job.destination;
  if (target.kind !== 'host' || target.hosting.provider !== 'vercel') {
    return [];
  }
  const filename = path.join(job.root, 'vercel.json');
  const source = yield* readSiteFile(filename).pipe(Effect.mapError((failure) => destinationUnusable(failure.cause)));
  if (source === undefined) {
    return [];
  }
  const config = yield* Effect.try({ try: () => workerConfigParse(filename, source), catch: destinationUnusable });
  const alias = toRecord(config)?.['alias'];
  const entries = typeof alias === 'string' ? [alias] : (toArray(alias) ?? []);
  return entries.flatMap((entry) => (typeof entry === 'string' ? [entry.toLowerCase()] : []));
});

/**
 * With no saved publish settings, Publish deploys production to whatever project the folder is linked to
 * (publishLinkedProject.ts), so that project cannot also be a destination.
 */
function isLinkedProduction(job: DestinationJob, hosting: PagesHosting | VercelHosting | NetlifyHosting): Effect.Effect<boolean> {
  return Effect.suspend(() => {
    if (hosting.provider === 'cloudflare' || existsSync(path.join(job.project, '.webstudio', 'publish.json'))) {
      return Effect.succeed(false);
    }
    return findLinkedProject(job.project, hosting.provider).pipe(
      Effect.map((linked) => linked.some((entry) => sameLinkedProject(entry.hosting, hosting))),
      // A link file that cannot be read cannot rule itself out.
      Effect.orElseSucceed(() => true),
    );
  });
}

function sameLinkedProject(linked: Hosting, hosting: VercelHosting | NetlifyHosting): boolean {
  if (linked.provider === 'vercel') {
    return hosting.provider === 'vercel' && linked.projectId === hosting.projectId;
  }
  return linked.provider === 'netlify' && hosting.provider === 'netlify' && linked.siteId === hosting.siteId;
}

type Deployed = { readonly url?: string };
type Run = (command: ExecutableCommand) => Effect.Effect<string, DestinationFailure>;

/**
 * Deploys the built copy to the destination's provider, or runs its script. Answers the address the host's tool
 * printed, when it printed one. Branch and link destinations are the publisher's, since they push and send a request.
 */
export const deployDestination = Effect.fnUntraced(function* (
  job: DestinationJob,
  services: DestinationServices,
  watch: CommandWatch = {},
): Effect.fn.Return<Deployed, DestinationFailure> {
  // Asked again at the moment of deploying: hooks and the build ran project code.
  yield* checkDestination(job, services);
  const { destination, config } = job;
  const { target } = destination;
  const place = workerPlace(config, destination);
  if (place !== undefined) {
    return yield* deployWorker(job, place, services, watch);
  }
  const run: Run = (command) =>
    services
      .run(job.root, { ...command, environment: { ...command.environment, ...destinationEnvironment(destination) }, withheld: WITHHELD }, watch)
      .pipe(Effect.mapError((failure) => destinationRefused(failure.problem)));
  switch (target.kind) {
    case 'cloudflare-pages':
      return addressIn(yield* run(pagesPreviewCommand(config.hosting, target.branch)), PAGES_ADDRESS);
    case 'vercel':
      return addressIn(yield* run(vercelPreviewCommand(config.hosting, destination)), VERCEL_ADDRESS);
    case 'netlify':
      return yield* deployNetlifyDraft(job, target.alias, services, run);
    case 'host':
      return yield* deployOwnProject(job, target.hosting, services, run);
    case 'script':
      yield* destinationScripts(job.root, destination, [target.script], watch).pipe(Effect.mapError((failure) => destinationRefused(failure.problem)));
      return {};
    case 'github-branch':
    case 'link':
      throw new Error('A destination’s branch is pushed by the publisher.');
    case 'cloudflare-environment':
    case 'cloudflare-worker':
      throw new Error('A Worker destination is deployed as a Worker.');
    default: {
      const exhaustive: never = target;
      return exhaustive;
    }
  }
});

const PAGES_ADDRESS = /https:\/\/[a-z0-9.-]+\.pages\.dev/g;
const VERCEL_ADDRESS = /https:\/\/[a-z0-9.-]+\.vercel\.app/g;
const WORKER_ADDRESS = /https:\/\/[a-z0-9.-]+\.workers\.dev/g;
const NETLIFY_DRAFT_ADDRESS = /(?<="deploy_url":\s?")https:\/\/[a-z0-9.-]+\.netlify\.app/g;
const NETLIFY_SITE_ADDRESS = /(?<="(?:ssl_url|url)":\s?")https:\/\/[a-z0-9.-]+\.netlify\.app/g;

const deployWorker = Effect.fnUntraced(function* (
  job: DestinationJob,
  place: WorkerPlace,
  services: DestinationServices,
  watch: CommandWatch,
): Effect.fn.Return<Deployed, DestinationFailure> {
  const plan = yield* planWorkerDeploy(workerCheck(job, place));
  // The generated config of an adapter build is already the environment's: naming one again would pick it twice.
  const { CLOUDFLARE_ENV: selected, ...announced } = destinationEnvironment(job.destination);
  void selected;
  const output = yield* deployWithTemporaryConfig(plan.filename, plan.config, (configuration) =>
    services.run(
      job.root,
      {
        executable: 'wrangler',
        arguments: [...plan.arguments, '--config', configuration],
        environment: { ...announced, CLOUDFLARE_ACCOUNT_ID: place.account },
        withheld: WITHHELD,
      },
      watch,
    ),
  ).pipe(Effect.mapError((failure) => (failure._tag === 'PublishCommandFailure' ? destinationRefused(failure.problem) : destinationUnusable(failure.cause))));
  return addressIn(output, WORKER_ADDRESS);
});

export function pagesPreviewCommand(hosting: Hosting, branch: string): PublishCommand {
  assert(hosting.provider === 'cloudflare', 'A Pages preview belongs to Pages production');
  assert(branch.toLowerCase() !== hosting.branch.toLowerCase(), 'A preview never deploys the production branch');
  return hostingCommand({ ...hosting, branch });
}

// Vercel builds on its own servers, so what the build should know travels with the deploy.
function withVercelBuildEnvironment(command: PublishCommand, destination: Destination): PublishCommand {
  const variables = ['WEBSTUDIO_PUBLISH_ENV=staging', `WEBSTUDIO_PUBLISH_DESTINATION=${destination.id}`];
  return { ...command, arguments: [...command.arguments, ...variables.flatMap((variable) => ['--build-env', variable])] };
}

export function vercelPreviewCommand(hosting: Hosting, destination: Destination): PublishCommand {
  assert(hosting.provider === 'vercel', 'A Vercel preview belongs to Vercel production');
  const command = hostingCommand(hosting);
  const preview = command.arguments.filter((argument) => argument !== '--prod');
  assert(!preview.includes('--prod'), 'A preview is never a production deploy');
  return withVercelBuildEnvironment({ ...command, arguments: preview }, destination);
}

/** The destination's own project, published as that project's live site. Only ever reached after checkOwnProject. */
const deployOwnProject = Effect.fnUntraced(function* (
  job: DestinationJob,
  hosting: OwnHosting,
  services: DestinationServices,
  run: Run,
): Effect.fn.Return<Deployed, DestinationFailure> {
  assert(hosting.provider !== 'cloudflare-workers', 'A destination’s own Worker is deployed as a Worker');
  switch (hosting.provider) {
    case 'cloudflare': {
      // The project's own production branch, asked now: that is what its live site is built from.
      const { productionBranch } = yield* services
        .pagesProject(job.root, hosting)
        .pipe(Effect.mapError((failure) => destinationUnusable(providerError(failure))));
      return addressIn(yield* run(hostingCommand({ ...hosting, branch: productionBranch })), PAGES_ADDRESS);
    }
    case 'vercel':
      return addressIn(yield* run(withVercelBuildEnvironment(hostingCommand(hosting), job.destination)), VERCEL_ADDRESS);
    case 'netlify': {
      const plan = yield* netlifyPlan(job.root);
      if (plan.kind === 'prebuilt') {
        yield* checkBuildOutput(job.root, plan.directory).pipe(Effect.mapError(netlifyRefused));
      }
      yield* services.netlifySite(job.root, hosting).pipe(Effect.mapError(netlifyRefused));
      const output = yield* run(netlifyDeployCommand(hosting, plan));
      return addressIn(yield* requireSite(output, hosting), NETLIFY_SITE_ADDRESS);
    }
  }
});

function requireSite(output: string, hosting: NetlifyHosting): Effect.Effect<string, DestinationFailure> {
  const deployed = netlifyDeployResult(output);
  if (deployed === undefined) {
    return Effect.fail(destinationRefused(described('publish.netlify.error.unconfirmed')));
  }
  return deployed.siteId === hosting.siteId ? Effect.succeed(output) : Effect.fail(destinationRefused(described('publish.netlify.error.otherSite')));
}

const deployNetlifyDraft = Effect.fnUntraced(function* (
  job: DestinationJob,
  alias: string,
  services: DestinationServices,
  run: Run,
): Effect.fn.Return<Deployed, DestinationFailure> {
  const { hosting } = job.config;
  assert(hosting.provider === 'netlify', 'A Netlify alias belongs to Netlify production');
  const plan = yield* netlifyPlan(job.root, ['branch-deploy', alias]);
  if (plan.kind === 'prebuilt') {
    yield* checkBuildOutput(job.root, plan.directory).pipe(Effect.mapError(netlifyRefused));
  } else if (!existsSync(path.join(job.root, 'netlify.toml'))) {
    return yield* destinationRefused(described('publish.netlify.error.config'));
  }
  yield* services.netlifySite(job.root, hosting).pipe(Effect.mapError(netlifyRefused));
  const base = hostingCommand(hosting);
  const draft = base.arguments.filter((argument) => argument !== '--prod');
  const extra =
    plan.kind === 'prebuilt'
      ? ['--no-build', '--dir', plan.directory]
      : ['--context', `branch:${alias}`, ...(plan.directory === undefined ? [] : ['--dir', plan.directory])];
  const command = { ...base, arguments: [...draft, '--alias', alias, ...extra] };
  assert(!command.arguments.some((argument) => argument.startsWith('--prod')), 'A destination’s alias deploy is a draft');
  return addressIn(yield* requireSite(yield* run(command), hosting), NETLIFY_DRAFT_ADDRESS);
});

/** The last matching address printed: tools print progress first and the deployment's address at the end. */
function addressIn(output: string, pattern: RegExp): Deployed {
  const found = output.match(pattern)?.at(-1);
  if (found === undefined) {
    return {};
  }
  try {
    return { url: parseDeploymentURL(found) };
  } catch {
    return {};
  }
}
