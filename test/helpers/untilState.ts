// A wait on state with no time budget of its own: it ends when the state holds, or with the test.
//
// Why: a count of polls or a deadline is a guess about how fast the machine is, and a loaded machine proves it wrong on
// code that works. The test's own timeout already bounds a state that never comes. `waitFor.mts` stays for waits that
// must report the last value seen within a bound.

import { onTestFinished } from 'vite-plus/test';

export interface UntilState<T> {
  readonly what: string;
  readonly read: () => T;
  readonly until: (value: T) => boolean;
  /**
   * `turn` looks again after one turn of the event loop, which mocked timers do not touch; `interval` leaves the
   * processor alone between looks, for a read that costs something.
   */
  readonly every: 'turn' | 'interval';
}

const INTERVAL_MS = 50;

/** Call from a test's body, not from one of its hooks: it asks to be told when the test ends. */
export async function untilState<T>({ what, read, until, every }: UntilState<T>): Promise<T> {
  const test = { ended: false, waiting: true };
  onTestFinished(() => {
    if (test.waiting) {
      console.error(`the test ended while it still waited for ${what}`);
    }
    test.ended = true;
  });
  // Taken before the test can mock the timers again, and bounded by the test: its end stops the looking.
  const pause = (): Promise<void> => new Promise((resolve) => (every === 'turn' ? setImmediate(resolve) : setTimeout(resolve, INTERVAL_MS)));
  let value = read();
  while (!until(value)) {
    if (test.ended) {
      throw new Error(`the test ended while it still waited for ${what}`);
    }
    await pause();
    value = read();
  }
  test.waiting = false;
  return value;
}
