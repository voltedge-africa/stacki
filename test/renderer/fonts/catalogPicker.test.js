// Goal: a provider's list of families, however long, draws only the rows in view, reaches the last family by scrolling,
// tells a screen reader each option's place among all of them, and keeps the focused option while it is scrolled away.
// Method: bundle the real FixedPicker through esbuild and mount it in jsdom with 5,000 generated families. jsdom lays
// nothing out, so the list draws from its fallback height and the scroll position is stated here.
import { test } from 'vite-plus/test';
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');
const { ROOT, repoPath } = require('../../helpers/sources.js');

const output = repoPath('node_modules/.stacki-test/catalog-picker.cjs');
fs.mkdirSync(path.dirname(output), { recursive: true });
esbuild.buildSync({
  stdin: { contents: "export { FixedPicker } from './src/features/fonts/online/CatalogPicker';", resolveDir: ROOT, loader: 'ts' },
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
for (const name of ['document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event']) {
  global[name] = dom.window[name];
}
global.IS_REACT_ACT_ENVIRONMENT = true;
// The test DOM lays nothing out: a list's rectangle moves up by as far as its scroll box is scrolled, as it does on screen.
dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
  const top = -(this.parentElement?.scrollTop ?? 0);
  return { top, bottom: top, left: 0, right: 0, width: 0, height: 0, x: 0, y: top };
};

const React = require('react');
const { act } = React;
const { createRoot } = require('react-dom/client');
const { FixedPicker } = require(output);

test('5,000 families draw a window of options; the last is reached by scrolling and the focused one stays', async () => {
  const families = Array.from({ length: 5_000 }, (_, index) => ({ id: `family-${index}`, family: `Family ${index}`, category: 'other', license: 'ofl' }));
  const host = document.getElementById('root');
  const root = createRoot(host);
  await act(async () => root.render(React.createElement(FixedPicker, { families, picked: undefined, onPick: () => undefined })));
  const list = host.querySelector('[role="listbox"]');
  const options = () => [...host.querySelectorAll('[role="option"]')];
  assert.ok(options().length > 0 && options().length < 30, `a window of options (${options().length})`);
  assert.equal(host.querySelector('.fonts-results-track').style.height, `${5_000 * 28}px`);
  assert.equal(options()[0].getAttribute('aria-setsize'), '5000');
  assert.equal(options()[0].getAttribute('aria-posinset'), '1');
  const first = options()[0];
  await act(async () => first.focus());
  await act(async () => {
    list.scrollTop = 5_000 * 28;
    list.dispatchEvent(new dom.window.Event('scroll'));
  });
  assert.equal(options().at(-1).getAttribute('aria-posinset'), '5000');
  assert.ok(first.isConnected, 'the focused option is still drawn');
  assert.equal(document.activeElement, first);
  await act(async () => root.unmount());
});
