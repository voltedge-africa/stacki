// Goal: the native text of the main process (the usage notice, file pickers, failure sentences) follows the language the
// person chose, falls back to English instead of showing a key, and keeps its placeholders in every language.
// Method: the real loader and the real shipped catalogs run per locale. Negative space: unknown keys, missing parameters
// and a locale that fails to load. (The native menu rebuilt per locale is applicationMenu.test.ts.)
import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { MAIN_ENGLISH, loadMainLocale, setMainLocale, translateMain } from '#dist/electron/lib/mainLocale.js';
import { LOCALES } from '#dist/shared/core/i18n/locales.js';

const NON_ENGLISH = LOCALES.filter((locale) => locale !== 'en');

test('every main sentence formats in every locale with the same placeholders', async () => {
  for (const locale of NON_ENGLISH) {
    const loaded = await loadMainLocale(locale);
    assert.equal(loaded.locale, locale);
    assert.notEqual(loaded.translate('dialog.usage.title'), 'Anonymous Usage Counts', `${locale} translates the usage dialog`);
    const withVersion = loaded.translate('dialog.update.check.latest', { version: '9.9.9' });
    assert.ok(withVersion.includes('9.9.9'), `${locale} keeps {version}`);
    const failure = loaded.translate('error.documents.saveFailed', { file: 'a.astro', reason: 'disk full' });
    assert.ok(failure.includes('a.astro') && failure.includes('disk full'), `${locale} keeps both parameters`);
  }
});

test('an unknown key is a programmer error that crashes loudly, not a raw key on screen', () => {
  setMainLocale(MAIN_ENGLISH);
  // @ts-expect-error: the key is deliberately not in the catalog.
  assert.throws(() => translateMain('dialog.nothing.here'), /not an English message/);
});

test('a locale that cannot load leaves English dialogs', async () => {
  const warn = console.warn;
  console.warn = () => undefined;
  try {
    setMainLocale(await loadMainLocale('de', () => Promise.reject(new Error('missing'))));
    assert.equal(translateMain('dialog.usage.title'), 'Anonymous Usage Counts');
  } finally {
    console.warn = warn;
    setMainLocale(MAIN_ENGLISH);
  }
});
