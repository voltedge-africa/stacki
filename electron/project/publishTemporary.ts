import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import type * as Scope from 'effect/Scope';
import { assert } from '../../shared/core/assert';
import { err, type AppError, type Result } from '../../shared/core/result';
import { MAIN_LIMITS } from '../lib/mainLimits';
import { runToResult } from '../lib/processRunner';
import { publishFilesystemFailure } from './publishGitCommand';

// A publish works in a private directory under the system temp folder. Removing it is housekeeping:
// by then the push or deployment has already succeeded or failed on its own terms, so a removal
// that fails must never change that outcome. On Windows the removal does fail for a while, with
// EBUSY or EPERM, when git, antivirus or the indexer still holds index.lock. The directory is
// retried with a bounded back-off, then logged and left for the next publish to sweep.

export const PUBLISH_TEMPORARY_PREFIX = 'webstudio-publish-';

// The system call `mkdtemp` appends exactly six random characters; anything else with the prefix is not ours to delete.
const PUBLISH_TEMPORARY_NAME = /^webstudio-publish-[A-Za-z0-9]{6}$/;

// A hold that ends by itself reports one of these; any other code is a real failure and stops the retries.
const TRANSIENT_CODES: ReadonlySet<string> = new Set(['EBUSY', 'EPERM', 'ENOTEMPTY', 'EACCES']);

export interface PublishTemporarySeams {
  readonly remove: (directory: string) => Promise<void>;
  readonly wait: (milliseconds: number) => Promise<void>;
  readonly log: (message: string) => void;
  readonly temporaryRoot: () => string;
  readonly list: (directory: string) => Promise<readonly string[]>;
  /** The modification time in milliseconds, or undefined when the entry is gone or is not a directory. */
  readonly modified: (entry: string) => Promise<number | undefined>;
  readonly now: () => number;
}

export const PUBLISH_TEMPORARY_SEAMS: PublishTemporarySeams = {
  // Retries are ours, so the platform's own are switched off explicitly rather than left to its defaults.
  remove: (directory) => rm(directory, { recursive: true, force: true, maxRetries: 0, retryDelay: 0 }),
  wait: (milliseconds) => delay(milliseconds),
  log: (message) => console.error(message),
  temporaryRoot: () => tmpdir(),
  list: (directory) => readdir(directory),
  modified: async (entry) => {
    const info = await stat(entry).catch(() => undefined);
    return info?.isDirectory() === true ? info.mtimeMs : undefined;
  },
  now: () => Date.now(),
};

/** A publish directory that could not be made or removed. `problem` is exactly what a `Result` caller answers with. */
export class PublishTemporaryFailure extends Data.TaggedError('PublishTemporaryFailure')<{ readonly problem: AppError }> {}

function temporaryFailure(error: unknown): PublishTemporaryFailure {
  const failure = publishFilesystemFailure(error);
  assert(!failure.ok, 'A filesystem failure is a failure');
  return new PublishTemporaryFailure({ problem: failure.error });
}

/**
 * A fresh publish directory that lasts as long as the scope: released however the scope closes, and never failing the
 * work that used it.
 */
export function publishTemporaryFolder(seams: PublishTemporarySeams = PUBLISH_TEMPORARY_SEAMS): Effect.Effect<string, PublishTemporaryFailure, Scope.Scope> {
  return Effect.acquireRelease(makeTemporary(seams), (directory) => releaseTemporary(directory, seams));
}

/** A fresh publish directory whose removal the caller owns. */
export function makeTemporary(seams: PublishTemporarySeams): Effect.Effect<string, PublishTemporaryFailure> {
  // The root is asked first: a seam that throws here is a fault, not a folder that could not be made.
  return Effect.suspend(() => {
    const prefix = path.join(seams.temporaryRoot(), PUBLISH_TEMPORARY_PREFIX);
    return Effect.tryPromise({ try: () => mkdtemp(prefix), catch: temporaryFailure });
  });
}

function isTransient(error: unknown): boolean {
  const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : '';
  return TRANSIENT_CODES.has(code);
}

/** Removes a publish directory, retrying transient holds up to `attemptsMax` times. */
const removeTemporary = Effect.fnUntraced(function* (
  directory: string,
  seams: PublishTemporarySeams,
  attemptsMax: number,
): Effect.fn.Return<void, PublishTemporaryFailure> {
  assert(Number.isSafeInteger(attemptsMax), 'Attempt count is an integer');
  assert(attemptsMax > 0, 'At least one removal attempt is made');
  let attempts = 0;
  const remove = Effect.suspend(() => {
    attempts += 1;
    return Effect.tryPromise({ try: () => seams.remove(directory), catch: (error: unknown) => error });
  });
  // The pause grows with each attempt and goes through the seam, so a test counts the pauses and never waits.
  const pause = (error: unknown): Effect.Effect<void> =>
    isTransient(error) && attempts < attemptsMax ? Effect.promise(() => seams.wait(MAIN_LIMITS.publishCleanupRetryDelayMs * attempts)) : Effect.void;
  yield* remove.pipe(Effect.tapError(pause), Effect.retry({ times: attemptsMax - 1, while: isTransient }), Effect.mapError(temporaryFailure));
});

// A directory that cannot be removed is logged and left for the sweep, because the caller's result is already decided.
function releaseTemporary(directory: string, seams: PublishTemporarySeams): Effect.Effect<void> {
  return removeTemporary(directory, seams, MAIN_LIMITS.publishCleanupAttemptsMax).pipe(
    Effect.catch((failure) =>
      Effect.sync(() => seams.log(`[publish] could not remove ${directory}; the next publish will sweep it: ${failure.problem.message}`)),
    ),
  );
}

export const sweepTemporaries = Effect.fnUntraced(function* (seams: PublishTemporarySeams): Effect.fn.Return<number> {
  const root = seams.temporaryRoot();
  // An unreadable temp folder has nothing to sweep; the next publish tries again.
  const names = yield* Effect.tryPromise(() => seams.list(root)).pipe(Effect.orElseSucceed((): readonly string[] => []));
  const candidates = names.filter((name) => PUBLISH_TEMPORARY_NAME.test(name)).slice(0, MAIN_LIMITS.publishSweepEntriesMax);
  assert(candidates.length <= MAIN_LIMITS.publishSweepEntriesMax, 'A sweep inspects a bounded number of entries');
  let removedCount = 0;
  for (const name of candidates) {
    const directory = path.join(root, name);
    const modified = yield* Effect.promise(() => seams.modified(directory));
    if (modified === undefined) {
      continue;
    }
    if (seams.now() - modified < MAIN_LIMITS.publishSweepStaleAgeMs) {
      continue;
    }
    // One attempt: a hold that persists is retried by the next sweep, so a crowded folder cannot stall a publish.
    const removed = yield* removeTemporary(directory, seams, 1).pipe(
      Effect.match({ onSuccess: () => true, onFailure: (failure) => (seams.log(`[publish] could not sweep ${directory}: ${failure.problem.message}`), false) }),
    );
    if (removed) {
      removedCount++;
    }
  }
  return removedCount;
});

// The Promise edges, for callers not yet converted.

/** The Promise edge of making a publish directory, whose removal the caller then owns. */
export async function createPublishTemporary(seams: PublishTemporarySeams = PUBLISH_TEMPORARY_SEAMS): Promise<Result<string>> {
  const result = await runToResult(makeTemporary(seams));
  return result.ok ? result : err(result.error.problem);
}

export async function removePublishTemporary(
  directory: string,
  seams: PublishTemporarySeams = PUBLISH_TEMPORARY_SEAMS,
  attemptsMax: number = MAIN_LIMITS.publishCleanupAttemptsMax,
): Promise<Result<void>> {
  const result = await runToResult(removeTemporary(directory, seams, attemptsMax));
  return result.ok ? result : err(result.error.problem);
}

/** Removes a publish directory after the work is over. It never fails. */
export function releasePublishTemporary(directory: string, seams: PublishTemporarySeams = PUBLISH_TEMPORARY_SEAMS): Promise<void> {
  return Effect.runPromise(releaseTemporary(directory, seams));
}

/** Removes leftover publish directories older than the stale age. One pass, bounded, never throws. */
export function sweepPublishTemporaries(seams: PublishTemporarySeams = PUBLISH_TEMPORARY_SEAMS): Promise<number> {
  return Effect.runPromise(sweepTemporaries(seams));
}
