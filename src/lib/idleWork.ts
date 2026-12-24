// Work nobody asked for yet, done only when nobody is waiting for anything: the one place that decides when that is.
//
// `requestIdleCallback` answers it on Chromium and Firefox. The system webview on Linux and macOS is WebKit, which has
// none, and the fallback everybody writes (`setTimeout(task, 0)`) is not a quiet moment at all: it runs right after the
// first paint, in front of the person's first click. So without it, quiet is looked for: a pause, then a message posted
// to ourselves. A renderer with nothing to do delivers the message at once; one that is busy delivers it late, and the
// wait starts again, up to a limit after which the work runs anyway (it must finish some day on a busy machine too).
//
// Speculative reads and chunk loads all go through one queue (`queueIdleWork`): one at a time, a quiet moment before
// each. Several passes that each waited on their own used to end their waits together and run back to back.
import { assert } from '../../shared/core/assert';

/** Longest a task waits for a quiet moment before it runs anyway. */
const IDLE_WAIT_MS_MAX = 2_000;
/** The pause before each look, without idle callbacks: long enough for a click's own work and its frame to be over. */
const QUIET_PAUSE_MS = 200;
/** A message to ourselves later than this means something else had the renderer: one frame at 60 Hz. */
const QUIET_DELAY_MS_MAX = 16;
/** How long unfinished work holds up the work behind it: a read a slow server never answers must not end the queue. */
const TURN_MS_MAX = 5_000;

/** Runs `task` once the renderer has a moment to spare. Returns a cancel; cancelling after the run does nothing. */
export function whenIdle(task: () => void): () => void {
  if (typeof requestIdleCallback === 'function') {
    const handle = requestIdleCallback(() => task(), { timeout: IDLE_WAIT_MS_MAX });
    return () => cancelIdleCallback(handle);
  }
  return whenQuiet(task);
}

// The wait on an engine without idle callbacks. Ends: each look costs QUIET_PAUSE_MS, and the deadline runs the task.
function whenQuiet(task: () => void): () => void {
  const deadline = performance.now() + IDLE_WAIT_MS_MAX;
  let pause: ReturnType<typeof setTimeout> | undefined;
  let channel: MessageChannel | undefined;
  const look = (): void => {
    const opened = new MessageChannel();
    channel = opened;
    const postedAt = performance.now();
    opened.port1.onmessage = () => {
      // An open port is kept alive with everything its handler holds, so each look closes its own.
      opened.port1.close();
      const now = performance.now();
      if (now - postedAt <= QUIET_DELAY_MS_MAX || now >= deadline) {
        task();
      } else {
        pause = setTimeout(look, QUIET_PAUSE_MS);
      }
    };
    opened.port2.postMessage(undefined);
  };
  pause = setTimeout(look, QUIET_PAUSE_MS);
  return () => {
    clearTimeout(pause);
    channel?.port1.close();
  };
}

/** The end of the queue: settles when the work queued last has had its turn. Never rejects. */
let turn: Promise<void> = Promise.resolve();

/**
 * Runs `work` after everything queued before it, at a quiet moment of its own. Returns a cancel, which drops work that
 * has not started. Speculative work reports nothing: whoever needs its result asks again, and says so if that fails.
 */
export function queueIdleWork(work: () => Promise<void>): () => void {
  let wanted = true;
  // Read through a function: the waits below give others the chance to change it.
  const isWanted = (): boolean => wanted;
  let endWait: (() => void) | undefined;
  turn = turn.then(async () => {
    if (!isWanted()) {
      return;
    }
    await new Promise<void>((resolve) => {
      const cancelWait = whenIdle(resolve);
      endWait = () => {
        cancelWait();
        resolve();
      };
    });
    if (isWanted()) {
      await withinTurn(work);
    }
  });
  return () => {
    wanted = false;
    endWait?.();
  };
}

// Settles when `work` does or its turn is over, whichever is first; work past its turn goes on by itself.
async function withinTurn(work: () => Promise<void>): Promise<void> {
  let limit: ReturnType<typeof setTimeout> | undefined;
  const over = new Promise<void>((resolve) => {
    limit = setTimeout(resolve, TURN_MS_MAX);
  });
  const done = work().catch((error: unknown) => {
    console.warn('Work done ahead of time failed', error);
  });
  await Promise.race([done, over]);
  assert(limit !== undefined, 'queueIdleWork: a turn has a limit');
  clearTimeout(limit);
}
