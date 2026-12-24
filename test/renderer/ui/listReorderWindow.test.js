// Goal: a drag over a reorderable list lands in the gap under the pointer whether the list draws every row or only the
// rows in view. With every row drawn: before the first row whose middle is below the pointer, else at the end. With rows
// left out: a pointer past the drawn rows drops after the last of them, and a pointer in the space between two drawn
// rows drops after the row above it, never at an end of the list that is not on screen.
// Method: bundle the real hook through esbuild, mount rows in jsdom with their boxes stated (20px a row, at the row's
// place in the whole list), and drive the pointer.
import { test } from 'vite-plus/test';
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');
const { ROOT, repoPath } = require('../../helpers/sources.js');

const output = repoPath('node_modules/.stacki-test/list-reorder-window.cjs');
fs.mkdirSync(path.dirname(output), { recursive: true });
esbuild.buildSync({
  stdin: { contents: "export { default as useListReorder } from './src/ui/useListReorder';", resolveDir: ROOT, loader: 'ts' },
  outfile: output,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  jsx: 'automatic',
  external: ['react', 'react-dom', 'react/jsx-runtime'],
  logLevel: 'silent',
});

const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true });
global.window = dom.window;
for (const name of ['document', 'HTMLElement', 'Element', 'Node']) {
  global[name] = dom.window[name];
}
global.IS_REACT_ACT_ENVIRONMENT = true;
dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
  const top = Number(this.dataset.row ?? 0) * 20;
  return { top, bottom: top + 20, height: 20, left: 0, right: 0, width: 0, x: 0, y: top };
};

const React = require('react');
const { act } = React;
const { createRoot } = require('react-dom/client');
const create = React.createElement;
const { useListReorder } = require(output);

const COUNT = 10;

// Drags the row `from` to the pointer position `clientY` in a list drawing `drawn`, and answers the gap it landed in.
async function drop(drawn, from, clientY) {
  const moves = [];
  function List() {
    const reorder = useListReorder({ count: COUNT, onMove: (source, target) => moves.push([source, target]) });
    return drawn.map((index) => create('div', { key: index, 'data-row': index, ...reorder.rowProps(index) }));
  }
  const host = document.getElementById('root');
  const root = createRoot(host);
  await act(async () => root.render(create(List)));
  const pointer = (target, type, y) => act(async () => target.dispatchEvent(new window.MouseEvent(type, { bubbles: true, button: 0, clientY: y })));
  const start = from * 20 + 10;
  await pointer(host.querySelector(`[data-row="${from}"]`), 'pointerdown', start);
  await pointer(window, 'pointermove', start + 8);
  await pointer(window, 'pointermove', clientY);
  await pointer(window, 'pointerup', clientY);
  await act(async () => root.unmount());
  assert.equal(moves.length, 1);
  assert.equal(moves[0][0], from);
  return moves[0][1];
}

const EVERY = Array.from({ length: COUNT }, (_, index) => index);

test('every row drawn: the gap before the first row whose middle is below the pointer, else the end', async () => {
  for (const [clientY, gap] of [
    [-50, 0],
    [9, 0],
    [11, 1],
    [95, 5],
    [189, 9],
    [191, COUNT],
    [5_000, COUNT],
  ]) {
    assert.equal(await drop(EVERY, 3, clientY), gap, `pointer at ${clientY}`);
  }
});

test('a window of rows: past the drawn rows drops after the last one, not at the end of the list', async () => {
  const drawn = [2, 3, 4, 5];
  assert.equal(await drop(drawn, 3, 45), 2);
  assert.equal(await drop(drawn, 3, 95), 5);
  assert.equal(await drop(drawn, 3, 150), 6, 'below the drawn rows');
  assert.equal(await drop(drawn, 3, 5_000), 6);
});

test('a row held above or below the view: the space between drops after the row above it', async () => {
  // Row 0 is held, rows 5 to 7 are the view, row 9 is held.
  const drawn = [0, 5, 6, 7, 9];
  assert.equal(await drop(drawn, 5, 60), 1, 'in the space under the held first row');
  assert.equal(await drop(drawn, 5, 105), 5, 'on the first row of the view');
  assert.equal(await drop(drawn, 5, 170), 8, 'in the space under the view');
  assert.equal(await drop(drawn, 5, 195), COUNT, 'past the held last row');
});
