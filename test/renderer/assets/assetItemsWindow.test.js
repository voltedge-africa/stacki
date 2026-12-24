// Goal: the Assets list draws only the rows in view however many files a folder holds, in columns, reaches the last file
// by key and by scrolling, keeps the focused item drawn (and in the tab order) while it is scrolled away from, and
// leaves the right space between that row and the rows in view.
// Method: bundle the real AssetItems through esbuild and mount it in jsdom inside a scroll box. jsdom lays nothing out,
// so the box's height, content height and width are stated here; the list's rectangle follows the box's scroll.
import { test } from 'vite-plus/test';
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');
const { ROOT, repoPath } = require('../../helpers/sources.js');

const output = repoPath('node_modules/.stacki-test/asset-items-window.cjs');
fs.mkdirSync(path.dirname(output), { recursive: true });
esbuild.buildSync({
  stdin: { contents: "export { AssetItems } from './src/features/assets/AssetItems';", resolveDir: ROOT, loader: 'ts' },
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
for (const name of ['document', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node', 'Event']) {
  global[name] = dom.window[name];
}
global.IS_REACT_ACT_ENVIRONMENT = true;
dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
  const top = -(this.parentElement?.scrollTop ?? 0);
  return { top, bottom: top, left: 0, right: 0, width: 0, height: 0, x: 0, y: top };
};
const VIEW_PX = 600;
const COUNT = 30_000;
// A grid 240px wide holds three tiles: (240 - 2 gaps of 8) / 3 = 74.67px, a row every 101px.
const WIDTH_PX = 240;
const PITCH_PX = 101;
const HEIGHT_PX = (COUNT / 3) * PITCH_PX - 8;
for (const [name, value] of [
  ['clientWidth', () => WIDTH_PX],
  ['clientHeight', () => VIEW_PX],
  ['scrollHeight', () => HEIGHT_PX],
]) {
  Object.defineProperty(dom.window.HTMLElement.prototype, name, { configurable: true, get: value });
}

const React = require('react');
const { act } = React;
const { createRoot } = require('react-dom/client');
const create = React.createElement;
const { AssetItems } = require(output);

test('30,000 files draw a window of rows; End reaches the last, and the focused one stays drawn', async () => {
  const items = Array.from({ length: COUNT }, (_, index) => ({ rel: `public/file-${index}.png` }));
  const scroller = document.getElementById('root');
  const root = createRoot(scroller);
  await act(async () =>
    root.render(
      create(AssetItems, {
        view: 'grid',
        items,
        label: 'Files',
        scroller,
        onItemKey: () => false,
        renderItem: (item, slot) => create('button', { ...slot, className: 'asset-tile' }, item.rel),
      }),
    ),
  );
  const list = scroller.querySelector('.asset-items');
  const grid = () => scroller.querySelector('.asset-items-window');
  const tiles = () => [...scroller.querySelectorAll('.asset-tile')];
  const indexes = () => tiles().map((tile) => Number(tile.getAttribute('data-asset-index')));
  const scrollTo = (top) =>
    act(async () => {
      scroller.scrollTop = top;
      scroller.dispatchEvent(new window.Event('scroll'));
    });
  assert.equal(list.style.height, `${HEIGHT_PX}px`);
  assert.equal(grid().style.gridTemplateRows, '');
  assert.ok(tiles().length > 0 && tiles().length <= 3 * 13, `a window of tiles (${tiles().length})`);

  await scrollTo(5_000 * PITCH_PX);
  assert.ok(indexes().includes(15_000));
  assert.ok(!indexes().includes(0), 'nothing is held before the list has had the focus');

  await scrollTo(0);
  await act(async () => tiles()[1].focus());
  await scrollTo(5_000 * PITCH_PX);
  assert.equal(document.activeElement.getAttribute('data-asset-index'), '1', 'the focused tile is still drawn');
  assert.equal(tiles().filter((tile) => tile.tabIndex === 0).length, 1);
  assert.match(grid().style.gridTemplateRows, /^93px \d+px 93px /);

  await act(async () => document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true })));
  await scrollTo(scroller.scrollTop);
  assert.equal(document.activeElement.getAttribute('data-asset-index'), String(COUNT - 1));
  assert.equal(grid().style.gridTemplateRows, '', 'the focused row is the last of the view again');
  await act(async () => root.unmount());
});
