// The page's idle time for a browser suite, without the wait: a clock the suite turns, and what the canvas looks like
// let go and back (src/lib/pageIdle.ts, src/features/preview/canvasRelease.ts).
import { CANVAS } from './editorInBrowser.ts';

/**
 * The suite's clock. A timer of four seconds or more is also kept in a table, and `suiteAdvance` adds to what
 * `Date.now` answers and runs the kept timers that are due by the new time: what a wait of that long does, without
 * the wait. Shorter timers are the browser's own.
 */
export const CLOCK = `(() => {
  let aheadMs = 0;
  const realNow = Date.now.bind(Date);
  const realSet = window.setTimeout.bind(window);
  const realClear = window.clearTimeout.bind(window);
  const long = new Map();
  Date.now = () => realNow() + aheadMs;
  window.setTimeout = (callback, delayMs, ...rest) => {
    if (typeof callback !== 'function' || !(delayMs >= 4000)) {
      return realSet(callback, delayMs, ...rest);
    }
    const id = realSet(() => { long.delete(id); callback(...rest); }, delayMs);
    long.set(id, { run: () => callback(...rest), dueMs: Date.now() + delayMs });
    return id;
  };
  window.clearTimeout = (id) => { long.delete(id); realClear(id); };
  window.suiteAdvance = (ms) => {
    aheadMs += ms;
    for (const [id, timer] of [...long]) {
      if (timer.dueMs <= Date.now()) {
        long.delete(id);
        realClear(id);
        timer.run();
      }
    }
    return true;
  };
})();`;

/** Longer than the page's idle time (src/lib/pageIdle.ts, PAGE_IDLE_LIMITS.untouchedMs). */
export const PAST_IDLE_MS = 41_000;

export const STILL = `document.querySelector('img.canvas-still')`;
/** The page is let go: no frame, and its picture in its place. */
export const RELEASED = `${CANVAS} === null && ${STILL}?.dataset.canvasStill === 'released'`;
/** The page is on show again: its frame is visible and nothing covers it. */
export const LIVE_AGAIN = `${STILL} === null && ${CANVAS} !== null && getComputedStyle(${CANVAS}).visibility === 'visible' && document.querySelector('.canvas-press-catcher') === null`;
