// The code editors' variables: `--` offers the project's variables, and a
// whole value has the purple bind dot.
//
//   vp test run test/renderer/style/codeVariables.test.js
//
// Goal: every Style panel editor that edits CSS values as code offers the
// variables the Custom value box offers. The clip-path code had neither the
// `--` chooser nor the bind dot, because it is CodeMirror (CssCodeEditor's
// CodeEditor), not the token field the Custom value box wraps; the CSS Code
// rule editor was the same component with the same gap. Both now take their
// variables from CodeVariables.tsx through a required `variables` prop.
// Method: the scope rule (codeVariableScope.ts) is checked on its own, valid
// and invalid places to type a reference alike. Then the real CodeEditor, and
// the real clip-path editor, are bundled with a three-variable project and
// mounted in jsdom; typing is replayed as CodeMirror `input.type`
// transactions, and keys as keydown on the editor's content.

import { beforeAll, test } from 'vite-plus/test';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { build } = require('esbuild');
const { JSDOM } = require('jsdom');
const { ROOT, repoPath, stubSources } = require('../../helpers/sources.js');
const { waitFor } = require('../../helpers/waitFor.js');

// The editor runs its write throttle and selection read on one-shot window timers. Tracking
// them lets a test wait until none is pending instead of guessing how long they take.
function trackTimers(win) {
  const pending = new Set();
  const set = win.setTimeout.bind(win);
  const clear = win.clearTimeout.bind(win);
  win.setTimeout = (callback, ms, ...args) => {
    const id = set(() => {
      pending.delete(id);
      callback(...args);
    }, ms);
    pending.add(id);
    return id;
  };
  win.clearTimeout = (id) => {
    pending.delete(id);
    clear(id);
  };
  return pending;
}

// The project's variables: two sizes and a color, so a filter by property shows.
const VARIABLES_STUB = {
  'src/features/style/model/webflow.ts': () => ({
    contents: `
      // The CSS Code section's chips read the panel's keyword option tables, whose modules import these.
      export async function getProjectFontFamilies() { return []; }
      export async function getImageAssets() { return []; }
      export async function streamProjectVariables(onAdd) {
        onAdd({ name: 'accent', collection: 'Sizes', group: '', value: '2rem', binding: 'var(--accent)', type: 'Size' });
        onAdd({ name: 'brand', collection: 'Sizes', group: '', value: '1rem', binding: 'var(--brand)', type: 'Size' });
        onAdd({ name: 'ink', collection: 'Sizes', group: '', value: '#000', binding: 'var(--ink)', type: 'Color' });
        return [];
      }
    `,
    loader: 'js',
  }),
};

async function bundle(name, contents) {
  const output = repoPath(`node_modules/.stacki-test/${name}.cjs`);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  await build({
    stdin: { contents, resolveDir: ROOT, loader: 'ts' },
    outfile: output,
    bundle: true,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime'],
    loader: { '.css': 'empty' },
    logLevel: 'silent',
    plugins: [stubSources('stub-variables', VARIABLES_STUB)],
  });
  delete require.cache[output];
  return require(output);
}

let editorModule;
beforeAll(async () => {
  editorModule = await bundle(
    'code-variables',
    `
    export { CodeEditor } from './src/features/style/components/CssCodeEditor';
    export { codeTypedVariableAt, codeSlotAt } from './src/features/style/model/codeVariableScope';
    export { EditorView } from '@codemirror/view';
    export { registerPopupLayer } from './src/ui/popupOwnership';
  `,
  );
});

const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/', pretendToBeVisual: true });
require('../../helpers/popupDom').installPopupDOM(dom.window);
global.window = dom.window;
global.document = dom.window.document;
global.navigator = dom.window.navigator;
for (const name of [
  'Element',
  'HTMLElement',
  'Node',
  'Text',
  'Range',
  'MutationObserver',
  'getComputedStyle',
  'KeyboardEvent',
  'MouseEvent',
  'DOMParser',
  'Window',
]) {
  global[name] = dom.window[name];
}
global.requestAnimationFrame = (callback) => setTimeout(callback, 0);
global.cancelAnimationFrame = clearTimeout;
global.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
dom.window.ResizeObserver = global.ResizeObserver;
global.IS_REACT_ACT_ENVIRONMENT = true;

const React = require('react');
const { act } = React;
const { createRoot } = require('react-dom/client');

// One task boundary: queued effects, frames and updates land.
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
const settleUntil = (what, read, until) =>
  waitFor({
    what,
    read: async () => {
      await settle();
      return read();
    },
    until,
  });
const press = (element) => {
  element.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  element.dispatchEvent(new dom.window.MouseEvent('mouseup', { bubbles: true }));
  element.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
};
const pickerNames = () => [...document.querySelectorAll('.embed-editor_varpicker-item-name')].map((name) => name.textContent);
const viewIn = (EditorView, host) => {
  const element = host.querySelector('.cm-editor');
  assert.ok(element, 'the editor is mounted');
  const view = EditorView.findFromDOM(element);
  assert.ok(view, 'the editor has a view');
  return view;
};
// Typing as CodeMirror records it: an `input.type` transaction at the caret.
const typeInto = async (view, text) => {
  await act(async () => {
    const at = view.state.selection.main.head;
    view.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length }, userEvent: 'input.type' });
  });
  await settle();
};
const caretAt = async (view, at) => {
  await act(async () => {
    view.dispatch({ selection: { anchor: at }, userEvent: 'select' });
  });
};
const key = async (view, name) => {
  const event = new dom.window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true });
  await act(async () => view.contentDOM.dispatchEvent(event));
  return event;
};

async function mountEditor(variables, value) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const changes = [];
  await act(async () => {
    root.render(React.createElement(editorModule.CodeEditor, { value, ariaLabel: 'CSS', variables, onChange: (next) => changes.push(next) }));
  });
  await settle();
  const view = viewIn(editorModule.EditorView, host);
  const done = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  return { host, view, changes, done };
}

test('a reference is typed anywhere in a value, and only in a declaration value in a rule', () => {
  const { codeTypedVariableAt } = editorModule;
  const value = { kind: 'value', prop: 'clip-path' };
  const declarations = { kind: 'declarations' };
  const typedIn = (text, scope) => codeTypedVariableAt(text, text.length, scope);
  assert.deepEqual(typedIn('inset(var(--ac', value), { typed: { start: 6, end: 14, query: 'ac' }, prop: 'clip-path' });
  assert.equal(typedIn('inset(1rem', value), undefined, 'plain typing is not a reference');
  assert.equal(typedIn('a--', value), undefined, 'a name with -- in it is not a reference');
  assert.equal(typedIn('.a {\n  width: --', declarations)?.prop, 'width', 'a declaration value offers what fits its property');
  assert.equal(typedIn('.a { color: red; padding: calc(1rem + var(--', declarations)?.prop, 'padding');
  const custom = typedIn('.a {\n  --gap: --', declarations);
  assert.ok(custom, 'a custom property’s value is a value too');
  assert.equal(custom.prop, undefined, 'and it may hold a variable of any type');
  assert.equal(typedIn('.a {\n  --', declarations), undefined, 'a new custom property’s name is not a reference');
  assert.equal(typedIn('.a { width: 1rem; --', declarations), undefined, 'nor is one after a finished declaration');
  const selectorText = '.a:hover --';
  assert.equal(codeTypedVariableAt(`${selectorText} {}`, selectorText.length, declarations), undefined, 'a selector is not a declaration');
  assert.throws(() => codeTypedVariableAt('x', -1, value), /the caret is not before the text/);
  assert.throws(() => codeTypedVariableAt('x', 0.5, value), /the caret is a whole offset/);
});

test('the slot a pick would land in is the declaration value around the typed reference', () => {
  const { codeTypedVariableAt, codeSlotAt } = editorModule;
  const value = { kind: 'value', prop: 'color' };
  const declarations = { kind: 'declarations' };
  const slotIn = (text, scope, caret = text.length) => {
    const typed = codeTypedVariableAt(text, caret, scope);
    return typed === undefined ? undefined : codeSlotAt(text, typed, scope);
  };
  assert.deepEqual(slotIn('color-mix(in srgb, red --', value), { before: 'color-mix(in srgb, red ', after: '' }, 'inside a function, in a value editor');
  assert.deepEqual(slotIn('--', value), { before: '', after: '' }, 'the whole value');
  assert.deepEqual(
    slotIn('.a {\n  color: color-mix(in srgb, red --', declarations),
    { before: 'color-mix(in srgb, red ', after: '' },
    'only the declaration value, not the rule around it',
  );
  const text = '.a { width: calc(2rem * --); color: red; }';
  assert.deepEqual(slotIn(text, declarations, text.indexOf('--)') + 2), { before: 'calc(2rem * ', after: ')' }, 'what follows up to the semicolon');
  assert.equal(slotIn('.a { --gap: --', declarations), undefined, 'a custom property has no grammar to judge by');
});

test('typing -- in a value editor opens the chooser, filtered to the property, and Enter completes it', async () => {
  const { view, changes, done } = await mountEditor({ kind: 'value', prop: 'clip-path' }, 'inset(');
  await caretAt(view, view.state.doc.length);
  await typeInto(view, 'var(--');
  const picker = document.querySelector('.embed-editor_varpicker');
  assert.ok(picker, 'typing var(-- opens the chooser');
  assert.ok(!picker.querySelector('.embed-editor_varpicker-search'), 'it follows the typing, with no search box of its own');
  assert.deepEqual(pickerNames(), ['accent', 'brand'], 'sizes fit clip-path; the color does not');
  await typeInto(view, 'br');
  assert.deepEqual(pickerNames(), ['brand'], 'the list follows the typed name');
  const enter = await key(view, 'Enter');
  await settle();
  assert.ok(enter.defaultPrevented, 'the chooser takes Enter from the editor');
  assert.equal(view.state.doc.toString(), 'inset(var(--brand)', 'Enter completes the reference in place');
  assert.equal(changes.at(-1), 'inset(var(--brand)', 'and the change reaches the owner like typing');
  assert.ok(!document.querySelector('.embed-editor_varpicker'), 'the chooser closes');
  await done();
});

test('arrows move through the typed chooser, Escape puts it away, and a moved caret alone opens nothing', async () => {
  const { view, done } = await mountEditor({ kind: 'value', prop: 'clip-path' }, '');
  await typeInto(view, '--');
  const active = () => document.querySelector('.embed-editor_varpicker-item.is-active')?.textContent ?? '';
  assert.match(active(), /accent/, 'the first match is marked');
  await key(view, 'ArrowDown');
  assert.match(active(), /brand/, '↓ moves the mark');
  assert.equal(view.state.doc.toString(), '--', 'and leaves the text alone');
  const escape = await key(view, 'Escape');
  await settle();
  assert.ok(escape.defaultPrevented, 'Escape is the chooser’s');
  assert.ok(!document.querySelector('.embed-editor_varpicker'), 'Escape closes the chooser');
  assert.equal(view.state.doc.toString(), '--', 'and picks nothing');
  await caretAt(view, 0);
  await caretAt(view, 2);
  await settle();
  assert.ok(!document.querySelector('.embed-editor_varpicker'), 'moving the caret back to a reference does not reopen it');
  await done();
});

test('a value editor binds its whole value from the purple dot', async () => {
  const { host, view, changes, done } = await mountEditor({ kind: 'value', prop: 'clip-path' }, 'inset(0.5rem round 2rem)');
  const dot = host.querySelector('.embed-editor_varconnect.code-editor_frame > .embed-editor_varconnect-dot');
  assert.ok(dot, 'the dot sits in the editor’s frame, which shows it on hover');
  assert.equal(dot.getAttribute('aria-label'), 'Connect clip-path to a variable');
  await act(async () => press(dot));
  await settle();
  assert.ok(document.querySelector('.embed-editor_varpicker-search'), 'the dot opens the chooser with its search box');
  assert.deepEqual(pickerNames(), ['accent', 'brand'], 'filtered to the property');
  const brand = [...document.querySelectorAll('.embed-editor_varpicker-item')].find((item) => item.textContent.includes('brand'));
  await act(async () => press(brand));
  await settle();
  assert.equal(view.state.doc.toString(), 'var(--brand)', 'the whole value becomes the variable');
  assert.equal(changes.at(-1), 'var(--brand)');
  // Opened again, the dot marks the variable the value now is.
  await act(async () => press(dot));
  await settle();
  assert.match(document.querySelector('.embed-editor_varpicker-item.is-selected')?.textContent ?? '', /brand/);
  await act(async () => press(dot));
  await settle();
  await done();
});

test('dismissing the dot’s chooser by a press elsewhere leaves the code untouched and focus where it was pressed', async () => {
  const { host, view, changes, done } = await mountEditor({ kind: 'value', prop: 'clip-path' }, 'inset(0.5rem round 2rem)');
  const outside = document.createElement('div');
  document.body.appendChild(outside);
  const dot = host.querySelector('.embed-editor_varconnect.code-editor_frame > .embed-editor_varconnect-dot');
  await act(async () => press(dot));
  await settle();
  assert.ok(document.querySelector('.embed-editor_varpicker'), 'the chooser is open');
  // What a browser does with a press on a neutral area: the page takes the focus.
  await act(async () => {
    outside.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
    outside.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    document.activeElement?.blur?.();
  });
  await settleUntil(
    'the chooser to close',
    () => document.querySelector('.embed-editor_varpicker'),
    (picker) => picker === null,
  );
  assert.ok(!document.querySelector('.embed-editor_varpicker'), 'the chooser closed');
  assert.ok(!host.contains(document.activeElement), 'focus did not go back into the editor');
  assert.equal(view.state.doc.toString(), 'inset(0.5rem round 2rem)', 'the code is as it was');
  assert.deepEqual(changes, [], 'nothing was written');
  outside.remove();
  await done();
});

test('a rule editor offers variables in declaration values and has no bind dot', async () => {
  const { host, view, changes, done } = await mountEditor({ kind: 'declarations' }, '.a {\n  width: ');
  assert.ok(!host.querySelector('.embed-editor_varconnect-dot'), 'a whole rule has no one property to bind');
  await caretAt(view, view.state.doc.length);
  await typeInto(view, '--');
  assert.deepEqual(pickerNames(), ['accent', 'brand'], 'width takes sizes');
  await key(view, 'Tab');
  await settle();
  assert.equal(changes.at(-1), '.a {\n  width: var(--accent)', 'Tab takes the marked variable');
  await typeInto(view, ';\n  color: --');
  assert.deepEqual(pickerNames(), ['ink'], 'color takes colors');
  await key(view, 'Escape');
  await typeInto(view, ';\n  --');
  await settle();
  assert.ok(!document.querySelector('.embed-editor_varpicker'), 'a new custom property’s name opens nothing');
  await done();
});

test('a read-only editor offers nothing', async () => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(React.createElement(editorModule.CodeEditor, { value: '', ariaLabel: 'CSS', readOnly: true, variables: { kind: 'value', prop: 'width' } }));
  });
  await settle();
  assert.ok(!host.querySelector('.embed-editor_varconnect-dot'), 'no dot on a value that cannot change');
  const view = viewIn(editorModule.EditorView, host);
  await typeInto(view, '--');
  assert.ok(!document.querySelector('.embed-editor_varpicker'), 'and no chooser');
  await act(async () => root.unmount());
  host.remove();
});

test('the clip-path editor’s code has the dot and the chooser, and binding writes the whole clip-path', async () => {
  const clipModule = await bundle(
    'code-variables-clip-path',
    `
      export { default as ClipPath } from './src/features/style/clipPath/ClipPath';
      export { EditorView } from '@codemirror/view';
    `,
  );
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const writes = [];
  const pendingTimers = trackTimers(window);
  await act(async () => {
    root.render(
      React.createElement(clipModule.ClipPath, {
        onApply: (value) => writes.push(value),
        onClear: () => writes.push('clear'),
        hideClassPicker: true,
        initialValue: 'inset(0.5rem round 2rem)',
      }),
    );
  });
  // Past the editor's write throttle and its selection read: none of its timers is pending.
  await settleUntil(
    'the editor timers to run',
    () => pendingTimers.size,
    (count) => count === 0,
  );
  const code = host.querySelector('#clip-path_css-output');
  assert.ok(code, 'the code field is mounted');
  const frame = code.parentElement;
  assert.ok(frame?.classList.contains('code-editor_frame'), 'the code sits in the variables frame');
  const dot = frame.querySelector(':scope > .embed-editor_varconnect-dot');
  assert.ok(dot, 'the code has the bind dot');
  // The dot's corner is the visible box's corner only if they share the anchor:
  // the frame wears VariableConnect's positioned class, and the box it holds is
  // the editor itself, with nothing between them (see the CSS test below).
  assert.ok(frame.classList.contains('embed-editor_varconnect'), 'the frame is anchored as the Custom value field is');
  assert.equal(code.parentElement, dot.parentElement, 'the dot and the editor sit in the same positioned frame');
  assert.ok(code.classList.contains('code-editor'), 'the frame’s editor child is the padded `.code-editor` the frame resets');
  assert.ok(code.querySelector(':scope > .cm-editor'), 'and the visible box is its direct child');
  const view = viewIn(clipModule.EditorView, host);
  await caretAt(view, view.state.doc.length);
  await typeInto(view, ' var(--');
  assert.deepEqual(pickerNames(), ['accent', 'brand'], 'typing -- in the code opens the chooser');
  await key(view, 'Escape');
  await act(async () => press(dot));
  await settle();
  const accent = [...document.querySelectorAll('.embed-editor_varpicker-item')].find((item) => item.textContent.includes('accent'));
  await act(async () => press(accent));
  await settleUntil(
    'the write of the picked variable',
    () => [pendingTimers.size, writes.at(-1)],
    ([count, last]) => count === 0 && last === 'var(--accent)',
  );
  assert.equal(view.state.doc.toString(), 'var(--accent)', 'the code is the variable');
  assert.equal(writes.at(-1), 'var(--accent)', 'and the whole clip-path is written as it');
  await act(async () => root.unmount());
  host.remove();
});
