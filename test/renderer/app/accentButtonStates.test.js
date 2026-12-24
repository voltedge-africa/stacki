// Goal: the shared controls carry the classes and attributes the accent (blue) button rules key on, so hover does not
// paint an accent button grey: both halves of a primary SplitButton carry `.primary`, and an "on" Switch says so in
// aria-checked.
// Method: bundle the real SplitButton and Switch with esbuild and render them to static markup.
import { test } from 'vite-plus/test';
const assert = require('node:assert/strict');
const esbuild = require('esbuild');
const { ROOT, repoPath } = require('../../helpers/sources.js');

test('rendered shared controls carry the classes the accent rules key on', () => {
  const output = repoPath('node_modules/.stacki-test/accent-button-states.cjs');
  esbuild.buildSync({
    stdin: {
      contents: "export { default as SplitButton } from './src/ui/SplitButton'; export { Switch } from './src/ui/Switch';",
      resolveDir: ROOT,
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
  const { SplitButton, Switch } = require(output);
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const split = renderToStaticMarkup(
    React.createElement(SplitButton, { className: 'primary', label: 'Log in', menuTitle: 'More', items: [{ label: 'Other', onSelect() {} }], onClick() {} }),
  );
  const tags = [...split.matchAll(/<button[^>]*>/g)].map((match) => match[0]);
  assert.equal(tags.length, 2, 'main half and chevron half');
  for (const tag of tags) {
    assert.match(tag, /class="[^"]*\bprimary\b/, 'both halves of a primary split button carry .primary, so the grey wash skips them');
  }
  // An "on" switch is filled by a token on [aria-checked].
  const on = renderToStaticMarkup(React.createElement(Switch, { label: 'Allow', checked: true, onToggle() {} }));
  assert.match(on, /class="ui-switch"[^>]*aria-checked="true"|aria-checked="true"[^>]*class="ui-switch"/);
});
