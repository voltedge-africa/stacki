// Goal: undo in a Variables field undoes the saved change once the value is committed, so the field and the file agree,
// while typing the file does not hold is still the field's to undo.
// Method: the sheet's cell is mounted in JSDOM over a one-value file with its own undo history, writing through the
// sheet's own save lane, with writes that can be held back as a slow disk would. The test types in the field and presses
// keys as a person does. The editor's side is its two real routes: a window listener that takes a
// history key nobody claimed (Studio's useEditorKeys), and the question Desktop's key and menu routes ask the focused
// field (appUndoField, stepRichHistory).
import { beforeEach, test } from 'vite-plus/test';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { buildSync } = require('esbuild');
const { JSDOM } = require('jsdom');
require('../../helpers/browserGlobals.js');
const { ROOT, repoPath } = require('../../helpers/sources.js');

const output = repoPath('node_modules/.stacki-test/vars-field-undo.cjs');
fs.mkdirSync(path.dirname(output), { recursive: true });
buildSync({
  stdin: {
    contents: `
      export { default as VariableCell } from './src/features/variables/VariableCell';
      export { stepRichHistory } from './src/editor/canvasTextFocus';
      export { appUndoField } from './src/editor/appUndoField';
      export { historyStepOfPress } from './shared/properties/keyPress';
      export { createVariableSaves } from './src/features/variables/liveVariableEdits';
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  outfile: output,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  jsx: 'automatic',
  loader: { '.css': 'empty' },
  external: ['react', 'react-dom', 'react/jsx-runtime', 'react-dom/client'],
  logLevel: 'silent',
});
const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true });
global.window = dom.window;
for (const name of ['document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'Element', 'Node', 'CustomEvent', 'MutationObserver']) {
  global[name] = dom.window[name];
}
global.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
global.cancelAnimationFrame = dom.window.cancelAnimationFrame.bind(dom.window);
global.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
global.IS_REACT_ACT_ENVIRONMENT = true;
// The bridge: a subscription returns its unsubscribe, a call answers with nothing.
dom.window.avb = new Proxy(
  {},
  { get: (_target, name) => (typeof name === 'string' && name.startsWith('on') ? () => () => {} : async () => ({ entries: [], variables: [] })) },
);
const React = require('react');
const { act } = React;
const { VariableCell, stepRichHistory, appUndoField, historyStepOfPress, createVariableSaves } = require(output);
const root = require('react-dom/client').createRoot(document.getElementById('root'));

const BEFORE = '#c6fb50';
const AFTER = '#123456';
// The file's one value, every write to it, and the editor's history of those writes.
let file;
let mounts = 0;

function cellOf(value) {
  return { name: '--brand', value, file: 'base.css', column: 'root', selector: ':root', valueStart: 0, valueEnd: value.length };
}
function Sheet({ initial }) {
  const [value, setValue] = React.useState(initial);
  file.set = setValue;
  const [lanes] = React.useState(() =>
    createVariableSaves(async (cell, next) => {
      if (file.held !== undefined) {
        await new Promise((resolve) => file.held.push(resolve));
      }
      file.writes.push(next);
      file.past.push(cell.value);
      file.future = [];
      file.value = next;
      setValue(next);
      return true;
    }),
  );
  return React.createElement(VariableCell, { cell: cellOf(value), onSave: lanes.save });
}
window.addEventListener('keydown', (event) => {
  const step = historyStepOfPress(event);
  if (step === undefined || event.defaultPrevented) {
    return;
  }
  event.preventDefault();
  const [from, to] = step === 'undo' ? [file.past, file.future] : [file.future, file.past];
  const value = from.pop();
  if (value === undefined) {
    return;
  }
  to.push(file.value);
  file.value = value;
  file.steps.push(step);
  file.set(value);
});

const field = () => document.querySelector('[role="textbox"]');
const shown = () => field().textContent.replace(/\u200B/g, '');
const type = (text) =>
  act(async () => {
    field().dispatchEvent(new window.InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText' }));
    field().textContent = text;
    field().dispatchEvent(new window.InputEvent('input', { bubbles: true, inputType: 'insertText' }));
  });
// True when something claimed the key: the field for itself, or the editor's listener.
async function press(key, modifiers = {}) {
  const event = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifiers });
  await act(async () => {
    field().dispatchEvent(event);
  });
  return event.defaultPrevented;
}
const undo = () => press('z', { ctrlKey: true });
const redo = () => press('Z', { ctrlKey: true, shiftKey: true });
const enter = () => press('Enter');
const leave = () =>
  act(async () => {
    field().blur();
  });

async function open(initial) {
  // `held` is undefined while writes land at once, and the releases of held writes otherwise.
  file = { value: initial, writes: [], past: [], future: [], steps: [], set: undefined, held: undefined };
  await act(async () => root.render(React.createElement(Sheet, { key: (mounts += 1), initial })));
  await act(async () => {
    field().focus();
  });
}
beforeEach(() => open(BEFORE));

// Lets every held write land, in order, including the ones queued behind it.
async function land() {
  for (let round = 0; file.held.length > 0; round += 1) {
    assert.ok(round < 20, 'held writes drain');
    await act(async () => {
      file.held.shift()();
    });
  }
}
// An arrow pressed and released with the caret after the first digit.
async function arrow(key) {
  await act(async () => {
    const text = document.createTreeWalker(field(), window.NodeFilter.SHOW_TEXT).nextNode();
    window.getSelection().collapse(text, 1);
  });
  await press(key);
  await act(async () => {
    field().dispatchEvent(new window.KeyboardEvent('keyup', { key, bubbles: true }));
  });
}

test('after Enter, undo and redo step the file, the field follows and keeps focus, and leaving writes nothing', async () => {
  await type(AFTER);
  await enter();
  assert.equal(file.value, AFTER);
  assert.equal(appUndoField(field(), 'undo'), true);

  await undo();
  assert.deepEqual(file.steps, ['undo']);
  assert.equal(file.value, BEFORE);
  assert.equal(shown(), BEFORE);
  assert.equal(document.activeElement, field());

  await redo();
  assert.deepEqual(file.steps, ['undo', 'redo']);
  assert.equal(shown(), AFTER);

  await press('z', { ctrlKey: true });
  await press('y', { ctrlKey: true });
  assert.deepEqual(file.steps, ['undo', 'redo', 'undo', 'redo']);
  await leave();
  assert.deepEqual(file.writes, [AFTER]);
  assert.equal(file.value, AFTER);
});

test('typing the file does not hold is undone in the field, and the next undo steps the file', async () => {
  await type(AFTER);
  await enter();
  await type('#999999');
  assert.equal(appUndoField(field(), 'undo'), false);

  await undo();
  assert.equal(shown(), AFTER, 'typing straight after Enter undoes back to the committed value');
  assert.deepEqual(file.steps, []);

  assert.equal(appUndoField(field(), 'redo'), false, 'the undone typing is the field’s to bring back');
  await redo();
  assert.equal(shown(), '#999999');
  await undo();

  await undo();
  assert.deepEqual(file.steps, ['undo']);
  assert.equal(shown(), BEFORE);
  await leave();
  assert.deepEqual(file.writes, [AFTER]);
});

test('the Edit menu gets the same answer as the keys', async () => {
  await type(AFTER);
  await enter();
  assert.equal(stepRichHistory('undo'), false, 'nothing uncommitted: the menu goes on to the editor’s history');

  await type('#999999');
  let taken;
  await act(async () => {
    taken = stepRichHistory('undo');
  });
  assert.equal(taken, true);
  assert.equal(shown(), AFTER);
  assert.equal(stepRichHistory('undo'), false);
});

test('stepping up and back down before the first write lands writes the old value back', async () => {
  await open('10px');
  file.held = [];
  await arrow('ArrowUp');
  await arrow('ArrowDown');
  assert.equal(shown(), '10px');
  await land();
  assert.deepEqual(file.writes, ['11px', '10px']);
  assert.equal(file.value, '10px');
  assert.equal(shown(), '10px');
});

test('the old value typed back just after Enter is written', async () => {
  file.held = [];
  await type(AFTER);
  await enter();
  await type(BEFORE);
  await enter();
  await land();
  assert.deepEqual(file.writes, [AFTER, BEFORE]);
  assert.equal(shown(), BEFORE);
});

test('undo while the write is on its way stays in the field, and leaving makes the file agree', async () => {
  file.held = [];
  await type(AFTER);
  await enter();
  assert.equal(appUndoField(field(), 'undo'), false, 'the editor has no step for this write yet');
  await undo();
  assert.equal(shown(), BEFORE);
  assert.deepEqual(file.steps, []);
  await land();
  assert.equal(shown(), BEFORE);
  await leave();
  await land();
  assert.equal(file.value, BEFORE);
  assert.equal(shown(), BEFORE);
});

test('the Enter that ends an IME composition saves nothing', async () => {
  await type(AFTER);
  await press('Enter', { isComposing: true });
  assert.deepEqual(file.writes, []);
  await enter();
  assert.deepEqual(file.writes, [AFTER]);
});
