// Gives memory back when the server has gone quiet.
//
// Why: opening a project is a burst of work (the compiler, the parsers, every scan), and the runtime collects what
// the burst left only when it next needs room, which an idle server never does. Measured with a project open and
// untouched, the same server held between 169 and 260 MB from run to run while 56 to 75 MB of its heap was in use
// (docs/plans/thin-client.md, "Measured results"): the rest was what nobody had asked to be collected. So once nothing
// has been sent to a page for a while, a full collection is asked for, and a second one shortly after for what the
// first one's finalizers let go. It runs once per quiet spell: the next message arms it again.
//
// A collection frees only what nothing refers to, so it changes no behaviour; its cost is one pause of the idle
// server, of some tens of milliseconds for a heap of this size.
import v8 from 'node:v8';
import vm from 'node:vm';

export const IDLE_RELEASE_LIMITS = {
  /** How long the server sends nothing before it is taken to be idle: past the bursts that follow a person's action. */
  quietMs: 20_000,
  /** Between the two collections of one quiet spell. */
  secondCollectionMs: 2_000,
} as const;

export interface IdleRelease {
  /** Something was sent to a page: the server is in use. */
  readonly touch: () => void;
  readonly stop: () => void;
}

export interface IdleReleaseParts {
  readonly collect: () => void;
  readonly now: () => number;
  /** A timer that does not keep the process alive; the returned function cancels it. */
  readonly after: (delayMs: number, action: () => void) => () => void;
}

export function createIdleRelease(parts: IdleReleaseParts): IdleRelease {
  let lastTouchedAt = parts.now();
  let cancel: (() => void) | undefined = undefined;

  const collectAgain = (): void => {
    cancel = undefined;
    // Only while still quiet: a server back at work collects for itself.
    if (parts.now() - lastTouchedAt >= IDLE_RELEASE_LIMITS.quietMs) {
      parts.collect();
    }
  };
  // The timer came due: collect when the quiet has lasted, and wait out the rest of it when a message came since.
  // Each further wait is shorter than a quiet spell and needs a new message to happen at all, so the timers end
  // when the messages do.
  const due = (): void => {
    const quietForMs = parts.now() - lastTouchedAt;
    if (quietForMs < IDLE_RELEASE_LIMITS.quietMs) {
      cancel = parts.after(IDLE_RELEASE_LIMITS.quietMs - quietForMs, due);
      return;
    }
    parts.collect();
    cancel = parts.after(IDLE_RELEASE_LIMITS.secondCollectionMs, collectAgain);
  };

  return {
    touch: () => {
      lastTouchedAt = parts.now();
      // One timer at a time: a touch while one is set only moves the time it measures from.
      if (cancel === undefined) {
        cancel = parts.after(IDLE_RELEASE_LIMITS.quietMs, due);
      }
    },
    stop: () => {
      cancel?.();
      cancel = undefined;
    },
  };
}

/**
 * The runtime's own full collection, or undefined where it cannot be reached. V8 exposes it as a global function only
 * when asked to; asking at run time, and reading the function from a new context, leaves the server's own globals as
 * they were.
 */
export function runtimeCollection(): (() => void) | undefined {
  try {
    v8.setFlagsFromString('--expose-gc');
    const collect: unknown = vm.runInNewContext('gc');
    return typeof collect === 'function' ? () => void Reflect.apply(collect, undefined, []) : undefined;
  } catch {
    return undefined;
  }
}

/** The idle release of a running server: the real clock, timers that do not hold the process, the runtime's collector. */
export function startIdleRelease(): IdleRelease | undefined {
  const collect = runtimeCollection();
  if (collect === undefined) {
    return undefined;
  }
  return createIdleRelease({
    collect,
    now: () => performance.now(),
    after: (delayMs, action) => {
      const timer = setTimeout(action, delayMs);
      timer.unref();
      return () => clearTimeout(timer);
    },
  });
}
