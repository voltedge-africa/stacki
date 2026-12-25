import { spawn, type ChildProcess } from 'node:child_process';
import type { Readable } from 'node:stream';
import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import { assert } from '../../shared/core/assert';
import { runToResult } from '../lib/processRunner';
import { err, ok, type AppError, type Result } from '../../shared/core/result';
import { described, type Described } from '../../shared/properties/i18n/messageRef';

// Git listings are structured data, not logs. A record (one path) and a chunk are bounded; the number of them is the
// site's own file count, and has no limit.
export const PUBLISH_RECORD_LIMITS = {
  recordBytesMax: 16_384,
  chunkBytesMax: 1_048_576,
  timeoutMs: 600_000,
  diagnosticsBytesMax: 1_048_576,
} as const;

export class PublishRecords {
  private pending = Buffer.alloc(0);

  accept(input: unknown): Result<readonly string[]> {
    assert(this.pending.length <= PUBLISH_RECORD_LIMITS.recordBytesMax, 'Pending record is bounded');
    if (!Buffer.isBuffer(input) || input.length > PUBLISH_RECORD_LIMITS.chunkBytesMax) {
      return err({ code: 'git-output', ...described('publish.git.error.invalidChunk') });
    }
    const bytes = Buffer.concat([this.pending, input]);
    const records: string[] = [];
    let start = 0;
    for (let index = 0; index < bytes.length; index++) {
      if (index - start > PUBLISH_RECORD_LIMITS.recordBytesMax) {
        return err({ code: 'git-output', ...described('publish.git.error.recordTooLarge') });
      }
      if (bytes[index] === 0) {
        const decoded = decodeRecord(bytes.subarray(start, index));
        if (!decoded.ok) {
          return decoded;
        }
        records.push(decoded.value);
        start = index + 1;
      }
    }
    if (bytes.length - start > PUBLISH_RECORD_LIMITS.recordBytesMax) {
      return err({ code: 'git-output', ...described('publish.git.error.recordTooLarge') });
    }
    // Copy the suffix so a short partial record cannot retain the entire input chunk.
    this.pending = Buffer.from(bytes.subarray(start));
    return ok(records);
  }

  finish(): Result<void> {
    return this.pending.length === 0 ? ok(undefined) : err({ code: 'git-output', ...described('publish.git.error.incompleteListing') });
  }
}

/** A listing that could not be read whole. `problem` is exactly what a `Result` caller answers with. */
export class PublishRecordsFailure extends Data.TaggedError('PublishRecordsFailure')<{ readonly problem: AppError }> {}

/** Runs a git listing and visits each record in turn. The host supplies PATH; no visit starts before the last ended. */
export function publishRecords<Failure>(
  root: string,
  argumentsList: readonly string[],
  environment: NodeJS.ProcessEnv,
  visit: (record: string) => Effect.Effect<void, Failure>,
): Effect.Effect<void, PublishRecordsFailure | Failure> {
  return Effect.scoped(
    Effect.gen(function* () {
      const listing = yield* Effect.acquireRelease(
        Effect.sync(() => startListing(root, argumentsList, environment)),
        (started) => Effect.promise(() => started.dispose()),
      );
      const records = new PublishRecords();
      const chunks: AsyncIterator<unknown> = listing.output[Symbol.asyncIterator]();
      // The loop ends when the stream does.
      for (let done = false; !done;) {
        // Catch only pipe I/O. Assertions and visitor errors never pass through this adapter.
        const next = yield* Effect.tryPromise({
          try: () => chunks.next(),
          catch: () => recordsFailure({ code: 'git-output', ...described('publish.git.error.listingUnreadable') }),
        });
        done = next.done === true;
        if (!done) {
          for (const record of yield* fromResult(records.accept(next.value))) {
            yield* fromResult(listing.failure());
            yield* visit(record);
          }
        }
      }
      const completed = yield* Effect.promise(() => listing.completion);
      yield* fromResult(listing.failure());
      yield* fromResult(completed);
      yield* fromResult(records.finish());
    }),
  );
}

/** The Promise edge of `publishRecords`, for callers not yet converted. */
export async function readPublishRecords(
  root: string,
  argumentsList: readonly string[],
  environment: NodeJS.ProcessEnv,
  visit: (record: string) => Promise<Result<void>>,
): Promise<Result<void>> {
  const visitor = (record: string) => Effect.promise(() => visit(record)).pipe(Effect.flatMap(fromResult));
  const result = await runToResult(publishRecords(root, argumentsList, environment, visitor));
  return result.ok ? result : err(result.error.problem);
}

function recordsFailure(problem: AppError): PublishRecordsFailure {
  return new PublishRecordsFailure({ problem });
}

function fromResult<Value>(result: Result<Value>): Effect.Effect<Value, PublishRecordsFailure> {
  return result.ok ? Effect.succeed(result.value) : Effect.fail(recordsFailure(result.error));
}

function startListing(root: string, argumentsList: readonly string[], environment: NodeJS.ProcessEnv) {
  const child = spawn('git', [...argumentsList], {
    cwd: root,
    env: environment,
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const monitor = monitorPublishRecords(child);
  return {
    output: child.stdout,
    completion: monitor.completion,
    failure: monitor.failure,
    dispose: async () => {
      child.stdout.destroy();
      await monitor.dispose();
    },
  };
}

function monitorPublishRecords(child: Pick<ChildProcess, 'once' | 'kill'> & { readonly stderr: Readable }) {
  let failure: Result<void> = ok(undefined);
  let diagnosticsBytes = 0;
  const stop = (problem: Described) => {
    if (failure.ok) {
      failure = err({ code: 'git-output', ...problem });
    }
    child.kill('SIGKILL');
  };
  const completion = new Promise<Result<void>>((resolve) => {
    child.once('error', () => resolve(err({ code: 'git-start', ...described('publish.git.error.startFailed') })));
    child.once('close', (code) => resolve(code === 0 ? ok(undefined) : err({ code: 'git-exit', ...described('publish.git.error.listingFailed') })));
  });
  child.stderr.on('data', (chunk: Buffer) => {
    diagnosticsBytes += chunk.length;
    if (diagnosticsBytes > PUBLISH_RECORD_LIMITS.diagnosticsBytesMax) {
      stop(described('publish.git.error.diagnosticsLimit'));
    }
  });
  const timer = setTimeout(() => stop(described('publish.git.error.timeLimit')), PUBLISH_RECORD_LIMITS.timeoutMs);
  return {
    completion,
    failure: () => failure,
    dispose: async () => {
      child.kill('SIGKILL');
      await completion;
      clearTimeout(timer);
    },
  };
}

function decodeRecord(bytes: Buffer): Result<string> {
  if (bytes.length === 0) {
    return err({ code: 'git-output', ...described('publish.git.error.emptyRecord') });
  }
  try {
    return ok(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return err({ code: 'git-output', ...described('publish.git.error.badFilename') });
  }
}
