// Goal: the title bar's terminal and Play buttons are pressed like the preview toolbar's pointer and guide buttons:
// they expose aria-pressed and the `on` class only while active.
// Method: bundle the real TitleActions with esbuild and render it to static markup for the active and inactive cases
// (no layout, no pointer, so it holds on Windows and Linux too).
import { test } from 'vite-plus/test';
const assert = require('node:assert/strict');
const esbuild = require('esbuild');
const { repoPath } = require('../../helpers/sources.js');

const output = repoPath('node_modules/.stacki-test/title-bar-pressed.cjs');
esbuild.buildSync({
  stdin: {
    contents: "export { TitleActions } from './src/app/shell/AppShell';",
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
const { TitleActions } = require(output);
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

function buttons(app) {
  const html = renderToStaticMarkup(
    React.createElement(TitleActions, { app: { devUrl: 'http://localhost:4321', previewRef: undefined, inPreview: false, termOpen: false, ...app } }),
  );
  return [...html.matchAll(/<button[^>]*>/g)].map((match) => match[0]);
}

test('terminal and Play are pressed (class and aria-pressed) only while active', () => {
  const idle = buttons({}).slice(0, 2); // Terminal, Play; Settings is no toggle.
  assert.equal(idle.length, 2, 'terminal and Play both render');
  for (const tag of idle) {
    assert.match(tag, /aria-pressed="false"/);
    assert.doesNotMatch(tag, /\bon\b/);
  }
  const terminalOn = buttons({ termOpen: true });
  assert.match(terminalOn[0], /aria-pressed="true"/);
  assert.match(terminalOn[0], /titlebar-btn on/);
  assert.match(terminalOn[1], /aria-pressed="false"/);
  const playOn = buttons({ inPreview: true });
  assert.match(playOn[1], /aria-pressed="true"/);
  assert.match(playOn[1], /preview-btn on/);
  assert.match(playOn[0], /aria-pressed="false"/);
});
