// Goal: a window whose languages load in parts reads as if it held them whole. English's start part is there at once; the
// rest loads once, in the language on screen only; English's rest is asked for when a translation is missing, with an
// ellipsis in its place until it arrives and everything drawn again then; a language that cannot be loaded leaves English,
// whole; a key no part has still asserts, and an outside key is known only when its text is here.
// Method: the store, bundled through the renderer's bundler, over hand-made catalogs behind importers that count their
// calls; its English view is read through the real translator (shared/core/i18n/catalog.ts), as the interface reads it.
import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import type * as CatalogPartsModule from '../../../../src/lib/i18n/catalogParts.ts';
import type { Catalog, CatalogIssue, Translate } from '../../../../shared/core/i18n/catalog.ts';
import type { Locale } from '../../../../shared/core/i18n/locales.ts';
import { createTranslator } from '#dist/shared/core/i18n/catalog.js';
import { LOCALES } from '#dist/shared/core/i18n/locales.js';
import loadRenderer from '../../../helpers/rendererModule.ts';

function isCatalogParts(value: unknown): value is typeof CatalogPartsModule {
  return typeof value === 'object' && value !== null && 'createCatalogStore' in value;
}
const loaded = loadRenderer('src/lib/i18n/catalogParts.ts');
assert.ok(isCatalogParts(loaded));
const { createCatalogStore } = loaded;

const START: Catalog = { 'start.open': 'Open' };
const REST: Catalog = { 'edit.undo': 'Undo', 'edit.files': { one: '{count} file', other: '{count} files' } };
const SPANISH = { start: { 'start.open': 'Abrir' }, rest: { 'edit.undo': 'Deshacer' } } as const;

type Parts = Readonly<Record<CatalogPartsModule.CatalogPart, () => Promise<{ readonly messages: Catalog }>>>;

/** A store over the catalogs above, and which parts were imported. `broken` parts fail to import. */
function storeOver(broken: readonly string[] = []): { readonly store: CatalogPartsModule.CatalogStore; readonly imported: string[] } {
  const imported: string[] = [];
  const part = (id: string, messages: Catalog) => (): Promise<{ readonly messages: Catalog }> => {
    imported.push(id);
    return broken.includes(id) ? Promise.reject(new Error('gone')) : Promise.resolve({ messages });
  };
  const parts = (locale: Locale): Parts => ({
    start: part(`${locale}:start`, locale === 'en' ? START : SPANISH.start),
    rest: part(`${locale}:rest`, locale === 'en' ? REST : SPANISH.rest),
  });
  const importers = {
    en: parts('en'),
    es: parts('es'),
    fr: parts('fr'),
    de: parts('de'),
    'pt-BR': parts('pt-BR'),
    it: parts('it'),
    nl: parts('nl'),
    pl: parts('pl'),
    tr: parts('tr'),
    ru: parts('ru'),
    id: parts('id'),
    hi: parts('hi'),
    ar: parts('ar'),
    he: parts('he'),
    ja: parts('ja'),
    ko: parts('ko'),
    'zh-CN': parts('zh-CN'),
    'zh-TW': parts('zh-TW'),
  } as const satisfies Record<Locale, Parts>;
  assert.equal(Object.keys(importers).length, LOCALES.length);
  return { store: createCatalogStore(START, importers), imported };
}

function translatorFor(store: CatalogPartsModule.CatalogStore, locale: Locale, catalog: Catalog, issues: CatalogIssue[] = []): Translate<string> {
  return createTranslator<string>({ locale, catalog, fallback: store.english, onIssue: (issue) => issues.push(issue) });
}

test('English starts with its start part, and holds the rest once it is loaded', async () => {
  const { store, imported } = storeOver();
  const translate = translatorFor(store, 'en', store.english);
  assert.equal(translate('start.open'), 'Open');
  assert.equal(store.englishReady(), undefined, 'nothing else is wanted yet');
  assert.deepEqual(imported, []);
  await Promise.all([store.loadRest('en'), store.loadRest('en')]);
  assert.deepEqual(imported, ['en:rest'], 'imported once');
  assert.equal(translate('edit.files', { count: 2 }), '2 files');
  assert.throws(() => translate('edit.nothing'), /not an English message/);
});

test('another language loads only its own parts, and only those that are wanted', async () => {
  const { store, imported } = storeOver();
  const start = await store.load('es');
  assert.ok(start.ok);
  const translate = translatorFor(store, 'es', start.value);
  assert.equal(translate('start.open'), 'Abrir');
  assert.deepEqual(imported, ['es:start']);
  await store.loadRest('es');
  assert.equal(translate('edit.undo'), 'Deshacer', 'the catalog handed over earlier has grown');
  assert.deepEqual(imported, ['es:start', 'es:rest'], 'no English text was loaded beside it');
  assert.equal(translatorFor(store, 'en', store.english)('edit.undo'), 'Deshacer', 'code fixed to English says it as the screen does');
});

test('a missing translation asks for English and is drawn again when it arrives', async () => {
  const { store, imported } = storeOver();
  await store.loadRest('es');
  const spanish = await store.load('es');
  assert.ok(spanish.ok);
  const issues: CatalogIssue[] = [];
  const translate = translatorFor(store, 'es', spanish.value, issues);
  const arrived = new Promise<void>((resolve) => {
    store.subscribe(resolve);
  });
  assert.equal(Object.hasOwn(store.english, 'edit.files'), false, 'its text is not here yet');
  assert.equal(translate('edit.files', { count: 1 }), '…');
  assert.deepEqual(issues, [{ kind: 'missing-key', locale: 'es', key: 'edit.files' }]);
  await arrived;
  assert.equal(translate('edit.files', { count: 1 }), '1 file');
  assert.equal(Object.hasOwn(store.english, 'edit.files'), true);
  assert.equal(imported.filter((id) => id === 'en:rest').length, 1);
});

test('a language that cannot be loaded leaves English, whole, and is asked for again next time', async () => {
  const { store, imported } = storeOver(['es:rest']);
  await store.loadRest('es');
  assert.equal(translatorFor(store, 'en', store.english)('edit.undo'), 'Undo');
  const again = await store.load('es');
  assert.equal(again.ok, false);
  assert.equal(imported.filter((id) => id === 'es:rest').length, 2);
});

test('going back to English waits for the parts the window uses', async () => {
  const { store } = storeOver();
  await store.loadRest('es');
  const ready = store.englishReady();
  assert.ok(ready !== undefined, 'English is not whole yet');
  await ready;
  assert.equal(translatorFor(store, 'en', store.english)('edit.undo'), 'Undo');
  assert.equal(store.englishReady(), undefined);
});

test('when no language can be loaded, the code that needs the words is told', async () => {
  const { store } = storeOver(['es:rest', 'en:rest']);
  await assert.rejects(store.loadRest('es'), /Could not load the en catalog/);
});
