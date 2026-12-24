// Goal: the Variables panel's rows (the file list, the tree and an open file's groups all draw through one component)
// are drawn whole in an ordinary project, and a window at a time when there are very many, keeping the whole height.
// Method: bundle the real VariablePanelRows through esbuild and mount it in jsdom inside a scroll box. jsdom lays
// nothing out, so the box's height is stated here and the spacer's rectangle follows the box's scroll.
import { test } from 'vite-plus/test';
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');
const { ROOT, repoPath } = require('../../helpers/sources.js');

const output = repoPath('node_modules/.stacki-test/vars-panel-window.cjs');
fs.mkdirSync(path.dirname(output), { recursive: true });
esbuild.buildSync({
  stdin: { contents: "export { VariablePanelRows } from './src/features/variables/VariableTreeRows';", resolveDir: ROOT, loader: 'ts' },
  outfile: output,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  jsx: 'automatic',
  loader: { '.css': 'empty', '.svg': 'empty' },
  external: ['react', 'react-dom', 'react/jsx-runtime'],
  logLevel: 'silent',
});

const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
global.window = dom.window;
for (const name of ['document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'localStorage']) {
  global[name] = dom.window[name];
}
global.IS_REACT_ACT_ENVIRONMENT = true;
dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
  const top = -(this.parentElement?.scrollTop ?? 0);
  return { top, bottom: top, left: 0, right: 0, width: 0, height: 0, x: 0, y: top };
};
Object.defineProperty(dom.window.HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 600 });

const React = require('react');
const { act } = React;
const { createRoot } = require('react-dom/client');
const create = React.createElement;
const { VariablePanelRows } = require(output);

async function mount(count) {
  const scroller = document.createElement('div');
  document.body.append(scroller);
  const root = createRoot(scroller);
  await act(async () =>
    root.render(create(VariablePanelRows, { scroller, count, rowKey: (index) => index, renderRow: (index) => create('p', { 'data-row': index }) })),
  );
  return {
    scroller,
    rows: () => [...scroller.querySelectorAll('[data-row]')].map((row) => Number(row.dataset.row)),
    spaces: () => [...scroller.querySelectorAll('[aria-hidden="true"]')].map((space) => parseFloat(space.style.height)),
    unmount: async () => {
      await act(async () => root.unmount());
      scroller.remove();
    },
  };
}

test('150 rows draw whole; 10,000 draw the ones in view and keep their height', async () => {
  const short = await mount(150);
  assert.equal(short.rows().length, 150);
  assert.deepEqual(short.spaces(), [0, 0]);
  await short.unmount();
  const long = await mount(10_000);
  assert.ok(long.rows().length < 60, `a window of rows (${long.rows().length})`);
  await act(async () => {
    long.scroller.scrollTop = 5_000 * 34;
    long.scroller.dispatchEvent(new window.Event('scroll'));
  });
  assert.ok(long.rows().includes(5_000));
  const [before, after] = long.spaces();
  assert.equal(before + long.rows().length * 34 + after, 10_000 * 34);
  await long.unmount();
});
