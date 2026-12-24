// Goal: Studio's place lives in the `/studio` URL. A good location survives the round trip,
// the URL is never trusted (each malformed value falls back on its own), a file the project
// lacks opens the home page, and the editor's navigation writes and restores the URL.
// Method: the pure parser directly, then the real route over an in-memory history.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryHistory } from '@tanstack/react-router';
import {
  HOME_FILE,
  parseEditorLocation,
  parseSearchString,
  resolveLocation,
  searchOf,
  stringifySearch,
  type EditorLocation,
} from '../src/features/project/editorLocation';
import { createStudioRouter, locationStore, studioHistory } from '../src/features/project/studioRouter';
import { openedLocation } from '../src/features/project/editorNavigation';

const home: EditorLocation = { open: { kind: 'page', file: HOME_FILE } };
const parse = (query: string) => parseEditorLocation(parseSearchString(query));

test('a full location round-trips through the query string', () => {
  const full: EditorLocation = {
    open: { kind: 'source', file: 'src/components/Card.astro', page: 'src/pages/about.astro', focus: { path: '0.1', occurrence: 2 } },
    entry: '/docs/intro',
    panel: 'collections',
    tab: 'style',
    device: 'bp-1',
    element: { id: 'n0.2.1', occurrence: 3 },
    cms: { kind: 'remote', connection: 'abc', collection: 'blog', item: 'one & two', settings: false },
  };
  assert.deepEqual(parse(stringifySearch(searchOf(full))), full);
  for (const cms of [
    { kind: 'data', rel: 'src/data/a.json', settings: true },
    { kind: 'content', name: '123' },
  ] as const) {
    assert.deepEqual(parse(stringifySearch(searchOf({ ...home, panel: 'closed', cms }))), { ...home, panel: 'closed', cms });
  }
  assert.equal(stringifySearch(searchOf(home)), '');
  assert.equal(stringifySearch(searchOf({ open: { kind: 'page', file: 'src/pages/about.astro' }, panel: 'pages' })), '?file=src/pages/about.astro&panel=pages');
});

test('each malformed value falls back alone and unknown keys are ignored', () => {
  for (const file of ['', '/etc/passwd', 'src/../secret', 'src//a.astro', 'https://x.test/a', 'src\\a.astro', 'public/a.svg', `src/${'a'.repeat(1000)}`]) {
    assert.deepEqual(parse(`file=${encodeURIComponent(file)}&panel=pages`), { ...home, panel: 'pages' }, file);
  }
  assert.deepEqual(parse('panel=nope&tab=x&device=a%20b&el=<x>&entry=//evil.test&cms=data&extra=1&__proto__=2'), home);
  assert.deepEqual(parse('cms=remote&source=abc'), home);
  assert.deepEqual(parse('cms=data&source=src/../x'), home);
  assert.deepEqual(parse('el=n1&occ=-4'), { ...home, element: { id: 'n1', occurrence: 0 } });
  assert.deepEqual(parse('el=n1&occ=99999999999'), { ...home, element: { id: 'n1', occurrence: 0 } });
  assert.deepEqual(parse('panel=toString'), home);
  assert.deepEqual(parse(`el=${'n'.repeat(4001)}&device=${'d'.repeat(201)}`), home);
  assert.deepEqual(parse('file=src/components/A.astro&page=src/components/B.astro').open, {
    kind: 'source',
    file: 'src/components/A.astro',
    page: HOME_FILE,
  });
  assert.deepEqual(parseEditorLocation(undefined), home);
  assert.deepEqual(parseEditorLocation({ file: 7, panel: ['pages'] }), home);
});

test('a file the project lacks opens the home page', () => {
  const project = { pages: [HOME_FILE], components: [{ file: 'src/components/A.astro' }], collections: [] };
  assert.deepEqual(resolveLocation(parse('file=src/pages/gone.astro&el=n1&panel=pages&device=custom'), project), { ...home, panel: 'pages' });
  assert.deepEqual(resolveLocation(parse('file=src/components/A.astro&page=src/pages/gone.astro'), project).open, {
    kind: 'source',
    file: 'src/components/A.astro',
    page: HOME_FILE,
  });
});

// Under Node the router package is its server build, whose `navigate` does nothing. The
// address still comes from the real route: built and validated by the router, then pushed.
function editorAt(url: string) {
  const history = createMemoryHistory({ initialEntries: [url] });
  const router = createStudioRouter(history, () => null);
  const store = locationStore({
    history,
    navigate: async ({ to, search, replace }) => {
      const { href } = router.buildLocation({ to, search });
      history[replace ? 'replace' : 'push'](href);
    },
  });
  return { history, store };
}

test('navigation writes search parameters, and Back and Forward restore the place', () => {
  const { history, store } = editorAt('/studio');
  store.write((current) => openedLocation(current, 'src/pages/about.astro', undefined), 'push');
  assert.equal(history.location.href, '/studio?file=src/pages/about.astro');
  store.write((current) => ({ ...current, panel: 'pages' }), 'push');
  store.write((current) => ({ ...current, device: 'phone', element: { id: 'n0.1', occurrence: 0 } }), 'replace');
  assert.equal(history.location.href, '/studio?file=src/pages/about.astro&panel=pages&device=phone&el=n0.1');
  // A component opens over the page, and the element stays behind with its file.
  store.write((current) => openedLocation(current, 'src/components/A.astro', undefined), 'push');
  assert.deepEqual(store.read().open, { kind: 'source', file: 'src/components/A.astro', page: 'src/pages/about.astro' });
  assert.equal(store.read().element, undefined);
  let traversals = 0;
  store.onTraversal(() => traversals++);
  history.back();
  assert.equal(store.read().element?.id, 'n0.1');
  history.back();
  assert.equal(store.read().panel, undefined);
  assert.equal(store.read().open.file, 'src/pages/about.astro');
  history.forward();
  assert.equal(store.read().panel, 'pages');
  assert.equal(traversals, 3);
  // Returning to an address visited before is still written.
  store.write(() => home, 'push');
  assert.equal(history.location.href, '/studio');
});

test('a given URL restores the place; a demo host names the first page', () => {
  const { store } = editorAt('/studio?file=src/pages/about.astro&panel=history&tab=style&junk=1');
  assert.deepEqual(store.read(), { open: { kind: 'page', file: 'src/pages/about.astro' }, panel: 'history', tab: 'style' });
  const host = {
    initialFile: () => 'src/pages/docs/[...slug].astro',
    initialRoute: () => '/docs/intro',
    opened: () => undefined,
    listen: () => () => undefined,
    leave: () => false,
  };
  const demo = locationStore({ history: studioHistory(host, '/docs/intro/'), navigate: async () => undefined });
  assert.deepEqual(demo.read(), { open: { kind: 'page', file: 'src/pages/docs/[...slug].astro' }, entry: '/docs/intro' });
});
