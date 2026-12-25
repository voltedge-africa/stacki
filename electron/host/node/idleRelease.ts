// Gives memory back when the server has gone quiet.
//
// Why: opening a project is a burst of work (the compiler, the parsers, every scan), and the runtime collects what
// the burst left only when it next needs room, which an idle server never does. Measured with a project open and
// untouched, the same server held between 169 and 260 MB from run to run while 56 to 75 MB of its heap was in use
// (docs/plans/thin-client.md, "Measured results"): the rest was what nobody had asked to be collected. So once nothing
// has been sent to a page for a while, a full collection is asked for, and a second one shortly after for what the
// first one's finalizers let go. It runs once per quiet spell: the next message arms it again.
//
// A server at work is rarely quiet that long, and a burst's leavings stay resident through the work that follows: 50
// to 90 MB across a session that opens sites and panels. So a shorter quiet is enough where the heap has grown much
// since it was last collected, no more often than every half minute.
//
// A collection frees only what nothing refers to, so it changes no behaviour; its cost is one pause of the quiet
// server, of some tens of milliseconds (about a hundred at most) for a heap of this size.
import v8 from 'node:v8';
import vm from 'node:vm';

export const IDLE_RELEASE_LIMITS = {
  /** How long the server sends nothing before it is taken to be idle: past the bursts that follow a person's action. */
  quietMs: 20_000,
  /** Between the two collections of one quiet spell. */
  secondCollectionMs: 2_000,
  /** How quiet a burst's end is, when the heap has grown by `burstGrowthBytes` since the last collection. */
  burstQuietMs: 1_500,
  burstGrowthBytes: 32 * 1024 * 1024,
  /** The least time between two collections made on a burst's growth. */
  burstIntervalMs: 30_000,
} as const;

export interface IdleRelease {
  /** Something was sent to a page: the server is in use. */
  readonly touch: () => void;
  readonly stop: () => void;
}

export interface IdleReleaseParts {
  readonly collect: () => void;
  readonly now: () => number;
  /** What the runtime's heap and its buffers hold now. */
  readonly heapBytes: () => number;
  /** A timer that does not keep the process alive; the returned function cancels it. */
  readonly after: (delayMs: number, action: () => void) => () => void;
}

export function createIdleRelease(parts: IdleReleaseParts): IdleRelease {
  let lastTouchedAt = parts.now();
  let collectedAt = Number.NEGATIVE_INFINITY;
  let heapBytesCollected = parts.heapBytes();
  let timed: { readonly at: number; readonly cancel: () => void } | undefined = undefined;

  const arm = (delayMs: number, action: () => void): void => {
    timed?.cancel();
    timed = { at: parts.now() + delayMs, cancel: parts.after(delayMs, action) };
  };
  const collect = (): void => {
    parts.collect();
    collectedAt = parts.now();
    heapBytesCollected = parts.heapBytes();
  };
  const burstIsDue = (): boolean =>
    parts.heapBytes() - heapBytesCollected >= IDLE_RELEASE_LIMITS.burstGrowthBytes && parts.now() - collectedAt >= IDLE_RELEASE_LIMITS.burstIntervalMs;

  const collectAgain = (): void => {
    timed = undefined;
    // Only while still quiet: a server back at work collects for itself.
    if (parts.now() - lastTouchedAt >= IDLE_RELEASE_LIMITS.quietMs) {
      collect();
    }
  };
  // The timer came due: collect when the quiet has lasted, and wait out the rest of it when a message came since or
  // only the shorter quiet has passed. Each further wait is shorter than a quiet spell, and every spell ends in the
  // second collection, so the timers end when the messages do.
  const due = (): void => {
    timed = undefined;
    const quietForMs = parts.now() - lastTouchedAt;
    if (quietForMs >= IDLE_RELEASE_LIMITS.quietMs) {
      collect();
      arm(IDLE_RELEASE_LIMITS.secondCollectionMs, collectAgain);
      return;
    }
    if (quietForMs < IDLE_RELEASE_LIMITS.burstQuietMs) {
      arm(IDLE_RELEASE_LIMITS.burstQuietMs - quietForMs, due);
      return;
    }
    if (burstIsDue()) {
      collect();
    }
    arm(IDLE_RELEASE_LIMITS.quietMs - quietForMs, due);
  };

  return {
    touch: () => {
      lastTouchedAt = parts.now();
      // One timer at a time: a touch while one is soon due only moves the time it measures from.
      if (timed === undefined || timed.at - lastTouchedAt > IDLE_RELEASE_LIMITS.burstQuietMs) {
        arm(IDLE_RELEASE_LIMITS.burstQuietMs, due);
      }
    },
    stop: () => {
      timed?.cancel();
      timed = undefined;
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
    // Said in the server's log, so a memory figure read from outside can be told from one read before any release.
    collect: () => {
      collect();
      console.log(`Memory released: ${Math.round(process.memoryUsage().heapUsed / 1024 / 1024)} MB of heap in use`);
    },
    now: () => performance.now(),
    heapBytes: () => {
      const { heapUsed, external } = process.memoryUsage();
      return heapUsed + external;
    },
    after: (delayMs, action) => {
      const timer = setTimeout(action, delayMs);
      timer.unref();
      return () => clearTimeout(timer);
    },
  });
}
