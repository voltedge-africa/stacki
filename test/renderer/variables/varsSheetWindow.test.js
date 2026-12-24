// Goal: a very long variables sheet draws only the rows in view, in both halves of each row, keeps every group's heading
// and "New variable" line and the whole height, and never unmounts a row the person has touched, so a value half typed
// there is still in its field after scrolling away and back.
// Method: bundle the real sheet through esbuild and mount it in jsdom with 2,000 generated variables. jsdom lays nothing
// out, so the body's height is stated here and the list's rectangle follows the body's scroll. The sheet's real layout
// is held by the browser suites.
import { test } from 'vite-plus/test';
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');
const { ROOT, repoPath } = require('../../helpers/sources.js');

const output = repoPath('node_modules/.stacki-test/vars-sheet-window.cjs');
fs.mkdirSync(path.dirname(output), { recursive: true });
esbuild.buildSync({
  stdin: { contents: "export { default as Sheet } from './src/features/variables/VariableTable';", resolveDir: ROOT, loader: 'ts' },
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
for (const name of ['document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node', 'Event', 'localStorage', 'requestAnimationFrame']) {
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
const { Sheet } = require(output);

const variable = (index) => ({
  name: `--space-${index}`,
  label: `space-${index}`,
  cells: [{ file: 'tokens.css', selector: ':root', name: `--space-${index}`, value: `${index}px`, valueStart: index, kind: 'length' }],
});
const block = (first, title) => ({ kind: 'rows', title, rows: Array.from({ length: 1_000 }, (_, index) => variable(first + index)) });

test('2,000 variables draw a window; a touched row keeps its field and what was typed', async () => {
  const host = document.getElementById('root');
  const root = createRoot(host);
  const blocks = [block(0, 'Small'), block(1_000, 'Large')];
  const group = { kind: 'single', columns: [{ id: ':root', label: ':root', selector: ':root' }] };
  await act(async () => root.render(React.createElement(Sheet, { blocks, group, onSave: () => undefined })));
  const body = host.querySelector('.vars-body');
  const names = () => [...host.querySelectorAll('.vars-fixed .vars-name-text')].map((name) => name.textContent);
  const fields = () => [...host.querySelectorAll('.vars-scroll input.var-input')];
  const scrollTo = (top) =>
    act(async () => {
      body.scrollTop = top;
      body.dispatchEvent(new window.Event('scroll'));
    });
  assert.ok(names().length > 0 && names().length < 80, `a window of rows (${names().length})`);
  assert.equal(names().length, fields().length, 'both halves of each drawn row');
  assert.equal(host.querySelectorAll('.vars-add').length, 2, 'every group keeps its last line');
  // Each group's rows and spaces add up to all of its rows.
  for (const rows of host.querySelectorAll('.vars-scroll-rows')) {
    const spaces = [...rows.querySelectorAll('.vars-space')].reduce((sum, space) => sum + parseFloat(space.style.height), 0);
    assert.equal(spaces + (rows.children.length - rows.querySelectorAll('.vars-space').length) * 30, 1_000 * 30);
  }

  const field = fields()[2];
  await act(async () => {
    field.focus();
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(field, '99rem');
    field.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  await scrollTo(1_500 * 30);
  assert.ok(
    names().some((name) => name.startsWith('space-15')),
    'the rows come into view are drawn',
  );
  assert.ok(field.isConnected, 'the typed-in row is still drawn');
  assert.equal(field.value, '99rem');
  await scrollTo(0);
  assert.equal(fields()[2], field, 'the very same field');
  await act(async () => root.unmount());
});
