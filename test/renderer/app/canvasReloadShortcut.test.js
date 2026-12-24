// Goal: the toolbar's refresh button names its shortcut only in its custom tip.
// Method: bundle the real ReloadButton and render it to static markup (no title attribute, no key text on the button itself).
import { test } from 'vite-plus/test';
const assert = require('node:assert/strict');
const esbuild = require('esbuild');
const { repoPath } = require('../../helpers/sources.js');

const output = repoPath('node_modules/.stacki-test/canvas-reload-shortcut.cjs');
esbuild.buildSync({
  stdin: {
    contents: "export { ReloadButton } from './src/app/shell/AppShell';",
    resolveDir: repoPath('package.json').replace(/package\.json$/, ''),
    loader: 'tsx',
  },
  outfile: output,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  jsx: 'automatic',
  loader: { '.css': 'empty' },
  external: ['react', 'react-dom', 'react/jsx-runtime', 'react-dom/server'],
  logLevel: 'silent',
});
const { ReloadButton } = require(output);
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

test('the refresh button draws no shortcut and no native title; no tip until a pointer rests on it', () => {
  const html = renderToStaticMarkup(React.createElement(ReloadButton, { disabled: false, onReload: () => undefined }));
  assert.match(html, /url-reload/);
  assert.match(html, /aria-label="/);
  assert.doesNotMatch(html, /\btitle=/);
  assert.doesNotMatch(html, /rail-tooltip/);
  assert.doesNotMatch(html, /⌘|Ctrl/);
});
