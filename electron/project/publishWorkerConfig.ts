import { PLATFORM_LIMITS } from '../../shared/core/limits';
import { randomUUID } from 'node:crypto';
import { readFile, realpath, stat, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseTOML } from 'smol-toml';
import { parseConfigFileTextToJson } from 'typescript';
import { Data, Effect, type Scope } from 'effect';
import { runOrThrow, runToResult } from '../lib/processRunner';
import { record, text } from '../../shared/core/boundary';
import { assert } from '../../shared/core/assert';
import { err, type Result } from '../../shared/core/result';
import { described, type Described } from '../../shared/properties/i18n/messageRef';
import { DescribedError } from '../../shared/properties/describedError';
import { WORKER_SETUP_NEEDED_KEY } from '../../shared/properties/publishWorkerSetup';
import { publishToolInstalled } from './publishExecutable';

// The site's own file, read whole: only the platform's string ceiling bounds it.
const CONFIG_BYTES_MAX = PLATFORM_LIMITS.stringUnitsMax;

/** The Wrangler config files a site may author, in the order Wrangler itself looks for them. */
export const WORKER_CONFIG_NAMES = ['wrangler.json', 'wrangler.jsonc', 'wrangler.toml'] as const;

export interface WorkerReadinessSeams {
  /** Whether the deploy tool can run for this site; a test fakes it so a tool on the machine's PATH cannot decide the outcome. */
  readonly toolInstalled: (root: string) => boolean;
}

export const WORKER_READINESS_SEAMS: WorkerReadinessSeams = { toolInstalled: (root) => publishToolInstalled(root, 'wrangler') };

export interface WorkerConfig {
  readonly filename: string;
  readonly value: Readonly<Record<string, unknown>>;
}

/**
 * A Worker config that could not be used. A `DescribedError` cause is an expected answer about the site (missing, too
 * large, outside the site, unreadable); any other cause is a fault, which a Promise caller is thrown.
 */
export class WorkerConfigFailure extends Data.TaggedError('WorkerConfigFailure')<{ readonly cause: unknown }> {}

function configFailure(cause: unknown): WorkerConfigFailure {
  return new WorkerConfigFailure({ cause });
}

function setupNeeded(): WorkerConfigFailure {
  return configFailure(new DescribedError(described(WORKER_SETUP_NEEDED_KEY)));
}

/**
 * Whether a site can deploy to Cloudflare Workers right now: the one check Publish runs before it builds and Add Worker
 * runs after it sets a site up, so the two can never disagree. Call after ensureToolPath(), as publishToolInstalled asks.
 */
export const requireWorkerReady = Effect.fnUntraced(function* (
  root: string,
  seams: WorkerReadinessSeams = WORKER_READINESS_SEAMS,
): Effect.fn.Return<WorkerConfig, WorkerConfigFailure> {
  const config = yield* findWorkerConfig(root);
  if (!seams.toolInstalled(root)) {
    return yield* setupNeeded();
  }
  return config;
});

/**
 * The site's Worker config, when it names what to deploy: a Worker script (`main`) or a static assets folder. A build may
 * redirect to a generated config (.wrangler/deploy/config.json), which wins, as it does for Wrangler. Deploy reads the
 * snapshot through this too, so a config that passed before the build is read the same way after it.
 */
export const findWorkerConfig = Effect.fnUntraced(function* (root: string): Effect.fn.Return<WorkerConfig, WorkerConfigFailure> {
  const found = yield* Effect.tryPromise({
    try: async () => {
      const filename = await workerConfigPath(root);
      const source = filename === undefined ? undefined : await workerConfigSource(root, filename);
      return filename === undefined || source === undefined ? undefined : { filename, source };
    },
    catch: configFailure,
  });
  if (found === undefined) {
    return yield* setupNeeded();
  }
  const value = yield* Effect.try({ try: () => workerConfigParse(found.filename, found.source), catch: configFailure });
  if (!workerDeployTarget(value)) {
    return yield* setupNeeded();
  }
  return { filename: found.filename, value };
});

/** The config the site's author wrote, never a build's generated one. Absent when the site has none. */
export function findAuthoredWorkerConfig(root: string): Effect.Effect<WorkerConfig | undefined, WorkerConfigFailure> {
  return Effect.tryPromise({
    try: async () => {
      for (const name of WORKER_CONFIG_NAMES) {
        const filename = path.join(root, name);
        const source = await workerConfigSource(root, filename);
        if (source !== undefined) {
          return { filename, value: workerConfigParse(filename, source) };
        }
      }
      return undefined;
    },
    catch: configFailure,
  });
}

/** A Worker config deploys something only when it names a script or a static assets folder. */
export function workerDeployTarget(value: Readonly<Record<string, unknown>>): boolean {
  const main = value['main'];
  if (typeof main === 'string') {
    if (main.length > 0) {
      return true;
    }
  }
  const assets = value['assets'];
  if (typeof assets === 'object' && assets !== null) {
    const directory = record(assets)['directory'];
    if (typeof directory === 'string') {
      return directory.length > 0;
    }
  }
  return false;
}

/** A sibling config preserves asset paths while overriding Wrangler's account precedence. */
export const deployWithWorkerAccount = Effect.fnUntraced(function* <Failure>(
  root: string,
  accountId: string,
  deploy: (configuration: string) => Effect.Effect<void, Failure>,
): Effect.fn.Return<void, WorkerConfigFailure | Failure> {
  assert(accountId.length > 0, 'Worker deployment has a selected account');
  assert(accountId.length <= 100, 'Worker account identifier stays bounded');
  const { filename, value } = yield* findWorkerConfig(root);
  yield* deployWithTemporaryConfig(filename, { ...value, account_id: accountId }, deploy);
});

/** Never rewrites the authored or generated config: the deploy reads a sibling copy, which is always removed. */
export function deployWithTemporaryConfig<Value, Failure>(
  filename: string,
  value: Readonly<Record<string, unknown>>,
  deploy: (configuration: string) => Effect.Effect<Value, Failure>,
): Effect.Effect<Value, WorkerConfigFailure | Failure> {
  return Effect.scoped(temporaryConfig(filename, value).pipe(Effect.flatMap(deploy)));
}

function temporaryConfig(filename: string, value: Readonly<Record<string, unknown>>): Effect.Effect<string, WorkerConfigFailure, Scope.Scope> {
  const temporary = path.join(path.dirname(filename), `.stacki-worker-${randomUUID()}.json`);
  return Effect.acquireRelease(
    Effect.tryPromise({
      try: () => writeFile(temporary, JSON.stringify(value), { encoding: 'utf8', flag: 'wx', mode: 0o600 }),
      catch: configFailure,
    }).pipe(Effect.as(temporary)),
    () => Effect.promise(() => rm(temporary, { force: true })),
  );
}

// The Promise edges, for callers not yet converted.

function configError(failure: WorkerConfigFailure): Error {
  return failure.cause instanceof Error ? failure.cause : new Error(String(failure.cause));
}

async function describedResult<Value>(effect: Effect.Effect<Value, WorkerConfigFailure>): Promise<Result<Value, Described>> {
  const result = await runToResult(effect);
  if (result.ok) {
    return result;
  }
  if (result.error.cause instanceof DescribedError) {
    return err(result.error.cause.problem);
  }
  throw configError(result.error);
}

export function checkWorkerReady(root: string, seams: WorkerReadinessSeams = WORKER_READINESS_SEAMS): Promise<Result<WorkerConfig, Described>> {
  return describedResult(requireWorkerReady(root, seams));
}

export function readWorkerConfig(root: string): Promise<Result<WorkerConfig, Described>> {
  return describedResult(findWorkerConfig(root));
}

export function readAuthoredWorkerConfig(root: string): Promise<WorkerConfig | undefined> {
  return runOrThrow(findAuthoredWorkerConfig(root), configError);
}

export function withWorkerAccount(root: string, accountId: string, deploy: (configuration: string) => Promise<void>): Promise<void> {
  return runOrThrow(
    deployWithWorkerAccount(root, accountId, (configuration) => callerStep(() => deploy(configuration))),
    configError,
  );
}

export function withTemporaryWorkerConfig<Value>(
  filename: string,
  value: Readonly<Record<string, unknown>>,
  deploy: (configuration: string) => Promise<Value>,
): Promise<Value> {
  return runOrThrow(
    deployWithTemporaryConfig(filename, value, (configuration) => callerStep(() => deploy(configuration))),
    configError,
  );
}

// A caller's own Promise step: what it rejects with is not this module's failure, and reaches the caller as it was.
function callerStep<Value>(step: () => Promise<Value>): Effect.Effect<Value> {
  return Effect.promise(step);
}

async function workerConfigPath(root: string): Promise<string | undefined> {
  const redirect = path.join(root, '.wrangler/deploy/config.json');
  const source = await workerConfigSource(root, redirect);
  if (source !== undefined) {
    const value = workerConfigParse(redirect, source);
    const relative = text(value['configPath']);
    if (relative.length === 0 || relative.length > 4096) {
      throw new Error('Invalid generated Wrangler configuration path.');
    }
    return path.resolve(path.dirname(redirect), relative);
  }
  for (const name of WORKER_CONFIG_NAMES) {
    const filename = path.join(root, name);
    if ((await workerConfigSource(root, filename)) !== undefined) {
      return filename;
    }
  }
  return undefined;
}

async function workerConfigSource(root: string, filename: string): Promise<string | undefined> {
  let canonical: string;
  try {
    canonical = await realpath(filename);
  } catch (failure: unknown) {
    if (failure instanceof Error && 'code' in failure && failure.code === 'ENOENT') {
      return undefined;
    }
    throw failure;
  }
  const relative = path.relative(await realpath(root), canonical);
  if (path.isAbsolute(relative) || relative.split(path.sep).includes('..')) {
    throw new DescribedError(described('publish.worker.error.configOutside'));
  }
  const metadata = await stat(canonical);
  if (metadata.size > CONFIG_BYTES_MAX) {
    throw new DescribedError(described('publish.worker.error.configTooLarge'));
  }
  const source = await readFile(canonical, 'utf8');
  if (Buffer.byteLength(source, 'utf8') > CONFIG_BYTES_MAX) {
    throw new DescribedError(described('publish.worker.error.configTooLarge'));
  }
  return source;
}

export function workerConfigParse(filename: string, source: string): Record<string, unknown> {
  if (filename.endsWith('.toml')) {
    return record(parseTOML(source));
  }
  // TypeScript diagnostics require slash-normalized paths, including on Windows.
  const parsed = parseConfigFileTextToJson(filename.replaceAll('\\', '/'), source);
  if (parsed.error) {
    throw new DescribedError(described('publish.worker.error.configUnreadable'));
  }
  return record(parsed.config);
}
