// The Promise edges of an effect (AGENTS.md §18). Apart from the process runner, so code that runs where no program can
// be started, Studio's Cloudflare Worker, imports them without bringing Node's child processes along.
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';

import { err, ok, type Result } from '../../shared/core/result';

/** The Promise edge of an effect: its expected failure is a value, a defect (§9) still throws. */
export async function runToResult<Value, Failure>(effect: Effect.Effect<Value, Failure>): Promise<Result<Value, Failure>> {
  const exit = await Effect.runPromiseExit(effect);
  if (Exit.isSuccess(exit)) {
    return ok(exit.value);
  }
  const failure = Cause.findErrorOption(exit.cause);
  if (failure._tag === 'Some') {
    return err(failure.value);
  }
  throw Cause.squash(exit.cause);
}

/** The Promise edge for a caller that expects a throw: the failure becomes the error `toError` makes of it. */
export async function runOrThrow<Value, Failure>(effect: Effect.Effect<Value, Failure>, toError: (failure: Failure) => Error): Promise<Value> {
  const result = await runToResult(effect);
  if (result.ok) {
    return result.value;
  }
  throw toError(result.error);
}
