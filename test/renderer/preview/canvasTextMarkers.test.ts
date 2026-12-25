// Goal: the canvas text editor stays open when the preview re-renders around words that did not change. Each patch of
// the page takes the preview's marker comments out and puts new ones in, and a save lands a moment after the person has
// already double clicked the next text: an editor that took new markers for new words closed and lost what was typed.
// Method: the editor's text buffer over a jsdom heading, with the markers replaced as a patch replaces them
// (morphAnchors.ts `syncAnchors`, the module itself), then with a real change to the words around the typed ones.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { onTestFinished, test, vi } from 'vite-plus/test';
import type * as BufferModule from '../../../electron/preload/frameTextBuffer.ts';
import type * as AnchorsModule from '../../../electron/previewClient/morphAnchors.ts';
import loadRenderer from '../../helpers/rendererModule.ts';

function isBuffer(value: unknown): value is typeof BufferModule {
  return typeof value === 'object' && value !== null && 'createTextBuffer' in value;
}
function isAnchors(value: unknown): value is typeof AnchorsModule {
  return typeof value === 'object' && value !== null && 'syncAnchors' in value;
}

/** What the test takes of jsdom, which ships no types. */
interface JsdomModule {
  readonly JSDOM: new (html: string) => {
    readonly window: {
      readonly document: Document;
      readonly Node: typeof Node;
      readonly Text: typeof Text;
      readonly Element: typeof Element;
      readonly Comment: typeof Comment;
      close(): void;
    };
  };
}
const isJsdom = (value: unknown): value is JsdomModule => typeof value === 'object' && value !== null && 'JSDOM' in value;
const jsdom: unknown = createRequire(import.meta.url)('jsdom');
assert.ok(isJsdom(jsdom));
const { JSDOM } = jsdom;

const MARKUP = '<h3><!--avb-s:Heading.astro|0.0-->Edited slot <span>protected</span><!--avb-e:Heading.astro|0.0--></h3>';

function open() {
  const page = new JSDOM(`<body>${MARKUP}</body>`);
  onTestFinished(() => {
    vi.unstubAllGlobals();
    page.window.close();
  });
  for (const name of ['Node', 'Text', 'Element', 'Comment', 'document'] as const) {
    vi.stubGlobal(name, page.window[name]);
  }
  vi.stubGlobal('window', page.window);
  const buffers = loadRenderer('electron/preload/frameTextBuffer.ts');
  const anchors = loadRenderer('electron/previewClient/morphAnchors.ts');
  assert.ok(isBuffer(buffers) && isAnchors(anchors));
  const heading = page.window.document.querySelector('h3');
  const words = heading?.childNodes[1];
  assert.ok(heading && words instanceof page.window.Text);
  const buffer = buffers.createTextBuffer(heading, { runs: [[words]], primary: 0 });
  assert.ok(buffer);
  const patch = () => anchors.syncAnchors(page.window.document.body, new JSDOM(`<body>${MARKUP}</body>`).window.document.body);
  return { buffer, heading, patch };
}

test('new marker comments are no change to the words being typed in', () => {
  const { buffer, heading, patch } = open();
  const marker = heading.firstChild;
  patch();
  assert.notEqual(heading.firstChild, marker, 'the patch replaced the marker');
  assert.equal(buffer.intact(), true);
  assert.equal(buffer.restore().restored, true);
});

test('an element the page replaced beside the typed words still ends the edit', () => {
  const { buffer, heading } = open();
  const span = heading.querySelector('span');
  assert.ok(span);
  span.replaceWith(span.cloneNode(true));
  assert.equal(buffer.intact(), false);
  assert.equal(buffer.restore().restored, false);
});
