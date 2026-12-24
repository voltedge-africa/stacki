// Goal: the app's button is one component, and moving a button onto it changes nothing a person or a stylesheet sees. Its variant
// becomes the class controls.css styles, first, before the caller's own; it stays a real button that takes a ref, a click and every
// attribute; a disabled one is natively disabled; and it never sends a form unless it says so. No screen styles a raw button as a
// variant again.
// Method: the component is rendered to markup and mounted in jsdom inside a form; then every component's source is read for a raw
// `<button>` that names a variant class. The scan is a source scan on purpose: a raw one looks right today and drifts later. It is run
// on text that must fail, too.
import { test } from 'vite-plus/test';
const assert = require('node:assert/strict');
const { mkdirSync, readFileSync, readdirSync } = require('node:fs');
const path = require('node:path');
const { buildSync } = require('esbuild');
const { JSDOM } = require('jsdom');

const REPOSITORY = process.cwd();
const RAW_VARIANT = /<button\b[^>]*?\bclassName=(?:"|\{`|\{')(?:[^"`']*\s)?(?:primary|ghost|danger)(?=[\s"`'])/g;

// Each entry says why it still draws its own; one that no longer matches fails, so none outlives its cause.
const EXCEPTIONS = new Map(
  ['app/shell/DesktopPublishButton', ...['Account', 'Repositories', 'Settings', 'Status', 'Worker'].map((name) => `features/publishing/Publish${name}`)].map(
    (file) => [`src/${file}.tsx`, 'The publish screens are being rebuilt around the Stop button on another branch; their buttons move after that merge.'],
  ),
);

const rawVariants = (source) => [...source.matchAll(RAW_VARIANT)].length;

test('no screen styles a raw button as a variant', () => {
  const files = ['src', 'studio/src'].flatMap((root) =>
    readdirSync(path.join(REPOSITORY, root), { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.tsx'))
      .map((file) => `${root}/${file.split(path.sep).join('/')}`),
  );
  const found = files.filter((file) => rawVariants(readFileSync(path.join(REPOSITORY, file), 'utf8')) > 0);
  assert.deepEqual(found.sort(), [...EXCEPTIONS.keys()].sort(), 'use Button (src/ui/Button.tsx) with its variant');
  assert.equal(rawVariants('<button type="button" className="primary">'), 1);
  assert.equal(rawVariants('<button\n  className="apps-button primary"\n>'), 1);
  assert.equal(rawVariants('<button className={`ghost ${extra}`}>'), 1);
  assert.equal(rawVariants('<button className="primary-row">'), 0);
  assert.equal(rawVariants('<Button variant="primary">'), 0);
});

test('the button is a real button: its variant leads its classes, and it sends a form only when told to', async () => {
  const output = path.join(REPOSITORY, 'node_modules/.stacki-test/button.cjs');
  mkdirSync(path.dirname(output), { recursive: true });
  buildSync({
    stdin: {
      contents: `import { createElement as h, createRef } from 'react'; import { createRoot } from 'react-dom/client'; import { flushSync } from 'react-dom'; import { Button } from './src/ui/Button';
export const mount = (host, log) => { const ref = createRef(); flushSync(() => createRoot(host).render(h('form', { onSubmit: (event) => { event.preventDefault(); log.push('submit'); } },
  h(Button, { variant: 'ghost', className: 'row-tool', id: 'tool', ref, 'aria-label': 'Tool', onClick: () => log.push('tool') }), h(Button, { id: 'plain' }, 'Plain'),
  h(Button, { id: 'off', variant: 'danger', disabled: true, onClick: () => log.push('off') }), h(Button, { id: 'send', variant: 'primary', type: 'submit' }, 'Send')))); return ref; };`,
      resolveDir: REPOSITORY,
      loader: 'ts',
    },
    outfile: output,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    external: ['react', 'react-dom'],
    logLevel: 'silent',
  });
  const { window } = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true });
  Object.assign(globalThis, { window, document: window.document });
  const { mount } = require(output);
  const log = [];
  const ref = mount(window.document.getElementById('root'), log);
  const button = (id) => {
    const element = window.document.getElementById(id);
    assert.ok(element instanceof window.HTMLButtonElement, `${id} is a button`);
    return element;
  };
  assert.equal(button('tool').className, 'ghost row-tool');
  assert.equal(button('tool').getAttribute('aria-label'), 'Tool');
  assert.equal(ref.current === button('tool'), true, 'it hands over its element');
  assert.equal(button('plain').hasAttribute('class'), false, 'a plain button has no class to style it by');
  for (const id of ['tool', 'plain', 'off']) {
    button(id).click();
  }
  assert.deepEqual(log, ['tool'], 'a disabled button does nothing, and none of these sends the form');
  assert.equal(button('off').disabled, true);
  button('send').click();
  assert.deepEqual(log, ['tool', 'submit']);
});
