// Goal: a page that finishes loading clears everything cached about the last
// one. The preview reports a ready canvas to canvasQuery, which tells every
// cache that registered with onCanvasReady.
// Method: the real canvasQuery module, bundled; listeners are counted across
// a ready signal, an unsubscribe and a second signal.
import { test } from 'vite-plus/test';
const assert = require('node:assert/strict');
const loadRenderer = require('../../helpers/rendererModule.js');

test('a ready canvas tells each registered cache, until it unsubscribes', () => {
  const canvas = loadRenderer('src/editor/canvasQuery.ts');
  let first = 0;
  let second = 0;
  const stopFirst = canvas.onCanvasReady(() => {
    first += 1;
  });
  canvas.onCanvasReady(() => {
    second += 1;
  });
  canvas.noteCanvasReady();
  assert.deepEqual([first, second], [1, 1]);
  stopFirst();
  canvas.noteCanvasReady();
  assert.deepEqual([first, second], [1, 2], 'an unsubscribed cache hears nothing more');
});
