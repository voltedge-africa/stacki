// Goal: an exception nobody caught and a rejection nobody handled, in the process that runs the services, are recorded
// with what they say (an Error's message and a bounded number of its frames; a string; any other value as JSON), and a
// guard whose recording fails does not throw in turn.
// Method: the guards (electron/app/processGuards.ts) from dist/ against fake registrations, with an Error, a string,
// an object and undefined; then a recording that throws.
import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { describeError, installProcessGuards, PROCESS_GUARD_LIMITS } from '#dist/electron/app/processGuards.js';

test('process guards record an Error with its frames and a thrown string, and bound the frames', () => {
  const notes: Array<{ source: string; reason: string; detail: string }> = [];
  let uncaught: ((error: unknown) => void) | undefined;
  let rejected: ((reason: unknown) => void) | undefined;
  installProcessGuards({
    onUncaughtException: (listener) => {
      uncaught = listener;
    },
    onUnhandledRejection: (listener) => {
      rejected = listener;
    },
    note: (entry) => notes.push(entry),
    log: () => {},
  });
  const error = new Error('disk exploded');
  error.stack = ['Error: disk exploded', ...Array.from({ length: 40 }, (_, index) => `    at frame${index}`)].join('\n');
  uncaught?.(error);
  rejected?.('plain string');
  rejected?.({ code: 7 });
  rejected?.(undefined);
  assert.equal(notes.length, 4);
  assert.equal(notes[0]?.source, 'main-error');
  assert.match(notes[0]?.reason ?? '', /uncaught exception: disk exploded/);
  assert.equal(notes[0]?.detail.split('\n').length, PROCESS_GUARD_LIMITS.stackLinesMax - 1);
  assert.match(notes[1]?.reason ?? '', /unhandled rejection: plain string/);
  assert.match(notes[2]?.reason ?? '', /\{"code":7\}/);
  assert.match(notes[3]?.reason ?? '', /undefined/);
});

test('a guard whose recording throws does not throw', () => {
  let uncaught: ((error: unknown) => void) | undefined;
  installProcessGuards({
    onUncaughtException: (listener) => {
      uncaught = listener;
    },
    onUnhandledRejection: () => {},
    note: () => {
      throw new Error('log failed');
    },
    log: () => {},
  });
  assert.doesNotThrow(() => uncaught?.(new Error('x')));
  assert.equal(describeError(new Error('')).reason, 'Error');
});
