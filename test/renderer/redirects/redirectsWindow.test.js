// Goal: a long redirects list is never cut: it draws only the rules in view, keeps its whole height with spacers, keeps
// the rule the focus is in while it is scrolled away from, and a short list draws whole.
// Method: bundle the real RedirectsScreen through esbuild and mount it in jsdom over a stand-in host that answers a
// generated list. The screen is drawn with no scrolling ancestor, so it follows the page; jsdom lays nothing out, so the
// page's height and scroll position are stated here. The real layout is held in Chromium (redirectsPanel.test.js).
import { test } from 'vite-plus/test';
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');
const { ROOT, repoPath } = require('../../helpers/sources.js');

const output = repoPath('node_modules/.stacki-test/redirects-window.cjs');
fs.mkdirSync(path.dirname(output), { recursive: true });
esbuild.buildSync({
  stdin: { contents: "export { default as RedirectsScreen } from './src/features/redirects/RedirectsScreen';", resolveDir: ROOT, loader: 'ts' },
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

const React = require('react');
const { act } = React;
const { createRoot } = require('react-dom/client');
const { RedirectsScreen } = require(output);

function host(project, count) {
  const state = {
    revision: 'revision',
    target: { kind: 'file', file: 'public/_redirects', host: 'netlify' },
    rules: Array.from({ length: count }, (_, index) => ({ id: index, from: `/old-${index}`, to: `/new-${index}`, status: 301, lock: undefined })),
    problems: [],
    others: [],
    pages: [],
    routes: [],
    trailingSlash: 'ignore',
    forwarding: false,
  };
  const refused = () => Promise.resolve({ ok: false, error: { code: 'changed' } });
  return {
    project,
    access: { kind: 'all' },
    read: () => Promise.resolve({ ok: true, value: state }),
    preview: refused,
    change: refused,
    revert: refused,
    readSource: refused,
    saveSource: refused,
    record: () => undefined,
    watch: () => () => undefined,
    openFile: () => undefined,
    undo: () => Promise.resolve(),
    openAstroOptions: undefined,
  };
}

async function mount(redirects) {
  const element = document.createElement('div');
  document.body.append(element);
  const root = createRoot(element);
  await act(async () => root.render(React.createElement(RedirectsScreen, { host: redirects })));
  await act(async () => new Promise((resolve) => setImmediate(resolve)));
  return {
    element,
    unmount: async () => {
      await act(async () => root.unmount());
      element.remove();
    },
  };
}

test('a short list draws every rule', async () => {
  const app = await mount(host('short', 300));
  assert.equal(app.element.querySelectorAll('.redirects-row').length, 300);
  assert.equal(app.element.querySelectorAll('.redirects-spacer').length, 0);
  await app.unmount();
});

test('a list of 40,000 rules draws a window, keeps its height, and keeps the focused rule', async () => {
  const page = document.documentElement;
  const app = await mount(host('long', 40_000));
  const list = app.element.querySelector('[data-list="mine"]');
  const rows = () => [...list.querySelectorAll('.redirects-row')];
  const height = () => rows().length * 28 + [...list.querySelectorAll('.redirects-spacer')].reduce((sum, each) => sum + parseFloat(each.style.height), 0);
  assert.equal(list.dataset.rows, '40000');
  assert.ok(rows().length > 0 && rows().length < 100, `a window of rules (${rows().length})`);
  assert.equal(height(), 40_000 * 28);
  const button = rows()[0].querySelector('button');
  await act(async () => button.focus());
  Object.defineProperty(page, 'scrollTop', { configurable: true, writable: true, value: 20_000 * 28 });
  await act(async () => document.dispatchEvent(new dom.window.Event('scroll')));
  assert.ok(list.querySelector('[data-rule="/old-20000"]'), 'the rules come into view are drawn');
  assert.ok(button.isConnected, 'the focused rule is still drawn');
  assert.equal(height(), 40_000 * 28);
  delete page.scrollTop;
  await app.unmount();
});
