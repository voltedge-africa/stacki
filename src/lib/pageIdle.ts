// Whether a person is using the page, so that what the page holds only for interaction can be let go while they are
// not (openspec resource-budget 4.6; docs/plans/thin-client.md, "The page's side").
//
//   awake     a person touched the page lately, or something happened that the page has to show;
//   resting   nobody has for PAGE_IDLE_LIMITS.untouchedMs, or the window has been out of sight for hiddenMs.
//
// A request is not rest either: a page change, a folder handed over, a question from the server, a picture or a canvas
// call an app asks for. Those wake the page (`wakePage`, in sight or not), and what needs the canvas waits for it to
// be back (`whenPageIsBack`).
//
// What rests is each part's own business: the canvas shows a still picture of itself and unloads its page
// (src/features/preview/canvasRelease.ts), the palette drops its live previews, the polls that ask the server and the
// canvas "anything new?" stop asking (`everyWhileAwake`). A part lets go only of what it can bring back exactly; this
// module only says when.
//
// A window that is in sight but not the one typed into counts as untouched, not as hidden: a person watches the canvas
// beside their code editor, and every file they save wakes the page (`wakePageForNews`, called for the server's events
// that change what the canvas shows). A touch inside a frame never reaches this document, so frames report theirs
// (shared/properties/pageActivity.ts).
//
// The state is a union, the wait is one timer this module owns, and the clock is injected, so the schedule is tested
// with a clock the suite turns. Nothing starts until `startPageIdle` is called: a host that never calls it (Studio)
// is always awake.
import { useSyncExternalStore } from 'react';
import { assert } from '../../shared/core/assert';
import { isPageActivity } from '../../shared/properties/pageActivity';

export const PAGE_IDLE_LIMITS = {
  /**
   * How long the page is left untouched before it rests. The owner's idle limit is read after 60 seconds untouched
   * (openspec resource-budget, D2), and what resting lets go has to be gone by then: drawing the canvas's still
   * picture takes up to 2 seconds on the reference site, and the engine's collector and allocator hand the memory back
   * over the 10 to 15 seconds that follow (measured on WebKitGTK 2.52). So the page rests at 40 seconds.
   */
  untouchedMs: 40_000,
  /** The same for a window nobody can see (minimised, another workspace): there is no canvas to watch. */
  hiddenMs: 5_000,
  /** The longest a request waits for what was let go to come back; past it, the request is answered with what there is. */
  returnMsMax: 15_000,
} as const satisfies Record<string, number>;

export type PageRest = 'awake' | 'resting';

export type PageIdleTimer = ReturnType<typeof setTimeout> | number;

export interface PageIdleEnvironment {
  /** Whether the window is out of sight now. */
  readonly hidden: () => boolean;
  readonly now: () => number;
  /** Runs `callback` once, `delayMs` from now. */
  readonly after: (delayMs: number, callback: () => void) => PageIdleTimer;
  readonly cancel: (timer: PageIdleTimer) => void;
}

export interface PageIdle {
  /** A person's input: awake from now. */
  readonly touch: () => void;
  /**
   * Something happened that the page has to show (a file changed). Awake from now, unless the window is out of sight:
   * nobody would see it, and coming back into sight wakes the page anyway.
   */
  readonly news: () => void;
  /** The window went out of sight or came back. Coming back is a touch. */
  readonly visibilityChanged: () => void;
  readonly state: () => PageRest;
  /** Told at each change of state, never twice for the same one. */
  readonly subscribe: (listener: () => void) => () => void;
  /** Ends the wait; the state stays as it is. */
  readonly stop: () => void;
}

export function createPageIdle(environment: PageIdleEnvironment): PageIdle {
  let state: PageRest = 'awake';
  let touchedAtMs = environment.now();
  let timer: PageIdleTimer | undefined;
  const listeners = new Set<() => void>();

  const change = (next: PageRest): void => {
    if (state === next) {
      return;
    }
    state = next;
    // A copy: a listener may leave while it is told.
    for (const listener of [...listeners]) {
      listener();
    }
  };
  const limitMs = (): number => (environment.hidden() ? PAGE_IDLE_LIMITS.hiddenMs : PAGE_IDLE_LIMITS.untouchedMs);
  // One timer at a time. It ends: it is set only while awake, and when it runs it either rests or waits for exactly
  // what is left of the limit.
  const wait = (delayMs: number): void => {
    if (timer !== undefined) {
      environment.cancel(timer);
    }
    timer = environment.after(Math.max(0, delayMs), look);
  };
  function look(): void {
    timer = undefined;
    const quietMs = environment.now() - touchedAtMs;
    const leftMs = limitMs() - quietMs;
    if (leftMs <= 0) {
      change('resting');
    } else {
      wait(leftMs);
    }
  }
  wait(limitMs());

  // Called for every pointer move: while awake it only notes the time, and the timer finds out when it runs.
  const touch = (): void => {
    touchedAtMs = environment.now();
    if (state === 'resting') {
      wait(limitMs());
      change('awake');
    }
  };

  return {
    touch,
    news: () => {
      if (!environment.hidden()) {
        touch();
      }
    },
    visibilityChanged: () => {
      touchedAtMs = environment.now();
      if (environment.hidden()) {
        // Counted from the moment it went: a window hidden a second after a click still gets hiddenMs.
        if (state === 'awake') {
          wait(PAGE_IDLE_LIMITS.hiddenMs);
        }
        return;
      }
      wait(limitMs());
      change('awake');
    },
    state: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    stop: () => {
      if (timer !== undefined) {
        environment.cancel(timer);
        timer = undefined;
      }
    },
  };
}

// --- The page's own ---------------------------------------------------------------------------------------------

let page: PageIdle | undefined;
// Those who asked before the page's own was started, or after it was stopped: bounded by the page's subscribers.
const pageListeners = new Set<() => void>();
const tellPage = (): void => {
  for (const listener of [...pageListeners]) {
    listener();
  }
};

/** What a person's use of the page looks like from its window. Passive and in capture: nothing is taken from anyone. */
// Clicks and typed input that a script made count too: a person's assistive tool, or a driver, acts that way.
const INPUT_EVENTS = [
  'pointermove',
  'pointerdown',
  'pointerup',
  'mousemove',
  'click',
  'contextmenu',
  'keydown',
  'keyup',
  'input',
  'focusin',
  'wheel',
  'touchstart',
  'dragover',
  'drop',
] as const;

type Heard = (event: Event) => void;

/** What the watch needs of a window: its events, and whether it is in sight. A suite gives it one of its own making. */
export interface WatchedWindow {
  readonly addEventListener: (type: string, listener: Heard, options?: AddEventListenerOptions) => void;
  readonly removeEventListener: (type: string, listener: Heard, options?: EventListenerOptions) => void;
  readonly document: {
    readonly visibilityState: DocumentVisibilityState;
    readonly addEventListener: (type: string, listener: Heard) => void;
    readonly removeEventListener: (type: string, listener: Heard) => void;
  };
}

/** Starts watching `target` for use. Returns the stop; a second start while one runs is the same one. */
export function startPageIdle(target: WatchedWindow = window): () => void {
  if (page !== undefined) {
    return () => undefined;
  }
  const idle = createPageIdle({
    hidden: () => target.document.visibilityState === 'hidden',
    now: () => Date.now(),
    after: (delayMs, callback) => setTimeout(callback, delayMs),
    cancel: (timer) => clearTimeout(timer),
  });
  page = idle;
  const touch = (): void => idle.touch();
  const visibility = (): void => idle.visibilityChanged();
  // A frame's own word that a person is using it (the canvas, an app's panel): only a child's, and only that word.
  const heard = (event: Event): void => {
    const source: unknown = 'source' in event ? event.source : undefined;
    if (source !== target && 'data' in event && isPageActivity(event.data)) {
      idle.touch();
    }
  };
  for (const name of INPUT_EVENTS) {
    target.addEventListener(name, touch, { capture: true, passive: true });
  }
  target.addEventListener('focus', touch);
  target.addEventListener('message', heard);
  target.document.addEventListener('visibilitychange', visibility);
  const leave = idle.subscribe(tellPage);
  return () => {
    for (const name of INPUT_EVENTS) {
      target.removeEventListener(name, touch, { capture: true });
    }
    target.removeEventListener('focus', touch);
    target.removeEventListener('message', heard);
    target.document.removeEventListener('visibilitychange', visibility);
    leave();
    idle.stop();
    const wasResting = idle.state() === 'resting';
    page = undefined;
    if (wasResting) {
      tellPage();
    }
  };
}

/** Whether the page rests; `awake` where nothing watches (before the start, in Studio, in a suite without one). */
export function pageRest(): PageRest {
  return page?.state() ?? 'awake';
}

export function subscribePageRest(listener: () => void): () => void {
  pageListeners.add(listener);
  return () => {
    pageListeners.delete(listener);
  };
}

/** Something happened that the page has to show (a file changed, the server sent news): awake, if anyone can see it. */
export function wakePageForNews(): void {
  page?.news();
}

export function usePageRest(): PageRest {
  return useSyncExternalStore(subscribePageRest, pageRest, () => 'awake');
}

/**
 * Something was asked of the page, or there is a page to show: awake from now, in sight or not, because whoever asked
 * needs the answer whether or not a person can see it.
 */
export function wakePage(): void {
  page?.touch();
}

// What has been let go and is not back yet, and who waits for it: bounded by the parts on screen and requests in flight.
const away = new Set<symbol>();
const returnWaiters = new Set<() => void>();

/** A part says it let go of something a request may need. Returns what it calls once that is back, or gone for good. */
export function markAway(): () => void {
  const part = Symbol('away');
  away.add(part);
  return () => {
    away.delete(part);
    if (away.size === 0) {
      for (const done of [...returnWaiters]) {
        done();
      }
    }
  };
}

/** Wakes the page and resolves once everything let go is back, or after `returnMsMax`. */
export function whenPageIsBack(): Promise<void> {
  wakePage();
  if (away.size === 0) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      returnWaiters.delete(done);
      resolve();
    };
    const timer = setTimeout(done, PAGE_IDLE_LIMITS.returnMsMax);
    returnWaiters.add(done);
  });
}

/**
 * `callback` every `periodMs` while the page is awake, and once on waking when a turn was missed: for a poll that
 * asks the server or the canvas whether anything changed. A resting page asks nobody, so the server and the engine
 * can rest too; what the poll would have found is found as the person comes back. Returns the stop.
 */
export function everyWhileAwake(periodMs: number, callback: () => void): () => void {
  assert(periodMs > 0, 'everyWhileAwake: a period is positive');
  let missed = false;
  const timer = setInterval(() => {
    if (pageRest() === 'resting') {
      missed = true;
      return;
    }
    callback();
  }, periodMs);
  const leave = subscribePageRest(() => {
    if (missed && pageRest() === 'awake') {
      missed = false;
      callback();
    }
  });
  return () => {
    clearInterval(timer);
    leave();
  };
}
