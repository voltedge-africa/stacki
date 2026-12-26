// Add Worker's setup, and the Publish dialog's "Set up Cloudflare": make a site ready to deploy to Cloudflare Workers.
// It writes the site's Worker config when there is none, adds the deploy tool with the site's own package manager when it
// is missing, and then runs checkWorkerReady, the very check Publish runs before it builds. Success is reported only when
// that check passes, so setup and Publish can never disagree. Persisting the chosen Worker in the publish settings is the
// caller's step: it goes through each host's witnessed metadata transport, which this main-side module does not own.
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { assert } from '../../shared/core/assert';
import { record } from '../../shared/core/boundary';
import { described, type Described } from '../../shared/properties/i18n/messageRef';
import { DescribedError, problemOf } from '../../shared/properties/describedError';
import { WORKER_NAME_PATTERN, workerHosting, type WorkerSetupRequest, type WorkerSetupResult } from '../../shared/properties/publishWorkerSetup';
import { detectPackageManager } from './packageManager';
import { wranglerInstallArguments } from './publishAccount';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import { publishCommand, type PublishCommandFailure } from './publishCommands';
import type { ExecutableCommand } from './publishExecutable';
import { readAstroConfig, outputDirectory, readSiteFile, type SiteFileFailure } from './publishSiteBuild';
import {
  WORKER_CONFIG_NAMES,
  WORKER_READINESS_SEAMS,
  findWorkerConfig,
  requireWorkerReady,
  type WorkerConfigFailure,
  type WorkerReadinessSeams,
} from './publishWorkerConfig';

/** Astro adapters that build the site for another host; a site using one cannot deploy as a Worker without changing it. */
const OTHER_HOST_ADAPTERS = ['@astrojs/node', '@astrojs/vercel', '@astrojs/netlify', '@deno/astro-adapter'] as const;
const CLOUDFLARE_ADAPTER = '@astrojs/cloudflare';
/** The config file setup writes: JSONC, so it can say who wrote it and why. */
export const WORKER_CONFIG_WRITTEN = 'wrangler.jsonc';

export interface WorkerSetupSeams extends WorkerReadinessSeams {
  /** Runs a package manager in the site; a test fakes it so no network or process is involved. */
  readonly install: (root: string, command: ExecutableCommand) => Effect.Effect<void, PublishCommandFailure>;
  /** Today, for the config's compatibility date. */
  readonly today: () => Date;
}

export const WORKER_SETUP_SEAMS: WorkerSetupSeams = {
  ...WORKER_READINESS_SEAMS,
  install: (root, command) => publishCommand(root, command, 'discard').pipe(Effect.asVoid),
  today: () => new Date(),
};

/** Why the site cannot be set up. `problem` is the sentence the screen shows. */
export class WorkerSetupRefused extends Data.TaggedError('WorkerSetupRefused')<{ readonly problem: Described }> {}

function refused(problem: Described): WorkerSetupRefused {
  return new WorkerSetupRefused({ problem });
}

type SetupFailure = WorkerSetupRefused | WorkerConfigFailure | SiteFileFailure;

export function setUpWorkerHosting(root: string, request: WorkerSetupRequest, seams: WorkerSetupSeams = WORKER_SETUP_SEAMS): Promise<WorkerSetupResult> {
  const setup = setUpWorker(root, request, seams).pipe(
    Effect.catchTag('WorkerSetupRefused', (failure) => Effect.succeed(failed(failure.problem))),
    Effect.catchTag('WorkerConfigFailure', (failure) =>
      // An expected answer about the site is said; a fault is thrown on.
      failure.cause instanceof DescribedError ? Effect.succeed(failed(failure.cause.problem)) : Effect.die(failure.cause),
    ),
    Effect.catchTag('SiteFileFailure', (failure) => Effect.die(failure.cause)),
  );
  return Effect.runPromise(setup);
}

const setUpWorker = Effect.fnUntraced(function* (
  root: string,
  request: WorkerSetupRequest,
  seams: WorkerSetupSeams,
): Effect.fn.Return<WorkerSetupResult, SetupFailure> {
  assert(path.isAbsolute(root), 'Worker setup runs on an absolute site folder');
  assert(WORKER_NAME_PATTERN.test(request.project), 'Worker setup has a valid Worker name');
  const hosting = workerHosting(request);
  yield* ensureWorkerConfig(root, request.project, seams.today());
  yield* ensureWorkerTool(root, seams);
  // The same check Publish runs before it builds: setup succeeds only when Publish would go ahead.
  yield* requireWorkerReady(root, seams);
  return { kind: 'ready', hosting };
});

const ensureWorkerConfig = Effect.fnUntraced(function* (root: string, project: string, today: Date): Effect.fn.Return<void, SetupFailure> {
  const unusable = yield* findWorkerConfig(root).pipe(Effect.match({ onSuccess: () => undefined, onFailure: (failure) => failure }));
  if (unusable === undefined) {
    return;
  }
  if (!(unusable.cause instanceof DescribedError)) {
    return yield* unusable;
  }
  if (WORKER_CONFIG_NAMES.some((name) => existsSync(path.join(root, name)))) {
    // An authored config is the developer's: setup never rewrites it, only says what it cannot use.
    const needsSetup = unusable.cause.problem.messageRef?.key === 'publish.worker.setup.needed';
    return yield* needsSetup ? refused(described('publish.worker.setup.existingConfig')) : unusable;
  }
  const site = yield* inspectSite(root);
  const source = workerConfigSource(project, compatibilityDate(today), site);
  yield* Effect.tryPromise({
    try: () => writeFile(path.join(root, WORKER_CONFIG_WRITTEN), source, { encoding: 'utf8', flag: 'wx' }),
    catch: (failure: unknown) => failure,
  }).pipe(
    Effect.catch((failure) => {
      console.warn('Worker setup could not write the Worker config.', problemOf(failure).message);
      return Effect.fail(refused(described('publish.worker.setup.writeFailed')));
    }),
  );
  const written = yield* findWorkerConfig(root).pipe(Effect.match({ onSuccess: () => true, onFailure: () => false }));
  assert(written, 'The Worker config setup wrote names what to deploy');
});

const ensureWorkerTool = Effect.fnUntraced(function* (root: string, seams: WorkerSetupSeams): Effect.fn.Return<void, WorkerSetupRefused> {
  if (seams.toolInstalled(root)) {
    return;
  }
  if (!existsSync(path.join(root, 'package.json'))) {
    // The tool installs as one of the site's development dependencies, which needs a package.json to hold it.
    return yield* refused(described('publish.worker.setup.notSite'));
  }
  const manager = detectPackageManager(root);
  yield* seams.install(root, { executable: manager, arguments: wranglerInstallArguments(manager), environment: {} }).pipe(
    Effect.catch((failure) => {
      // The installer's own words can carry registry credentials; only a sanitized sentence leaves main.
      console.warn('Worker setup could not install the deploy tool.', failure.problem.message);
      return Effect.fail(refused(described('publish.worker.setup.installFailed')));
    }),
  );
  if (!seams.toolInstalled(root)) {
    return yield* refused(described('publish.worker.setup.installFailed'));
  }
});

/** How a site builds, read as data only: setup never runs site code to find out. */
export type SiteBuild =
  | { readonly kind: 'static'; readonly directory: string }
  | { readonly kind: 'cloudflare-adapter'; readonly directory: string; readonly adapterMajor: number | undefined };

export { outputDirectory };

export const inspectSite = Effect.fnUntraced(function* (root: string): Effect.fn.Return<SiteBuild, WorkerSetupRefused | SiteFileFailure> {
  const manifest = yield* readSiteFile(path.join(root, 'package.json'));
  if (manifest === undefined) {
    return yield* refused(described('publish.worker.setup.notSite'));
  }
  const dependencies = yield* Effect.try({
    try: (): Readonly<Record<string, unknown>> => {
      const value = record(JSON.parse(manifest));
      return { ...optionalRecord(value['devDependencies']), ...optionalRecord(value['dependencies']) };
    },
    catch: () => refused(described('publish.worker.setup.notSite')),
  });
  const config = yield* readAstroConfig(root);
  const directory = outputDirectory(config);
  if (directory === undefined) {
    return yield* refused(described('publish.worker.setup.outputFolder'));
  }
  const adapter = dependencies[CLOUDFLARE_ADAPTER];
  if (adapter !== undefined) {
    return { kind: 'cloudflare-adapter', directory, adapterMajor: majorVersion(adapter) };
  }
  if (OTHER_HOST_ADAPTERS.some((name) => dependencies[name] !== undefined)) {
    return yield* refused(described('publish.worker.setup.otherHost'));
  }
  if (/\boutput\s*:\s*['"`]server['"`]/.test(config ?? '')) {
    return yield* refused(described('publish.worker.setup.onDemand'));
  }
  return { kind: 'static', directory };
});

/** The config text for a site: a static site deploys its build folder as assets; an adapter site deploys its server too. */
export function workerConfigSource(project: string, date: string, site: SiteBuild): string {
  assert(WORKER_NAME_PATTERN.test(project), 'The Worker config names a valid Worker');
  assert(/^\d{4}-\d{2}-\d{2}$/.test(date), 'The compatibility date is a calendar date');
  const base = { name: project, compatibility_date: date };
  const value =
    site.kind === 'static'
      ? { ...base, assets: { directory: site.directory } }
      : {
          // Adapter 13 and later ship their own entry point; earlier versions build one into the output folder.
          main:
            site.adapterMajor !== undefined && site.adapterMajor >= 13 ? `${CLOUDFLARE_ADAPTER}/entrypoints/server` : `${site.directory}/_worker.js/index.js`,
          ...base,
          compatibility_flags: ['nodejs_compat'],
          assets: { binding: 'ASSETS', directory: site.directory },
        };
  return `// Cloudflare Workers settings Webstudio wrote when this site was added as a Worker. Edit freely.\n${JSON.stringify(value, undefined, 2)}\n`;
}

export function compatibilityDate(today: Date): string {
  assert(Number.isFinite(today.getTime()), 'Today is a real date');
  return today.toISOString().slice(0, 10);
}

function majorVersion(range: unknown): number | undefined {
  if (typeof range !== 'string') {
    return undefined;
  }
  const match = /(\d+)/.exec(range);
  return match?.[1] === undefined ? undefined : Number.parseInt(match[1], 10);
}

function optionalRecord(input: unknown): Readonly<Record<string, unknown>> {
  return input === undefined ? {} : record(input);
}

function failed(problem: Described): WorkerSetupResult {
  return problem.messageRef === undefined
    ? { kind: 'failed', message: problem.message }
    : { kind: 'failed', message: problem.message, messageRef: problem.messageRef };
}
