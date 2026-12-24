// Goal: the one store helper (src/ui/createStore.ts) re-renders a reader only when the slice it
// selects changes, by Object.is or the equality it gives; tells every listener of every change,
// including one made from inside a listener; and its persisted kind parses what storage holds,
// reads bad text as the default, and keeps a value storage refused until another window writes.
// Method: bundle the real module with esbuild, render hooks into jsdom and count renders; drive the
// persisted store against a Map-backed localStorage that can be made to throw.
import { test } from 'vite-plus/test';
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const esbuild = require('esbuild');
const { JSDOM } = require('jsdom');
const { repoPath } = require('../../helpers/sources.js');

const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' });
global.window = dom.window;
global.document = dom.window.document;
global.IS_REACT_ACT_ENVIRONMENT = true;
const React = require('react');
const { createRoot } = require('react-dom/client');
const { act } = require('react');

const output = repoPath('node_modules/.stacki-test/create-store.cjs');
fs.mkdirSync(path.dirname(output), { recursive: true });
esbuild.buildSync({
  entryPoints: [repoPath('src/ui/createStore.ts')],
  outfile: output,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['react'],
  logLevel: 'silent',
});
const { createStore, createPersistedStore, useStoreSelector, shallow } = require(output);

async function render(element) {
  const root = createRoot(document.getElementById('root'));
  await act(async () => root.render(element));
  return async () => act(async () => root.unmount());
}

test('a reader renders again only when its slice changes', async () => {
  const store = createStore({ path: 'a', draft: '' });
  let renders = 0;
  const Reader = () => {
    renders += 1;
    return React.createElement(
      'span',
      undefined,
      useStoreSelector(store, (state) => state.path),
    );
  };
  const unmount = await render(React.createElement(Reader));
  assert.equal(renders, 1);
  await act(async () => store.update((state) => ({ ...state, draft: 'typed' })));
  assert.equal(renders, 1, 'another field changed');
  await act(async () => store.update((state) => ({ ...state, path: 'b' })));
  assert.equal(renders, 2);
  assert.equal(document.getElementById('root').textContent, 'b');
  await unmount();
});

test('an equality keeps a slice built anew from re-rendering', async () => {
  const store = createStore({ ids: [1, 2], other: 0 });
  let renders = 0;
  const Reader = () => {
    renders += 1;
    const slice = useStoreSelector(store, (state) => ({ count: state.ids.length }), shallow);
    return React.createElement('span', undefined, slice.count);
  };
  const unmount = await render(React.createElement(Reader));
  await act(async () => store.update((state) => ({ ...state, other: 1 })));
  assert.equal(renders, 1);
  await act(async () => store.update((state) => ({ ...state, ids: [1, 2, 3] })));
  assert.equal(renders, 2);
  await unmount();
});

test('an unchanged value tells no one, and a change made by a listener reaches that listener', () => {
  const store = createStore(undefined);
  const seen = [];
  const stop = store.subscribe(() => {
    seen.push(store.get());
    if (store.get() === 1) {
      store.set(2);
    }
  });
  store.set(undefined);
  assert.deepEqual(seen, []);
  store.set(1);
  assert.deepEqual(seen, [1, 2]);
  stop();
  store.set(3);
  assert.deepEqual(seen, [1, 2]);
});

function storage() {
  const backing = new Map();
  const broken = { reads: false, writes: false };
  const refuse = (flag) => {
    if (flag) {
      throw new Error('refused');
    }
  };
  global.localStorage = {
    getItem: (key) => (refuse(broken.reads), backing.has(key) ? backing.get(key) : undefined),
    setItem: (key, value) => (refuse(broken.writes), void backing.set(key, value)),
    removeItem: (key) => (refuse(broken.writes), void backing.delete(key)),
  };
  return { backing, broken };
}

const counted = (key) =>
  createPersistedStore({
    key,
    parse: (text) => {
      const value = text === undefined ? 0 : Number(text);
      if (!Number.isSafeInteger(value)) {
        throw new Error('not a count');
      }
      return value;
    },
    serialize: (value) => (value === 0 ? undefined : String(value)),
  });

test('a persisted value is parsed on read; unusable text is the default', () => {
  const { backing } = storage();
  backing.set('count', 'garbage');
  const store = counted('count');
  assert.equal(store.get(), 0);
  backing.set('count', '4');
  assert.equal(store.get(), 4);
  store.set(5);
  assert.equal(backing.get('count'), '5');
  store.set(0);
  assert.equal(backing.has('count'), false);
});

test('a value storage refuses is kept, until another window writes the entry', () => {
  const { backing, broken } = storage();
  backing.set('count', '1');
  const store = counted('count');
  let told = 0;
  store.subscribe(() => (told += 1));
  broken.writes = true;
  store.set(2);
  assert.equal(store.get(), 2, 'storage still says 1');
  broken.reads = true;
  assert.equal(store.get(), 2);
  assert.equal(told, 1);
  broken.reads = false;
  backing.set('count', '9');
  window.dispatchEvent(new window.StorageEvent('storage', { key: 'count' }));
  assert.equal(store.get(), 9);
  assert.equal(told, 2);
});
