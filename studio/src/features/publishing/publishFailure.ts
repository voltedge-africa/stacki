import { AssertionError } from 'node:assert';
import { Cause, Data, Effect, Exit } from 'effect';
import { err, type AppError, type Result } from '../../../vendor/webstudio/shared/core/result';
import { runOrThrow, runToResult } from '../../../vendor/webstudio/electron/lib/processRunner';
import { DescribedError, problemOf } from '../../../vendor/webstudio/shared/properties/describedError';
import { described, type Described } from '../../../vendor/webstudio/shared/properties/i18n/messageRef';

/**
 * Expected I/O errors cross the legacy Publisher boundary without disguising assertions. The sentence travels twice, as English and
 * as a reference, because the Studio server has no language of its own: the browser translates what it receives.
 */
export class PublishFailure extends DescribedError {
  constructor(problem: Described) {
    super(problem);
  }
}

function isAssertion(error: unknown): boolean {
  return error instanceof AssertionError || (error instanceof Error && error.message.startsWith('Assertion failed:'));
}

export function publishFailure(error: unknown): Result<never> {
  if (isAssertion(error)) {
    throw error;
  }
  // Described refusals keep their reference; operating-system and tool text stays as received.
  return err({
    code: 'publish',
    ...(error instanceof Error ? problemOf(error) : described('publish.studio.error.failed')),
  });
}

export function published<T>(result: Result<T>): T {
  if (result.ok) {
    return result.value;
  }
  throw new PublishFailure({ message: result.error.message, messageRef: result.error.messageRef });
}

/** A publishing step that did not succeed. `problem` is exactly what a `Result` caller answers with. */
export class StudioFailure extends Data.TaggedError('StudioFailure')<{ readonly problem: AppError }> {}

export function studioResult<Value>(result: Result<Value>): Effect.Effect<Value, StudioFailure> {
  return result.ok ? Effect.succeed(result.value) : Effect.fail(new StudioFailure({ problem: result.error }));
}

export function studioRefused(problem: AppError): Effect.Effect<never, StudioFailure> {
  return Effect.fail(new StudioFailure({ problem }));
}

/** One I/O step. What it throws is an expected failure, except an assertion, which stays a defect. */
export function attempt<Value>(work: (signal: AbortSignal) => Promise<Value>): Effect.Effect<Value, StudioFailure> {
  return Effect.tryPromise({ try: work, catch: (error: unknown) => error }).pipe(Effect.catch((error) => studioResult<Value>(publishFailure(error))));
}

/**
 * `work`, then `cleanup` however it ended. A cleanup that fails is the answer, except over a defect in the work (§9),
 * which it must not hide.
 */
export function thenCleanUp<Value>(
  work: Effect.Effect<Value, StudioFailure>,
  cleanup: Effect.Effect<void, StudioFailure>,
): Effect.Effect<Value, StudioFailure> {
  return Effect.gen(function* () {
    const done = yield* Effect.exit(work);
    const cleaned = yield* Effect.exit(cleanup);
    if (Exit.isSuccess(cleaned) || (Exit.isFailure(done) && Cause.hasDies(done.cause))) {
      return yield* done;
    }
    return yield* Effect.failCause(cleaned.cause);
  });
}

/** A step of a status read or a route that failed. `cause` is thrown on, so the caller answers as it always did. */
export class PublishStepRejected extends Data.TaggedError('PublishStepRejected')<{ readonly cause: unknown }> {}

/** One step whose failure its caller is thrown unchanged. An assertion stays a defect. */
export function step<Value>(work: (signal: AbortSignal) => Value | Promise<Value>): Effect.Effect<Value, PublishStepRejected> {
  return Effect.tryPromise({ try: async (signal) => work(signal), catch: (cause: unknown) => cause }).pipe(
    Effect.catch((cause) => (isAssertion(cause) ? Effect.die(cause) : Effect.fail(new PublishStepRejected({ cause })))),
  );
}

export function refusedStep(message: string): Effect.Effect<never, PublishStepRejected> {
  return Effect.fail(new PublishStepRejected({ cause: new Error(message) }));
}

/** The Promise edge: throws what the step threw. */
export function answer<Value>(effect: Effect.Effect<Value, PublishStepRejected>): Promise<Value> {
  return runOrThrow(effect, (failure) => (failure.cause instanceof Error ? failure.cause : new Error(String(failure.cause))));
}

/** The Promise edge, for callers not yet converted. */
export async function toResult<Value>(effect: Effect.Effect<Value, StudioFailure>): Promise<Result<Value>> {
  const result = await runToResult(effect);
  return result.ok ? result : err(result.error.problem);
}
