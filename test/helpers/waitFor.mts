// Bounded waits on observable state, for tests that drive a real or simulated UI.
//
// Why: a fixed sleep after an action guesses how long a slow, hidden-window CI
// runner takes to paint, tokenize, animate or deliver input, and every guess is
// wrong on some runner. These helpers poll the state the test is about instead,
// at a fixed interval and for a stated number of polls, so a fast machine moves
// on at once, a slow one gets the time it needs, and a real failure still ends
// with a message naming what was awaited and the last state observed.
//
// `read` may be synchronous (a jsdom query) or asynchronous (an Electron
// `executeJavaScript` round trip); `until` decides whether the observed value is
// the awaited state. Neither runs more than `pollCountMax` times.

/** What a wait reads, what it waits for, and its bound. */
export interface WaitOptions<T> {
  readonly what: string;
  readonly read: () => T | Promise<T>;
  readonly until: (value: T) => boolean;
  readonly pollCountMax?: number;
  readonly pollIntervalMs?: number;
}

/** The last value observed, and whether `until` held for it within the polls. */
export interface PollOutcome<T> {
  readonly kind: 'reached' | 'timedOut';
  readonly value: T;
  readonly pollCount: number;
}

/** A wait that must also stay put: how many equal polls count as steady, and the clock (a parameter, for a test). */
export interface SteadyOptions<T> extends WaitOptions<T> {
  readonly steadyPollCount?: number;
  readonly now?: () => number;
}

export const WAIT_LIMITS = Object.freeze({
  // 50 ms keeps the wait responsive without spinning a contended CPU.
  pollIntervalMs: 50,
  // 200 polls of 50 ms is ten seconds: an order of magnitude past the slowest
  // runner seen for any single UI transition, well inside every test's timeout.
  pollCountMax: 200,
  // Six equal polls (~300 ms) of nothing changing: longer than any one follow-up task the
  // panels queue after a commit, shorter than the fixed 900 ms pauses this replaces.
  steadyPollCount: 6,
});

// A page expression for Electron probes (`executeJavaScript(MOTION_SETTLED_EXPRESSION)`): true
// once no popup is in its opening phase and no finite CSS animation or transition is still
// running. Popups scale open (popup.css), so a size read mid-motion is a few percent short on
// a slow runner. Infinite animations (spinners, skeletons) are ignored, or it would never hold.
export const MOTION_SETTLED_EXPRESSION = `(document.querySelector('[data-popup-phase="opening"]') === null &&
  document.getAnimations().every((animation) => animation.playState !== 'running' || animation.effect === null || animation.effect.getTiming().iterations === Infinity))`;

// A page expression for Electron probes: resolves once the page has drawn two more frames, so a read after it sees what the
// last commit laid out. A window can go hundreds of milliseconds without a frame on a loaded machine, and every poll in
// that gap reads the same half-finished layout: equal values then prove only that nothing was drawn, not that it settled.
export const FRAMES_DRAWN_EXPRESSION = 'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))';

const pause = (durationMs: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, durationMs));

export const describeObserved = (value: unknown): string => {
  try {
    // JSON.stringify is typed as returning a string, but gives undefined for a function, a symbol or undefined.
    const text: string | undefined = JSON.stringify(value);
    return text === undefined ? String(value) : text.slice(0, 2000);
  } catch (error: unknown) {
    return `<unserializable: ${String(error)}>`;
  }
};

function assertWaitOptions<T>(options: WaitOptions<T>): { readonly pollCountMax: number; readonly pollIntervalMs: number } {
  // A JavaScript caller (a probe's generated code) can still pass anything; the checks stay for it.
  const given: unknown = options;
  if (typeof given !== 'object' || given === null) {
    throw new Error('Assertion failed: waitFor takes an options object');
  }
  const what: unknown = options.what;
  if (typeof what !== 'string' || what.length === 0) {
    throw new Error('Assertion failed: waitFor needs `what`, the state it waits for, for its failure message');
  }
  const read: unknown = options.read;
  if (typeof read !== 'function') {
    throw new Error(`Assertion failed: waitFor(${options.what}) needs a \`read\` function`);
  }
  const until: unknown = options.until;
  if (typeof until !== 'function') {
    throw new Error(`Assertion failed: waitFor(${options.what}) needs an \`until\` predicate`);
  }
  const pollCountMax = options.pollCountMax ?? WAIT_LIMITS.pollCountMax;
  if (!Number.isSafeInteger(pollCountMax) || pollCountMax < 1) {
    throw new Error(`Assertion failed: waitFor(${options.what}) pollCountMax must be a positive integer`);
  }
  const pollIntervalMs = options.pollIntervalMs ?? WAIT_LIMITS.pollIntervalMs;
  if (!Number.isSafeInteger(pollIntervalMs) || pollIntervalMs < 1) {
    throw new Error(`Assertion failed: waitFor(${options.what}) pollIntervalMs must be a positive integer`);
  }
  return { pollCountMax, pollIntervalMs };
}

/**
 * Polls `read` until `until(value)` holds, at most `pollCountMax` times.
 * Returns `{ kind: 'reached', value, pollCount }` or `{ kind: 'timedOut', value, pollCount }`,
 * the value being the last one observed either way, so a caller that collects
 * failures can report it instead of stopping at the first.
 */
export async function pollUntil<T>(options: WaitOptions<T>): Promise<PollOutcome<T>> {
  const { pollCountMax, pollIntervalMs } = assertWaitOptions(options);
  let value = await options.read();
  let pollCount = 1;
  while (pollCount < pollCountMax) {
    if (options.until(value)) {
      return { kind: 'reached', value, pollCount };
    }
    await pause(pollIntervalMs);
    value = await options.read();
    pollCount += 1;
  }
  if (options.until(value)) {
    return { kind: 'reached', value, pollCount };
  }
  return { kind: 'timedOut', value, pollCount };
}

/**
 * Polls like `pollUntil` and returns the value once `until` holds; otherwise
 * throws, naming `what` was awaited, the bound, and the last observed value.
 */
export async function waitFor<T>(options: WaitOptions<T>): Promise<T> {
  const outcome = await pollUntil(options);
  switch (outcome.kind) {
    case 'reached':
      return outcome.value;
    case 'timedOut': {
      const { pollIntervalMs } = assertWaitOptions(options);
      const waitedMs = outcome.pollCount * pollIntervalMs;
      throw new Error(
        `waitFor: ${options.what} did not hold after ${outcome.pollCount} polls (~${waitedMs} ms); last observed: ${describeObserved(outcome.value)}`,
      );
    }
    default:
      throw new Error(`Assertion failed: unknown poll outcome ${describeObserved(outcome)}`);
  }
}

/**
 * Waits for a state to hold AND stay put: polls `read` until `until(value)` holds with the same
 * serialized value for the steady span, then returns that value. The span is `steadyPollCount`
 * polls, or the time those polls take on a fast machine ((steadyPollCount - 1) x pollIntervalMs),
 * over at least two equal polls, whichever comes first.
 * For "the panel went quiet" after an action whose follow-up writes arrive in later tasks (a
 * queued save, a rescan): a fixed pause guesses how long they take; this waits until they have
 * stopped changing anything the test can see, and throws at the bound, naming `what`, if they
 * never do. A late change resets the span, so a value that lands and is then overwritten is
 * never mistaken for the final one.
 * Why time as well as polls: on a loaded runner one `executeJavaScript` read can take hundreds of
 * milliseconds, so six polls stretched past two seconds and a state that is meant to last a second
 * or two (a reveal band) came and went before it was counted steady (macOS CI, runs 47029225106
 * and 47035380798). Quiet is a span of time; the poll count only stands for it on a fast machine.
 * `now` is the clock, a parameter so the slow runner can be simulated.
 */
export async function waitForSteady<T>(options: SteadyOptions<T>): Promise<T> {
  const steadyPollCount = options.steadyPollCount ?? WAIT_LIMITS.steadyPollCount;
  if (!Number.isSafeInteger(steadyPollCount) || steadyPollCount < 2) {
    throw new Error(`Assertion failed: waitForSteady(${options.what}) steadyPollCount must be an integer of at least 2`);
  }
  const now = options.now ?? Date.now;
  const clock: unknown = now;
  if (typeof clock !== 'function') {
    throw new Error(`Assertion failed: waitForSteady(${options.what}) \`now\` must be a clock function`);
  }
  const { pollIntervalMs } = assertWaitOptions(options);
  const steadyMs = (steadyPollCount - 1) * pollIntervalMs;
  let previous: string | undefined;
  let steady = 0;
  let steadySinceMs = 0;
  const outcome = await pollUntil({
    ...options,
    until: (value) => {
      const text = describeObserved(value);
      const holds = options.until(value);
      if (holds && text === previous) {
        steady += 1;
      } else {
        steady = holds ? 1 : 0;
        steadySinceMs = now();
      }
      previous = text;
      if (steady >= steadyPollCount) {
        return true;
      }
      if (steady >= 2) {
        return now() - steadySinceMs >= steadyMs;
      }
      return false;
    },
  });
  if (outcome.kind === 'reached') {
    return outcome.value;
  }
  throw new Error(
    `waitForSteady: ${options.what} did not hold steady for ${steadyPollCount} polls within ${outcome.pollCount} polls (~${outcome.pollCount * pollIntervalMs} ms); last observed: ${describeObserved(outcome.value)}`,
  );
}

// The default export is the whole module as one object, as a suite that writes `waits.waitFor` reads it.
const waits = { FRAMES_DRAWN_EXPRESSION, MOTION_SETTLED_EXPRESSION, WAIT_LIMITS, describeObserved, pollUntil, waitFor, waitForSteady };
export default waits;
