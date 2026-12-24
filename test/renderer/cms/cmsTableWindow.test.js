// Goal: the CMS table draws only the lines in view, however many items the collection holds, reaches every line by
// scrolling and by keyboard, keeps the keyboard's line drawn while it is scrolled away from, and tells a source that
// reads items one by one only about the items on screen: a line held for the keyboard causes no further read.
// Method: bundle the real CmsTable through esbuild and mount it in jsdom over a stand-in adapter that records the rows
// it is told are visible. jsdom lays nothing out, so the table draws from its fallback height and the scroll position is
// stated here. Heights are the table's own (36px rows).
import { test } from 'vite-plus/test';
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');
const { ROOT, repoPath } = require('../../helpers/sources.js');

const output = repoPath('node_modules/.stacki-test/cms-table-window.cjs');
fs.mkdirSync(path.dirname(output), { recursive: true });
esbuild.buildSync({
  stdin: { contents: "export { CmsTable } from './src/features/cms/table/CmsTable';", resolveDir: ROOT, loader: 'ts' },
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
for (const name of ['document', 'navigator', 'HTMLElement', 'Element', 'Node', 'localStorage', 'requestAnimationFrame', 'cancelAnimationFrame']) {
  global[name] = dom.window[name];
}
global.IS_REACT_ACT_ENVIRONMENT = true;
// The test DOM lays nothing out: a list's rectangle moves up by as far as its scroll box is scrolled, as it does on screen.
dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
  const top = -(this.parentElement?.scrollTop ?? 0);
  return { top, bottom: top, left: 0, right: 0, width: 0, height: 0, x: 0, y: top };
};
window.avb = {
  projectMetadata: async () => ({ ok: true, value: {} }),
  writeProjectMetadata: async () => ({ ok: true, value: {} }),
};

const React = require('react');
const { act } = React;
const { createRoot } = require('react-dom/client');
const { CmsTable } = require(output);

const COUNT = 2_000;
const ROW_PX = 36;

test('2,000 items draw a window of lines, and only the items on screen are asked for', async () => {
  const seen = [];
  const adapter = {
    projectPath: '/project',
    access: { kind: 'edit' },
    viewKey: 'local:items.json',
    rows: Array.from({ length: COUNT }, (_, index) => ({ index, key: `item-${index}`, title: `Item ${index}` })),
    columns: [],
    titleColumn: undefined,
    cell: () => ({ edit: 'locked', text: '', pasteable: false, loading: false }),
    renderPreview: () => undefined,
    valueOf: () => ({ kind: 'empty' }),
    bulkColumns: [],
    onVisibleRows: (rows) => seen.push(rows),
    onValuesWanted: undefined,
    readCount: undefined,
    addItem: undefined,
    openItem: () => undefined,
  };
  const host = document.getElementById('root');
  const root = createRoot(host);
  await act(async () => root.render(React.createElement(CmsTable, { adapter, title: 'Items', lead: undefined, toggle: undefined })));
  const scroller = host.querySelector('.cms-table-scroller');
  const rows = () => [...scroller.querySelectorAll('.cms-table-row:not(.cms-table-head)')];
  const indexes = () => rows().map((row) => Number(row.getAttribute('aria-rowindex')) - 2);
  const heightPx = () =>
    rows().length * ROW_PX + [...scroller.querySelectorAll(':scope > div[aria-hidden="true"]')].reduce((sum, gap) => sum + parseFloat(gap.style.height), 0);
  const scrollTo = (top) =>
    act(async () => {
      scroller.scrollTop = top;
      scroller.dispatchEvent(new window.Event('scroll'));
    });
  assert.ok(rows().length > 0 && rows().length < 60, `a window of rows (${rows().length})`);
  assert.equal(heightPx(), COUNT * ROW_PX, 'the lines left out keep their height');

  await scrollTo(1_000 * ROW_PX);
  assert.ok(indexes().includes(1_000), 'the rows come into view are drawn');
  assert.ok(indexes().includes(0), 'the line the keyboard is on stays drawn');
  assert.equal(heightPx(), COUNT * ROW_PX);
  assert.ok(seen.at(-1).includes(1_000));
  assert.ok(!seen.at(-1).includes(0), 'a line held for the keyboard is not asked for');

  await scrollTo(COUNT * ROW_PX);
  assert.equal(indexes().at(-1), COUNT - 1, 'the last item is reached');
  await act(async () => scroller.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })));
  const active = document.getElementById(scroller.getAttribute('aria-activedescendant'));
  assert.ok(active, 'the active cell is in the page');
  assert.equal(active.closest('[aria-rowindex]').getAttribute('aria-rowindex'), '3', 'and it is the second row');
  await act(async () => root.unmount());
});
