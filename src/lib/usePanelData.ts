import { useCallback, useEffect, useRef, useState } from 'react';
import { Cause, Data, Effect, Exit } from 'effect';
import type { Result } from '../../shared/core/result';
import { createReadStore, type ReadStore } from './readStore';
import { createCoalescedRun } from './coalescedRun';
import { onWindowReturn } from './windowReturn';
import { failureText } from './failureText';
import { assert } from '../../shared/core/assert';

export type PanelData<T> =
  | { readonly kind: 'loading' }
  /** `refreshError`: the value is the last one read, and reading it again failed. */
  | { readonly kind: 'ready'; readonly value: T; readonly refreshError?: string }
  | { readonly kind: 'error'; readonly message: string };

export class PanelReadError extends Data.TaggedError('PanelReadError')<{ readonly message: string }> {}

type PanelRead<T> = (signal: AbortSignal) => Promise<Result<T, string>>;

function panelRead<T>(read: PanelRead<T>): Effect.Effect<T, PanelReadError> {
  return Effect.tryPromise({ try: (signal) => read(signal), catch: (cause) => new PanelReadError({ message: failureText(cause) }) }).pipe(
    Effect.flatMap((result) => (result.ok ? Effect.succeed(result.value) : Effect.fail(new PanelReadError({ message: result.error })))),
  );
}

// Panels share bounded refresh work and retry when the window returns. A failed
// read is never an empty collection, a failed refresh keeps what is shown, and
// an unmounted project cannot publish data: its read is interrupted.
export function usePanelData<T>(cache: PanelCache<T>, projectPath: string, read: PanelRead<T>, subscribe: (changed: () => void) => () => void) {
  const opened = () => ({ key: projectPath, state: cache.get(projectPath) ?? ({ kind: 'loading' } as const) });
  const [shown, setShown] = useState<{ readonly key: string; readonly state: PanelData<T> }>(opened);
  const request = useRef<() => Promise<void>>(() => Promise.resolve());
  const refresh = useCallback(() => request.current(), []);
  useEffect(() => {
    const unmounted = new AbortController();
    const show = (state: PanelData<T>) => setShown({ key: projectPath, state });
    const failed = (message: string) =>
      setShown((previous) => {
        const last = cache.get(projectPath) ?? (previous.key === projectPath ? previous.state : undefined);
        const state: PanelData<T> = last?.kind === 'ready' ? { kind: 'ready', value: last.value, refreshError: message } : { kind: 'error', message };
        return { key: projectPath, state };
      });
    const reader = createCoalescedRun(async () => {
      if (unmounted.signal.aborted) {
        return;
      }
      const program = cache.read(projectPath, panelRead(read)).pipe(
        Effect.match({
          onSuccess: (value) => show({ kind: 'ready', value }),
          onFailure: (error) => failed(error.message),
        }),
      );
      const exit = await Effect.runPromiseExit(program, { signal: unmounted.signal });
      // Unmounting interrupts; anything else that gets here is a defect, and crashes.
      if (Exit.isFailure(exit)) {
        if (!Cause.hasInterruptsOnly(exit.cause)) {
          throw Cause.squash(exit.cause);
        }
      }
    });
    request.current = reader.request;
    // A change may postdate a read under way (a prewarm's), so it starts its own.
    const changed = () => {
      cache.stale(projectPath);
      void reader.request();
    };
    void reader.request();
    const unsubscribe = subscribe(changed);
    const offReturn = onWindowReturn(changed);
    request.current = () => {
      cache.stale(projectPath);
      return reader.request();
    };
    return () => {
      unmounted.abort();
      unsubscribe();
      offReturn();
    };
  }, [cache, projectPath, read, subscribe]);
  // Before the effect catches up with a new key, show that key's kept value,
  // never the previous project's.
  const state = shown.key === projectPath ? shown.state : opened().state;
  return { state, refresh };
}

/**
 * Reads a panel's data ahead of its first open, so the panel opens on its list
 * rather than on a loading skeleton that the list then replaces. A panel opened
 * meanwhile shares this read. A failed read leaves the cache empty: the panel
 * reads again when it opens and reports the failure itself.
 */
export async function prewarmPanelCache<T>(cache: PanelCache<T>, key: string, read: PanelRead<T>): Promise<void> {
  assert(key.length > 0, 'prewarmPanelCache: the cache entry has a key');
  if (cache.get(key) !== undefined) {
    return;
  }
  await Effect.runPromise(cache.read(key, panelRead(read)).pipe(Effect.ignore));
}

export interface PanelCache<T> {
  readonly get: (projectPath: string) => PanelData<T> | undefined;
  /** Keeps a value the app knows is current; reads already under way cannot replace it. */
  readonly set: (projectPath: string, value: T) => void;
  readonly read: ReadStore<T, PanelReadError>['read'];
  readonly stale: ReadStore<T, PanelReadError>['stale'];
}

// Keep only successful data for the eight most recently viewed projects. Opening
// a panel still revalidates it, so hidden panels need no persistent subscriptions.
export function createPanelCache<T>(): PanelCache<T> {
  // Kept boxed, so a value that is itself `undefined` is still a kept value.
  const store = createReadStore<{ readonly value: T }, PanelReadError>({ entriesMax: 8, merge: (_kept, next) => next });
  return {
    get: (projectPath) => {
      const kept = store.get(projectPath);
      return kept === undefined ? undefined : { kind: 'ready', value: kept.value };
    },
    set: (projectPath, value) => {
      assert(projectPath.length > 0, 'Panel cache belongs to a project');
      store.set(projectPath, { value });
    },
    read: (key, source) =>
      store
        .read(
          key,
          Effect.map(source, (value) => ({ value })),
        )
        .pipe(Effect.map((kept) => kept.value)),
    stale: store.stale,
  };
}
