// Goal: the shared Switch and CheckBox behave as buttons a person can press, with Base UI underneath.
// Method: both are bundled as the editor bundles them, mounted in JSDOM and driven by click and key. What is pinned is the contract
// their callers and stylesheets rely on: one toggle per press (also through a wrapping label, where a hidden input could make it two),
// the role and state attributes the CSS selects on, no toggle while disabled, a press that still reaches the row around it once, and
// Enter toggling the checkbox, which Base UI would otherwise swallow. The page around a control hears no `input` or `change` from the
// hidden input Base UI keeps: apps listen for `change` on the kit's elements, and that input made every toggle count twice. The owner keeps the state: a refused toggle leaves the control as it was.
import { afterAll, test } from 'vite-plus/test';
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { buildSync } = require('esbuild');
const { JSDOM } = require('jsdom');
const { ROOT, repoPath } = require('../../helpers/sources.js');

const output = repoPath('node_modules/.stacki-test/switch-check-box.cjs');
fs.mkdirSync(path.dirname(output), { recursive: true });
buildSync({
  stdin: { contents: `export { Switch, SwitchRow } from './src/ui/Switch'; export { CheckBox } from './src/ui/CheckBox';`, resolveDir: ROOT, loader: 'ts' },
  outfile: output,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  jsx: 'automatic',
  loader: { '.css': 'empty' },
  external: ['react', 'react-dom', 'react/jsx-runtime'],
  logLevel: 'silent',
});
const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true });
global.window = dom.window;
for (const name of ['document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node', 'MouseEvent', 'getComputedStyle']) {
  global[name] = dom.window[name];
}
global.IS_REACT_ACT_ENVIRONMENT = true;
const React = require('react');
const { act } = React;
const root = require('react-dom/client').createRoot(document.getElementById('root'));
const { Switch, SwitchRow, CheckBox } = require(output);

const mount = (element) => act(async () => root.render(element));
const click = (element) => act(async () => element.click());
const control = (role) => document.querySelector(`button[role="${role}"]`);

for (const [role, Component] of [
  ['switch', Switch],
  ['checkbox', CheckBox],
]) {
  test(`a ${role} toggles once a press, says its state, and does nothing while disabled`, async () => {
    let toggles = 0;
    let rowPresses = 0;
    const draw = (props) =>
      mount(
        React.createElement(
          'div',
          { onClick: () => (rowPresses += 1) },
          React.createElement(Component, { label: 'Sounds', checked: false, onToggle: () => (toggles += 1), ...props }),
        ),
      );
    const heard = [];
    const listen = (event) => heard.push(event.type);
    document.body.addEventListener('input', listen);
    document.body.addEventListener('change', listen);
    await draw({});
    assert.equal(control(role).getAttribute('type'), 'button', 'it never submits a form');
    assert.equal(control(role).getAttribute('aria-checked'), 'false');
    await click(control(role));
    assert.equal(toggles, 1);
    assert.equal(rowPresses, 1, 'the row around it hears the press once');
    assert.deepEqual(heard, [], 'the hidden input tells the page nothing');
    document.body.removeEventListener('input', listen);
    document.body.removeEventListener('change', listen);
    assert.equal(control(role).getAttribute('aria-checked'), 'false', 'the owner kept it off, so it stays off');
    await draw({ checked: true });
    assert.equal(control(role).getAttribute('aria-checked'), 'true');
    await draw({ disabled: true });
    assert.equal(control(role).disabled, true);
    await click(control(role));
    assert.equal(toggles, 1, 'a disabled control is not pressed');
  });
}

test('a switch row toggles once from its text, and a group switch can read as mixed', async () => {
  let toggles = 0;
  await mount(React.createElement(SwitchRow, { label: 'Sounds', checked: false, mixed: true, onToggle: () => (toggles += 1) }));
  assert.equal(control('switch').getAttribute('aria-checked'), 'mixed');
  assert.equal(control('switch').getAttribute('aria-label'), 'Sounds');
  await click(document.querySelector('.ui-switch-row-label'));
  assert.equal(toggles, 1);
});

test('Enter reaches the checkbox as a press, and its tick is drawn only when it is ticked', async () => {
  const draw = (checked) => mount(React.createElement(CheckBox, { label: 'Every page', checked, onToggle: () => {} }));
  await draw(false);
  assert.equal(control('checkbox').querySelector('svg') ?? undefined, undefined);
  const enter = new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
  await act(async () => control('checkbox').dispatchEvent(enter));
  assert.equal(enter.defaultPrevented, false, 'the browser still turns Enter on a button into its click');
  await draw(true);
  assert.ok(control('checkbox').querySelector('.ui-check-box svg'));
});

afterAll(async () => {
  await act(async () => root.unmount());
});
