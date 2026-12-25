// Goal: the server asks for its memory to be collected once per quiet spell, after it has really been quiet, and
// never while it is at work.
// Method: the release itself on a clock and timers the test moves; the collector is a counter.

import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { createIdleRelease, IDLE_RELEASE_LIMITS, runtimeCollection } from '#dist/electron/host/node/idleRelease.js';

function harness() {
  let now = 0;
  let collections = 0;
  let timers: { readonly at: number; readonly action: () => void }[] = [];
  const release = createIdleRelease({
    collect: () => {
      collections += 1;
    },
    now: () => now,
    after: (delayMs, action) => {
      const timer = { at: now + delayMs, action };
      timers.push(timer);
      return () => {
        timers = timers.filter((each) => each !== timer);
      };
    },
  });
  /** Moves the clock, running each timer that comes due at its own time. */
  const advance = (durationMs: number): void => {
    const until = now + durationMs;
    for (let due = timers.find((timer) => timer.at <= until); due !== undefined; due = timers.find((timer) => timer.at <= until)) {
      const running = due;
      timers = timers.filter((each) => each !== running);
      now = Math.max(now, running.at);
      running.action();
    }
    now = until;
  };
  return { release, advance, collections: () => collections, pending: () => timers.length };
}

const { quietMs, secondCollectionMs } = IDLE_RELEASE_LIMITS;

test('a quiet spell is collected twice, and then left alone until the server works again', () => {
  const { release, advance, collections, pending } = harness();
  assert.equal(pending(), 0, 'nothing is timed before the server has done anything');
  release.touch();
  advance(quietMs - 1);
  assert.equal(collections(), 0, 'one millisecond before it has been quiet long enough');
  advance(1);
  assert.equal(collections(), 1);
  advance(secondCollectionMs);
  assert.equal(collections(), 2, 'what the first collection let go is collected too');
  advance(quietMs * 10);
  assert.equal(collections(), 2, 'an idle server is not collected over and over');
  assert.equal(pending(), 0);

  release.touch();
  advance(quietMs + secondCollectionMs);
  assert.equal(collections(), 4, 'the next quiet spell is collected again');
});

test('a server at work is not collected: the quiet is counted from its last message', () => {
  const { release, advance, collections, pending } = harness();
  release.touch();
  for (let message = 0; message < 50; message += 1) {
    advance(quietMs / 2);
    release.touch();
    assert.equal(pending(), 1, 'one timer however many messages');
  }
  assert.equal(collections(), 0);
  advance(quietMs);
  assert.equal(collections(), 1, 'collected once the messages stopped');
  // Work that starts between the two collections takes the second one's place.
  release.touch();
  advance(secondCollectionMs);
  assert.equal(collections(), 1);
});

test('stopping cancels what was timed', () => {
  const { release, advance, collections, pending } = harness();
  release.touch();
  release.stop();
  assert.equal(pending(), 0);
  advance(quietMs * 2);
  assert.equal(collections(), 0);
});

test("the runtime's own collection can be reached and run", () => {
  const collect = runtimeCollection();
  assert.equal(typeof collect, 'function', 'Node gives its collector when asked at run time');
  collect?.();
});
