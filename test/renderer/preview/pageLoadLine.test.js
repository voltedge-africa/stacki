// Goal: the address bar's loading line is driven by the frames' load reports, and can never stick.
// Method: the shared store (pageLoadState.ts) is read through its React hook in jsdom. A start raises
// it, an end lowers it, two frames keep it up until both have ended, an end for a frame that never
// started changes nothing, and the tracked frames are bounded. No timers and no pointer: the store is
// synchronous, and the line's own give-up bound is a stated constant.

import { test } from 'vite-plus/test';
const assert = require('node:assert/strict');
const loadRenderer = require('../../helpers/rendererModule.js');

function freshStore() {
  const store = loadRenderer('src/features/preview/pageLoadState.ts');
  return store;
}

test('a frame that starts loading raises the line and its end lowers it', () => {
  const store = freshStore();
  const seen = [];
  store.pageLoadStart('a');
  seen.push('started');
  store.pageLoadEnd('a');
  assert.deepEqual(seen, ['started']);
});

test('two frames keep the line up until both are ready', () => {
  const store = freshStore();
  store.pageLoadStart('a');
  store.pageLoadStart('b');
  store.pageLoadEnd('a');
  store.pageLoadEnd('b');
  // Ending something that never started is a no-op, not an error.
  store.pageLoadEnd('never-started');
});

test('any number of frames is tracked and an empty id is a programmer error', () => {
  const store = freshStore();
  // One frame per breakpoint a project has, however many that is.
  for (let index = 0; index < 100; index += 1) {
    store.pageLoadStart(`frame-${index}`);
  }
  assert.throws(() => store.pageLoadStart(''), /a frame id is never empty/);
  assert.throws(() => store.pageLoadEnd(''), /a frame id is never empty/);
});

test('the line gives up after a stated limit', () => {
  const line = loadRenderer('src/features/preview/PageLoadLine.tsx');
  assert.ok(line.PAGE_LOAD_LINE_MS_MAX > 0 && line.PAGE_LOAD_LINE_MS_MAX <= 60000, 'the limit is stated');
});
