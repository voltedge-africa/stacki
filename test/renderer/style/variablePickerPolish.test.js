// The variable picker's chrome: the root scope is not labelled, the search is a compact field
// with a glass and a placeholder.
//
//   node test/renderer/style/variablePickerPolish.test.js
//
// Goal: no `:root` heading (or its plain spellings) while `.dark`, `[data-theme]` and a `:root`
// inside a media query keep theirs; the file heading stays; rows, grouping and order are as they
// were; and the search has the glass and the translated placeholder.
// Method: the real picker is mounted in jsdom over stubbed variables. No pointer is used.

const fs = require('fs');
const path = require('path');
const { repoPath, stubSources } = require('../../helpers/sources.js');

const failures = [];
const check = (what, condition, detail) => {
  if (!condition) {
    failures.push(`  ${what}${detail ? `\n    ${detail}` : ''}`);
  }
};

(async () => {
  const esbuild = require('esbuild');
  const buildDirectory = repoPath('node_modules/.stacki-test');
  fs.mkdirSync(buildDirectory, { recursive: true });
  const bundlePath = path.join(buildDirectory, 'variable-picker-polish.bundle.js');
  await esbuild.build({
    entryPoints: [repoPath('src/features/style/VariablePicker.tsx')],
    outfile: bundlePath,
    bundle: true,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime'],
    loader: { '.css': 'empty' },
    logLevel: 'silent',
    plugins: [
      stubSources('stub-webflow', {
        'src/features/style/model/webflow.ts': () => ({ contents: 'export const streamProjectVariables = async () => [];', loader: 'js' }),
      }),
    ],
  });
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/', pretendToBeVisual: true });
  require('../../helpers/popupDom').installPopupDOM(dom.window);
  Object.assign(global, {
    window: dom.window,
    document: dom.window.document,
    Element: dom.window.Element,
    HTMLElement: dom.window.HTMLElement,
    Node: dom.window.Node,
    getComputedStyle: dom.window.getComputedStyle,
    MutationObserver: dom.window.MutationObserver,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  Object.defineProperty(global, 'navigator', { value: dom.window.navigator, configurable: true });
  global.requestAnimationFrame = (callback) => setTimeout(callback, 0);
  global.cancelAnimationFrame = clearTimeout;
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  dom.window.ResizeObserver = global.ResizeObserver;
  dom.window.Element.prototype.scrollIntoView = () => {};

  const React = require('react');
  const { createRoot } = require('react-dom/client');
  const { act } = React;
  const { VariablePicker, isRootScope } = require(bundlePath);

  const groups = [':root', 'html', ':where(:root)', '.dark', '[data-theme="dark"]', '.section', '@media (min-width: 40rem) :root'];
  const variables = groups.map((group, index) => ({
    name: `v${index}`,
    value: '1rem',
    type: 'Size',
    collection: 'src/styles/base.css',
    group,
    binding: `var(--v${index})`,
  }));
  const anchor = document.createElement('button');
  document.body.appendChild(anchor);
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(React.createElement(VariablePicker, { anchor, vars: variables, loading: false, prop: '--anything', onPick() {}, onClose() {} }));
  });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));

  const labels = [...document.querySelectorAll('.embed-editor_varpicker-group-name, .embed-editor_varpicker-family-name')].map((node) => node.textContent);
  check(
    'the plain root scopes draw no label; every other scope keeps one',
    JSON.stringify(labels) === JSON.stringify(['.dark', '.section', '[data-theme="dark"]', '@media (min-width: 40rem) :root']),
    JSON.stringify(labels),
  );
  check('the file heading stays', document.querySelector('.embed-editor_varpicker-collection-name')?.textContent === 'src/styles/base.css');
  check('every variable is still a row', document.querySelectorAll('.embed-editor_varpicker-item').length === groups.length);
  for (const group of [':root', 'html', ':where(:root)', ' :ROOT ']) {
    check(`${group} is the root scope`, isRootScope(group));
  }
  for (const group of ['.dark', ':root.dark', ':root:hover', '[data-theme]', '']) {
    check(`${group || '(empty)'} is not`, !isRootScope(group));
  }

  const box = document.querySelector('.embed-editor_varpicker-searchbox');
  check('the search has a glass', !!box?.querySelector('svg'));
  const input = box?.querySelector('input.embed-editor_varpicker-search');
  check('and an input with a placeholder', !!input && input.placeholder.length > 0, input?.placeholder);
  check('the placeholder is the catalog text', input?.placeholder === 'Search variables, functions', input?.placeholder);
  check('the input has an accessible name', !!input?.getAttribute('aria-label'));
  check(
    'the options button follows the search, named and with a tooltip',
    !!document.querySelector('.embed-editor_varpicker-searchrow .embed-editor_varpicker-options[aria-label="View options"][data-tooltip="View options"]'),
  );
  await act(async () => root.unmount());

  if (failures.length > 0) {
    console.error(`variablePickerPolish: ${failures.length} failed\n${failures.join('\n')}`);
    process.exit(1);
  }
  console.log('variablePickerPolish: ok');
  process.exit(0);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
