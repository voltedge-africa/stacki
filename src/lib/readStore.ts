// The read layer under the renderer's panel caches (usePanelData.ts) and the
// connected-CMS cache (remoteCmsCache.ts): kept values, and the reads that
// fill them, per key.
//
// Reads of one key share one fiber. A write discards every read already under
// way: it may have been answered from before the write, so whoever waits on it
// gets the written value, and it is never kept. A newer read's answer discards
// the older ones the same way. When the last waiter is interrupted, so is the
// read.
import { Deferred, Effect, Fiber } from 'effect';
import { assert } from '../../shared/core/assert';

/** `A` is what a key keeps; `E` how reading it fails, when a failure is not itself a value. */
export interface ReadStore<A, E = never> {
  readonly get: (key: string) => A | undefined;
  /** Keeps a value the app knows is current; reads already under way cannot replace it. */
  readonly set: (key: string, value: A) => void;
  /** What is under way for `key` may predate a change: the next read starts its own. */
  readonly stale: (key: string) => void;
  /** Whether a new reader of `key` would share a read under way. */
  readonly reading: (key: string) => boolean;
  /** Reads `key`, sharing a read under way; the answer is kept unless something newer was. */
  readonly read: (key: string, source: Effect.Effect<A, E>) => Effect.Effect<A, E>;
}

interface Flight<A, E> {
  readonly done: Deferred.Deferred<A, E>;
  // Mutated only by the store that owns the flight.
  replacement: { readonly value: A } | undefined;
  fiber: Fiber.Fiber<boolean> | undefined;
  waiters: number;
}

export function createReadStore<A, E = never>(options: {
  /** How many keys keep their value; the least recently written go first. */
  readonly entriesMax: number;
  /** What to keep when a read answers over a kept value. */
  readonly merge: (kept: A | undefined, next: A) => A;
}): ReadStore<A, E> {
  const { entriesMax, merge } = options;
  assert(Number.isSafeInteger(entriesMax), 'A cache bound is a whole number');
  assert(entriesMax > 0, 'A cache keeps at least one entry');
  const entries = new Map<string, A>();
  // Every read under way for a key, oldest first, and the one a new reader joins.
  const flights = new Map<string, Set<Flight<A, E>>>();
  const joinable = new Map<string, Flight<A, E>>();
  const keep = (key: string, value: A): void => {
    assert(key.length > 0, 'A kept value belongs to a key');
    entries.delete(key);
    entries.set(key, value);
    const oldest = entries.size > entriesMax ? entries.keys().next().value : undefined;
    if (oldest !== undefined) {
      entries.delete(oldest);
    }
    assert(entries.size <= entriesMax, 'A cache stays within its bound');
  };
  const retire = (key: string, flight: Flight<A, E>): void => {
    if (joinable.get(key) === flight) {
      joinable.delete(key);
    }
    const running = flights.get(key);
    running?.delete(flight);
    if (running?.size === 0) {
      flights.delete(key);
    }
  };
  const publish = (key: string, flight: Flight<A, E>, value: A): A => {
    if (flight.replacement !== undefined) {
      return flight.replacement.value;
    }
    const kept = merge(entries.get(key), value);
    keep(key, kept);
    for (const older of flights.get(key) ?? []) {
      if (older === flight) {
        break;
      }
      older.replacement = { value: kept };
    }
    return kept;
  };
  const start = (key: string, source: Effect.Effect<A, E>) =>
    Effect.suspend(() => {
      const flight: Flight<A, E> = { done: Deferred.makeUnsafe<A, E>(), replacement: undefined, fiber: undefined, waiters: 0 };
      // Registered before the read starts, so a write made while it starts discards it.
      const running = flights.get(key) ?? new Set();
      running.add(flight);
      flights.set(key, running);
      joinable.set(key, flight);
      const answer = source.pipe(
        Effect.map((value) => publish(key, flight, value)),
        Effect.catch((error) => (flight.replacement === undefined ? Effect.fail(error) : Effect.succeed(flight.replacement.value))),
        Effect.ensuring(Effect.sync(() => retire(key, flight))),
      );
      return Effect.forkDetach(Deferred.into(answer, flight.done), { startImmediately: true, uninterruptible: false }).pipe(
        Effect.map((fiber) => {
          flight.fiber = fiber;
          return flight;
        }),
      );
    });
  const read = (key: string, source: Effect.Effect<A, E>): Effect.Effect<A, E> =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const shared = joinable.get(key) ?? (yield* start(key, source));
        shared.waiters += 1;
        const abandon = Effect.suspend(() => {
          const fiber = shared.fiber;
          if (shared.waiters > 1 || fiber === undefined) {
            return Effect.void;
          }
          retire(key, shared);
          return Fiber.interrupt(fiber);
        });
        return yield* restore(Deferred.await(shared.done)).pipe(
          Effect.onInterrupt(() => abandon),
          Effect.ensuring(Effect.sync(() => (shared.waiters -= 1))),
        );
      }),
    );
  return {
    get: (key) => entries.get(key),
    set: (key, value) => {
      keep(key, value);
      for (const flight of flights.get(key) ?? []) {
        flight.replacement = { value };
      }
      joinable.delete(key);
    },
    stale: (key) => void joinable.delete(key),
    reading: (key) => joinable.has(key),
    read,
  };
}
