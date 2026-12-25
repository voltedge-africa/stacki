// Goal: what other browsers do differently from Chromium ends in the same result. A point of the page names its caret
// through whichever of the two calls the browser has; a WebKit pinch reaches the canvas as the wheel Chromium sends;
// a copy the browser refuses is tried by the shell's system clipboard and then on a press, and is a failure only when
// the person turns it down.
// Methodology: the modules over small stand-ins for the document, the window and the clipboard. What real engines do
// with them was looked at by hand; the browser suites (test/electron/http/browser*.test.ts) run in Chromium.
import assert from 'node:assert/strict';
import { test, type TestContext } from 'vite-plus/test';
import type * as CaretModule from '../../../shared/drawing/caretAt.ts';
import type * as RefusedModule from '../../../src/features/hostAsk/refusedCopies.ts';
import type * as PinchModule from '../../../src/lib/pinchAsWheel.ts';
import loadRendererModule from '../../helpers/rendererModule.ts';

const has = (value: unknown, name: string): boolean => typeof value === 'object' && value !== null && name in value;
const isCaret = (value: unknown): value is typeof CaretModule => has(value, 'caretRangeAt');
const isPinch = (value: unknown): value is typeof PinchModule => has(value, 'sendPinchAsWheel');
const isRefused = (value: unknown): value is typeof RefusedModule => has(value, 'catchRefusedCopies');
const [caret, pinch, refused] = ['shared/drawing/caretAt.ts', 'src/lib/pinchAsWheel.ts', 'src/features/hostAsk/refusedCopies.ts'].map(loadRendererModule);
assert.ok(isCaret(caret) && isPinch(pinch) && isRefused(refused));

/** A range that says where it was put. */
function rangeStandIn() {
  const range = {
    startContainer: '',
    startOffset: -1,
    collapsed: false,
    setStart: (node: string, offset: number) => Object.assign(range, { startContainer: node, startOffset: offset }),
    collapse: () => Object.assign(range, { collapsed: true }),
  };
  return range;
}

test('a caret is found through either call, and through neither there is none', () => {
  // The stand-ins have only what the module reads, so it is called without its parameter's type.
  const caretIn = (owner: object): unknown => Reflect.apply(caret.caretRangeAt, undefined, [owner, 4, 7]);
  assert.equal(caretIn({}), undefined);

  const made = rangeStandIn();
  const standard = { createRange: () => made, caretPositionFromPoint: (x: number, y: number) => ({ offsetNode: `text at ${x},${y}`, offset: 3 }) };
  assert.equal(caretIn(standard), made);
  assert.equal(made.startContainer, 'text at 4,7');
  assert.equal(made.startOffset, 3);
  assert.ok(made.collapsed);
  assert.equal(caretIn({ ...standard, caretPositionFromPoint: () => undefined }), undefined);

  const own = rangeStandIn();
  assert.equal(caretIn({ ...standard, caretRangeFromPoint: () => own }), own);
});

class Wheel extends Event {
  readonly deltaY: number;
  readonly ctrlKey: boolean;
  readonly clientX: number;
  constructor(kind: string, given: { readonly deltaY: number; readonly ctrlKey: boolean; readonly clientX: number }) {
    super(kind, { cancelable: true });
    this.deltaY = given.deltaY;
    this.ctrlKey = given.ctrlKey;
    this.clientX = given.clientX;
  }
}

test('a WebKit pinch is the wheel with Ctrl that the canvas zooms by', (context: TestContext) => {
  const before: unknown = Reflect.get(globalThis, 'WheelEvent');
  Reflect.set(globalThis, 'WheelEvent', Wheel);
  context.onTestFinished(() => void Reflect.set(globalThis, 'WheelEvent', before));
  const page = new EventTarget();
  let zoom = 1;
  page.addEventListener('wheel', (event) => {
    assert.ok(event instanceof Wheel && event.ctrlKey);
    assert.equal(event.clientX, 40);
    zoom *= Math.exp(-event.deltaY * 0.01);
  });
  const stop: unknown = Reflect.apply(pinch.sendPinchAsWheel, undefined, [page]);
  const gesture = (kind: string, scale: number): Event => {
    const event = Object.assign(new Event(kind, { cancelable: true }), { scale, clientX: 40, clientY: 30 });
    page.dispatchEvent(event);
    return event;
  };
  assert.ok(gesture('gesturestart', 1).defaultPrevented);
  gesture('gesturechange', 1.5);
  assert.ok(gesture('gesturechange', 2).defaultPrevented, 'the whole page must not zoom with it');
  assert.ok(Math.abs(zoom - 2) < 1e-9, `the canvas follows the fingers: ${String(zoom)}`);
  // The next pinch starts over.
  gesture('gesturestart', 1);
  gesture('gesturechange', 0.5);
  assert.ok(Math.abs(zoom - 1) < 1e-9);
  assert.ok(typeof stop === 'function');
  Reflect.apply(stop, undefined, []);
  gesture('gesturechange', 4);
  assert.ok(Math.abs(zoom - 1) < 1e-9);
});

/** A clipboard that takes a write only while `pressed`, as WebKit's does. */
function strictClipboard() {
  const state = { pressed: false, held: '' };
  class Strict {
    readonly state = state;
    writeText(text: string): Promise<void> {
      if (!this.state.pressed) {
        return Promise.reject(new Error('NotAllowedError'));
      }
      this.state.held = text;
      return Promise.resolve();
    }
  }
  return { clipboard: new Strict(), state };
}

const refuses = (): Promise<boolean> => Promise.resolve(false);

test('a refused copy is made on the press the person gives it', async () => {
  const { clipboard, state } = strictClipboard();
  const asked: string[] = [];
  refused.catchRefusedCopies(clipboard, {
    inShell: refuses,
    onPress: (text, copy) => {
      asked.push(text);
      state.pressed = true;
      return copy();
    },
  });
  await clipboard.writeText('a link');
  assert.equal(state.held, 'a link');
  assert.deepEqual(asked, ['a link']);
  // While a press counts, the browser copies and nobody is asked.
  await clipboard.writeText('another');
  assert.deepEqual(asked, ['a link']);
});

test('the shell copies through the system, and a copy the person turns down is a failure', async () => {
  const { clipboard, state } = strictClipboard();
  const shellHas: string[] = [];
  const stop = refused.catchRefusedCopies(clipboard, {
    inShell: (text) => Promise.resolve(shellHas.push(text) > 0),
    onPress: () => assert.fail('the shell had it already'),
  });
  await clipboard.writeText('from the shell');
  assert.deepEqual(shellHas, ['from the shell']);
  stop();

  const again = refused.catchRefusedCopies(clipboard, { inShell: refuses, onPress: refuses });
  await assert.rejects(clipboard.writeText('declined'), /NotAllowedError/);
  again();
  assert.equal(state.held, '');
});
