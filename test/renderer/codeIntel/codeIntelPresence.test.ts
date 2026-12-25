// Goal: the host is told when the last code editor a person can see goes, by closing or by being hidden, and a hidden
// editor asks code intelligence nothing, so that the process that serves editors is not kept for nobody.
// Method: real CodeMirror editors with the extension in jsdom, over a stand-in bridge that records what was asked and an
// IntersectionObserver the test moves by hand, which is how the browser says whether an editor is on screen.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { afterAll, beforeAll, test } from 'vite-plus/test';
import type * as EditorModule from '../../helpers/codeIntelEditor.ts';
import loadRendererModule from '../../helpers/rendererModule.ts';
import { waitFor } from '../../helpers/waitFor.mts';

const asked: string[] = [];
const observers = new Map<Element, (isIntersecting: boolean) => void>();

class Observer {
  constructor(private readonly report: (entries: readonly { readonly isIntersecting: boolean }[]) => void) {}
  observe(target: Element): void {
    observers.set(target, (isIntersecting) => this.report([{ isIntersecting }]));
  }
  disconnect(): void {}
}

/** What the test takes of jsdom, which ships no types. */
interface JsdomModule {
  readonly JSDOM: new (html: string, options: { readonly pretendToBeVisual: boolean }) => { readonly window: { readonly document: Document } };
}
const isJsdom = (value: unknown): value is JsdomModule => typeof value === 'object' && value !== null && 'JSDOM' in value;
const isEditorModule = (value: unknown): value is typeof EditorModule => typeof value === 'object' && value !== null && 'codeIntelExtension' in value;

const loadedJsdom: unknown = createRequire(import.meta.url)('jsdom');
assert.ok(isJsdom(loadedJsdom));
const { window: page } = new loadedJsdom.JSDOM('<!doctype html><body></body>', { pretendToBeVisual: true });
const installed: Record<string, unknown> = {
  window: page,
  document: page.document,
  MutationObserver: Reflect.get(page, 'MutationObserver'),
  IntersectionObserver: Observer,
};
const earlier = new Map<string, PropertyDescriptor | undefined>();
// Loaded once the browser's globals are there: CodeMirror reads them as it loads.
let editorModule: typeof EditorModule;

beforeAll(() => {
  for (const [name, value] of Object.entries(installed)) {
    earlier.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  Reflect.set(page, 'avb', {
    codeIntel: (request: { readonly query: { readonly kind: string; readonly editors?: string } }) => {
      asked.push(request.query.editors === undefined ? request.query.kind : `editors ${request.query.editors}`);
      return Promise.resolve(request.query.kind === 'diagnostics' ? { kind: 'diagnostics', diagnostics: [] } : { kind: 'unavailable' });
    },
  });
  const loaded = loadRendererModule('test/helpers/codeIntelEditor.ts');
  assert.ok(isEditorModule(loaded));
  editorModule = loaded;
});

afterAll(() => {
  for (const [name, descriptor] of earlier) {
    if (descriptor === undefined) {
      Reflect.deleteProperty(globalThis, name);
    } else {
      Object.defineProperty(globalThis, name, descriptor);
    }
  }
});

function editor(): { readonly view: EditorModule.EditorView; readonly shown: (isIntersecting: boolean) => void } {
  const { codeIntelExtension, EditorState, EditorView } = editorModule;
  const extension = codeIntelExtension({ required: () => 'required' }, () => ({ projectPath: '/site', path: 'src/a.ts' }));
  const view = new EditorView({ state: EditorState.create({ doc: 'const a = 1;', extensions: extension }), parent: page.document.body });
  return { view, shown: (isIntersecting) => observers.get(view.dom)?.(isIntersecting) };
}

const presence = (): string[] => asked.filter((entry) => entry.startsWith('editors'));

test('only the first and the last visible editor are told about', () => {
  const first = editor();
  const second = editor();
  assert.deepEqual(presence(), [], 'an editor not yet seen counts for nothing');
  first.shown(true);
  second.shown(true);
  assert.deepEqual(presence(), ['editors some']);
  first.view.destroy();
  assert.deepEqual(presence(), ['editors some']);
  second.shown(false);
  assert.deepEqual(presence(), ['editors some', 'editors none']);
  second.view.destroy();
  assert.deepEqual(presence(), ['editors some', 'editors none'], 'closing a hidden editor says nothing new');
});

test('a hidden editor asks nothing, and is checked again when it is seen', async () => {
  asked.length = 0;
  const { view, shown } = editor();
  shown(false);
  view.dispatch({ changes: { from: 0, insert: '\n' } });
  view.dispatch({ changes: { from: 0, insert: '\n' } });
  // The check runs after a rest; a visible editor beside it shows that the rest has passed.
  const other = editor();
  other.shown(true);
  await waitFor({ what: 'the visible editor to be checked', read: () => asked, until: (entries) => entries.includes('diagnostics') });
  assert.equal(asked.filter((entry) => entry === 'diagnostics').length, 1);
  shown(true);
  await waitFor({
    what: 'the editor seen again to be checked',
    read: () => asked.filter((entry) => entry === 'diagnostics').length,
    until: (count) => count === 2,
  });
  view.destroy();
  other.view.destroy();
  assert.equal(presence().at(-1), 'editors none');
});
