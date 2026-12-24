// Goal: the close icon in the Property settings header draws its X dead
// centre. A text "×" glyph sits high and to the right of a button's middle
// (font ascent and side bearings), so the header holds the Central close
// icon, a block-level square svg whose geometry is centred on its own viewBox.
// Method: render the real CloseIcon at the size the header uses and check its
// box, display and path.
import { test } from 'vite-plus/test';
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { createElement } = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const esbuild = require('esbuild');
const { repoPath } = require('../../helpers/sources.js');

test('the close icon is a square block glyph centred on its viewBox', async () => {
  const { outputFiles } = await esbuild.build({
    entryPoints: [repoPath('src/ui/Icons.tsx')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    external: ['react', 'react/jsx-runtime'],
    loader: { '.css': 'empty' },
    write: false,
  });
  const bundled = outputFiles[0];
  assert.ok(bundled);
  const bundleModule = { exports: {} };
  new Function('require', 'module', 'exports', bundled.text)(
    createRequire(repoPath('node_modules/.stacki-test/close.cjs')),
    bundleModule,
    bundleModule.exports,
  );
  const markup = renderToStaticMarkup(createElement(bundleModule.exports.CloseIcon, { size: 12 }));
  assert.match(markup, /width="12" height="12" viewBox="0 0 24 24"/);
  assert.match(markup, /display:block/);
  // The X's four ends are mirrored about (12, 12): 4.75 + 19.25 = 24 = 12 + 12.
  assert.match(markup, /M4\.75 4\.75L12 12M12 12L19\.25 19\.25M12 12L19\.25 4\.75M12 12L4\.75 19\.25/);
  assert.doesNotMatch(markup, /translate\(/);
});
