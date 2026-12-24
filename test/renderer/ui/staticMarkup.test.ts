// Goal: `staticMarkup` writes an icon exactly as React's own server renderer did before it left the client, for every
// drawing the app hands it: the interface and element icons, a file's type icon, and the Style panel's keyword and
// transform glyphs, curves and clip shapes. What it cannot write (a hook, an unknown attribute) fails out loud.
// Method: the modules, bundled through the renderer's bundler (test/helpers/rendererModule.ts), and `react-dom/server`
// beside them as the reference; elements cross bundles because React marks them with a registered symbol.
import assert from 'node:assert/strict';
import { createElement, Fragment, useState, type ComponentType, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { test } from 'vite-plus/test';
import type * as StaticMarkupModule from '../../../src/ui/staticMarkup.ts';
import type * as KeywordIconsModule from '../../../src/features/style/keywordIcons.tsx';
import type * as TransformIconsModule from '../../../src/features/style/transformIcons.tsx';
import loadRenderer from '../../helpers/rendererModule.ts';

const has =
  <T>(...names: readonly string[]) =>
  (value: unknown): value is T =>
    typeof value === 'object' && value !== null && names.every((name) => name in value);
const isComponent = (value: unknown): value is ComponentType<Readonly<Record<string, unknown>>> => typeof value === 'function';

const markupModule = loadRenderer('src/ui/staticMarkup.ts');
assert.ok(has<typeof StaticMarkupModule>('staticMarkup')(markupModule));
const { staticMarkup } = markupModule;

/** Both renderers on one node, the same characters. */
function assertSame(node: ReactNode, what: string): void {
  assert.equal(staticMarkup(node), renderToStaticMarkup(node), what);
}

test('every interface and element icon is written as React writes it', () => {
  let drawn = 0;
  for (const file of ['src/ui/Icons.tsx', 'src/ui/ElementIcons.tsx']) {
    const icons = loadRenderer(file);
    assert.ok(typeof icons === 'object' && icons !== null);
    for (const [name, icon] of Object.entries(icons)) {
      if (/^[A-Z].*Icon$/.test(name) && isComponent(icon)) {
        for (const props of [{ size: 12 }, { size: 24, className: 'large' }]) {
          assertSame(createElement(icon, { name: 'src/pages/index.astro', kind: 'file', open: false, ...props }), `${file} ${name}`);
        }
        drawn += 1;
      }
    }
  }
  assert.ok(drawn > 100, `the icon modules export the icons (${drawn})`);
});

test('the glyphs a code chip draws are written as React writes them', () => {
  const keywords = loadRenderer('src/features/style/keywordIcons.tsx');
  assert.ok(has<typeof KeywordIconsModule>('KEYWORD_ICONS', 'keywordIcon')(keywords));
  for (const [property, values] of Object.entries(keywords.KEYWORD_ICONS)) {
    for (const value of Object.keys(values)) {
      assertSame(createElement('span', { className: 'code-chip-glyph' }, keywords.keywordIcon(property, value)), `${property}: ${value}`);
    }
  }
  const transforms = loadRenderer('src/features/style/transformIcons.tsx');
  assert.ok(has<typeof TransformIconsModule>('transformTypeIcon')(transforms));
  assertSame(createElement('span', {}, transforms.transformTypeIcon('move')), 'transform');
  const easing = loadRenderer('src/features/style/EasingEditor.tsx');
  assert.ok(has<{ readonly MiniCurve: unknown }>('MiniCurve')(easing));
  assert.ok(isComponent(easing.MiniCurve));
  assertSame(createElement(easing.MiniCurve, { b: [0.4, 0, 0.2, 1] }), 'an easing curve');
  const clip = loadRenderer('src/features/style/ClipPathRow.tsx');
  assert.ok(has<{ readonly ClipGlyph: unknown }>('ClipGlyph')(clip));
  for (const type of ['None', 'Polygon', 'Circle', 'Ellipse', 'Inset', 'Path', 'Custom']) {
    assert.ok(isComponent(clip.ClipGlyph));
    assertSame(createElement(clip.ClipGlyph, { type }), `clip-path ${type}`);
  }
});

test('text is escaped, and lists, fragments and absent children read as React reads them', () => {
  const node = createElement('span', { title: `"a" & 'b' <c>` }, `"a" & 'b' <c>`, undefined, false, 0, [createElement(Fragment, { key: 1 }, 'in')]);
  assertSame(node, 'text and lists');
  assertSame(createElement('g', { style: { opacity: 0.5, marginTop: 4, top: 0, color: 'red', display: undefined } }), 'a style');
});

test('what it cannot write fails instead of being written wrong', () => {
  assert.throws(() => staticMarkup(createElement('path', { strokeWobble: 1 })), /strokeWobble/);
  const Stateful = (): ReactNode => useState('state')[0];
  assert.throws(() => staticMarkup(createElement(Stateful)));
});
