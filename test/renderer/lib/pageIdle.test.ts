// Goal: the page rests only after it has been left untouched for the stated time (sooner out of sight), wakes at the
// first touch, is not woken by news nobody can see, and a poll gated on it asks nothing while it rests and once on waking.
// Method: the module, bundled through the renderer's bundler (test/helpers/rendererModule.ts), in Node. The state
// machine runs on a clock the suite turns by hand; the page's own watch runs on Vitest's timers over a window of the
// suite's making. No wait is a pause: time moves only when a test moves it.
import assert from 'node:assert/strict';
import { onTestFinished, test, vi } from 'vite-plus/test';
import type * as PageIdleModule from '../../../src/lib/pageIdle.ts';
import loadRenderer from '../../helpers/rendererModule.ts';

function isPageIdle(value: unknown): value is typeof PageIdleModule {
  return typeof value === 'object' && value !== null && 'createPageIdle' in value && 'startPageIdle' in value && 'everyWhileAwake' in value;
}
const loaded = loadRenderer('src/lib/pageIdle.ts');
assert.ok(isPageIdle(loaded), 'pageIdle exports what this test calls');
const { createPageIdle, startPageIdle, pageRest, everyWhileAwake, wakePageForNews, wakePage, markAway, whenPageIsBack, PAGE_IDLE_LIMITS } = loaded;

const { untouchedMs, hiddenMs } = PAGE_IDLE_LIMITS;

const LIMITS = {
  /** Far more timers than one step of any test here runs: the idle watch keeps one at a time. */
  turnsPerStepMax: 1_000,
} as const satisfies Record<string, number>;

/** A clock and its timers, turned by the test: `advance` runs every timer due within the step, in order. */
function handClock() {
  let nowMs = 0;
  let nextId = 0;
  let hidden = false;
  const timers = new Map<number, { readonly atMs: number; readonly callback: () => void }>();
  return {
    environment: {
      hidden: () => hidden,
      now: () => nowMs,
      after: (delayMs: number, callback: () => void) => {
        nextId += 1;
        timers.set(nextId, { atMs: nowMs + delayMs, callback });
        return nextId;
      },
      cancel: (timer: unknown) => {
        timers.delete(Number(timer));
      },
    },
    waiting: () => timers.size,
    setHidden: (next: boolean) => {
      hidden = next;
    },
    advance: (stepMs: number) => {
      const endMs = nowMs + stepMs;
      const dueWithinStep = () => [...timers].filter(([, timer]) => timer.atMs <= endMs).sort((first, second) => first[1].atMs - second[1].atMs)[0];
      // Each turn removes the timer it runs, and a timer set for after the step is left for a later one; a machine
      // that set a timer for now on every turn would be a fault, and the count says so.
      let turns = 0;
      for (let due = dueWithinStep(); due !== undefined && turns < LIMITS.turnsPerStepMax; due = dueWithinStep()) {
        turns += 1;
        timers.delete(due[0]);
        nowMs = due[1].atMs;
        due[1].callback();
      }
      assert.ok(turns < LIMITS.turnsPerStepMax, 'the timers of one step end');
      nowMs = endMs;
    },
  };
}

test('a page left untouched rests after the stated time, and says so once', () => {
  const clock = handClock();
  const idle = createPageIdle(clock.environment);
  let told = 0;
  idle.subscribe(() => {
    told += 1;
  });
  clock.advance(untouchedMs - 1);
  assert.equal(idle.state(), 'awake');
  clock.advance(1);
  assert.equal(idle.state(), 'resting');
  assert.equal(told, 1);
  clock.advance(untouchedMs * 3);
  assert.equal(told, 1, 'resting is said once, however long it lasts');
  assert.equal(clock.waiting(), 0, 'a resting page waits for nothing');
});

test('every touch starts the wait again, with one timer however many touches there are', () => {
  const clock = handClock();
  const idle = createPageIdle(clock.environment);
  // A pointer crossing the window: a touch every 10 ms for 30 seconds.
  for (let step = 0; step < 3_000; step += 1) {
    clock.advance(10);
    idle.touch();
    assert.ok(clock.waiting() <= 1);
  }
  clock.advance(untouchedMs - 1);
  assert.equal(idle.state(), 'awake', 'the wait counts from the last touch, not the first');
  clock.advance(1);
  assert.equal(idle.state(), 'resting');
});

test('a touch wakes a resting page at once, and it rests again only after the whole time', () => {
  const clock = handClock();
  const idle = createPageIdle(clock.environment);
  const seen: string[] = [];
  idle.subscribe(() => seen.push(idle.state()));
  clock.advance(untouchedMs);
  idle.touch();
  assert.equal(idle.state(), 'awake');
  clock.advance(untouchedMs - 1);
  assert.equal(idle.state(), 'awake');
  clock.advance(1);
  assert.deepEqual(seen, ['resting', 'awake', 'resting']);
});

test('a window out of sight rests sooner, and coming back into sight wakes it', () => {
  const clock = handClock();
  const idle = createPageIdle(clock.environment);
  clock.advance(1_000);
  idle.touch();
  clock.setHidden(true);
  idle.visibilityChanged();
  clock.advance(hiddenMs - 1);
  assert.equal(idle.state(), 'awake', 'counted from the moment it went out of sight');
  clock.advance(1);
  assert.equal(idle.state(), 'resting');
  clock.setHidden(false);
  idle.visibilityChanged();
  assert.equal(idle.state(), 'awake');
  clock.advance(untouchedMs - 1);
  assert.equal(idle.state(), 'awake', 'back in sight, the ordinary time counts');
  clock.advance(1);
  assert.equal(idle.state(), 'resting');
});

test('news wakes a page somebody can see, and not one out of sight', () => {
  const clock = handClock();
  const idle = createPageIdle(clock.environment);
  clock.advance(untouchedMs);
  idle.news();
  assert.equal(idle.state(), 'awake', 'a file saved elsewhere is shown on the canvas beside it');
  clock.setHidden(true);
  idle.visibilityChanged();
  clock.advance(hiddenMs);
  assert.equal(idle.state(), 'resting');
  idle.news();
  assert.equal(idle.state(), 'resting', 'nobody would see it');
  clock.setHidden(false);
  idle.visibilityChanged();
  assert.equal(idle.state(), 'awake', 'and it is shown when the window is back');
});

test('a stopped watch never rests', () => {
  const clock = handClock();
  const idle = createPageIdle(clock.environment);
  idle.stop();
  clock.advance(untouchedMs * 2);
  assert.equal(idle.state(), 'awake');
  assert.equal(clock.waiting(), 0);
});

/** A window of the suite's own: events and a visibility it sets. */
function standInWindow() {
  const page: { visibilityState: DocumentVisibilityState } = { visibilityState: 'visible' };
  const documentEvents = new EventTarget();
  const windowEvents = new EventTarget();
  return {
    window: {
      addEventListener: windowEvents.addEventListener.bind(windowEvents),
      removeEventListener: windowEvents.removeEventListener.bind(windowEvents),
      document: {
        get visibilityState() {
          return page.visibilityState;
        },
        addEventListener: documentEvents.addEventListener.bind(documentEvents),
        removeEventListener: documentEvents.removeEventListener.bind(documentEvents),
      },
    },
    input: (type: string) => windowEvents.dispatchEvent(new Event(type)),
    message: (data: unknown) => windowEvents.dispatchEvent(new MessageEvent('message', { data })),
    setVisibility: (next: DocumentVisibilityState) => {
      page.visibilityState = next;
      documentEvents.dispatchEvent(new Event('visibilitychange'));
    },
  };
}

test("the page's own watch hears input, a frame's report of use and the window's visibility", () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  assert.equal(pageRest(), 'awake', 'nothing watches before the start');
  const stand = standInWindow();
  const stop = startPageIdle(stand.window);
  onTestFinished(stop);

  vi.advanceTimersByTime(untouchedMs);
  assert.equal(pageRest(), 'resting');
  stand.input('pointermove');
  assert.equal(pageRest(), 'awake', 'the first pointer move wakes it');

  vi.advanceTimersByTime(untouchedMs);
  stand.message({ type: 'avb:query-result' });
  assert.equal(pageRest(), 'resting', "a frame's answer to a poll is nobody using it");
  stand.message({ type: 'avb:activity' });
  assert.equal(pageRest(), 'awake', 'a pointer moving over the canvas is a person using the page');

  vi.advanceTimersByTime(untouchedMs);
  stand.input('keydown');
  assert.equal(pageRest(), 'awake');

  stand.setVisibility('hidden');
  vi.advanceTimersByTime(hiddenMs);
  assert.equal(pageRest(), 'resting');
  wakePageForNews();
  assert.equal(pageRest(), 'resting');
  stand.setVisibility('visible');
  assert.equal(pageRest(), 'awake');

  vi.advanceTimersByTime(untouchedMs);
  wakePageForNews();
  assert.equal(pageRest(), 'awake');

  stop();
  vi.advanceTimersByTime(untouchedMs * 2);
  assert.equal(pageRest(), 'awake', 'a stopped watch is awake');
  stand.input('pointermove');
});

test('a poll gated on the page asks nothing while it rests, and once as it wakes', () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const stand = standInWindow();
  const stopWatch = startPageIdle(stand.window);
  onTestFinished(stopWatch);
  let asked = 0;
  const stopPoll = everyWhileAwake(15_000, () => {
    asked += 1;
  });
  vi.advanceTimersByTime(30_000);
  assert.equal(asked, 2, 'awake: every period');
  vi.advanceTimersByTime(untouchedMs - 30_000);
  assert.equal(pageRest(), 'resting');
  const whileAwake = asked;
  vi.advanceTimersByTime(600_000);
  assert.equal(asked, whileAwake, 'ten minutes of rest ask nothing');
  stand.input('pointerdown');
  assert.equal(asked, whileAwake + 1, 'the turn missed is taken as the person comes back, once');
  vi.advanceTimersByTime(15_000);
  assert.equal(asked, whileAwake + 2);
  stopPoll();
  vi.advanceTimersByTime(60_000);
  assert.equal(asked, whileAwake + 2, 'a stopped poll is over');
});

test('a request wakes a page out of sight, and waits until what was let go is back, or for the stated time', async () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const stand = standInWindow();
  const stop = startPageIdle(stand.window);
  onTestFinished(stop);
  stand.setVisibility('hidden');
  vi.advanceTimersByTime(hiddenMs);
  assert.equal(pageRest(), 'resting');
  stand.input('click');
  assert.equal(pageRest(), 'awake', 'a click a script made is use too');
  vi.advanceTimersByTime(hiddenMs);
  wakePage();
  assert.equal(pageRest(), 'awake', 'a request is answered in sight or not');

  const back = markAway();
  let answered = 0;
  const first = whenPageIsBack().then(() => {
    answered += 1;
  });
  await vi.advanceTimersByTimeAsync(1_000);
  assert.equal(answered, 0, 'nothing is answered while the canvas is away');
  back();
  await first;
  assert.equal(answered, 1);

  const stuck = markAway();
  onTestFinished(stuck);
  const second = whenPageIsBack();
  await vi.advanceTimersByTimeAsync(PAGE_IDLE_LIMITS.returnMsMax);
  await second;
});
