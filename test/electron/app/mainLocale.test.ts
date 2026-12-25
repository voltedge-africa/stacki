// Goal: the services speak the language the person chose (electron/lib/mainLocale.ts): English at once, another language
// after its two small catalogs load, English again if they cannot load or are corrupt. The preference mirrored from the
// page is a validated boundary value. (The native menu built from these catalogs is applicationMenu.test.ts.)
// Method: the real loader runs with fake importers (a broken one, a corrupt one) and the real shipped catalogs, and the
// channel parsers are driven with known-good and known-bad values.
import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { MAIN_ENGLISH, activeMainLocale, loadMainLocale, setMainLocale, translateMain } from '#dist/electron/lib/mainLocale.js';
import { parseSettings } from '#dist/electron/app/mainValidation.js';
import { LOCALES } from '#dist/shared/core/i18n/locales.js';
import { parseLocaleSet, parseLocaleSetResult } from '#dist/shared/ipc/localeChannel.js';
import { parseIpcPayload } from '#dist/shared/ipc/ipcPayloads.js';

test('English is available at once and is the default', () => {
  assert.equal(MAIN_ENGLISH.translate('menu.file.title'), 'File');
  setMainLocale(MAIN_ENGLISH);
  assert.equal(activeMainLocale(), 'en');
  assert.equal(translateMain('menu.file.openProject'), 'Open Project…');
});

test('every shipped language loads its menu and dialog catalogs', async () => {
  for (const locale of LOCALES) {
    const loaded = await loadMainLocale(locale);
    assert.equal(loaded.locale, locale);
    assert.ok(loaded.translate('menu.file.title').length > 0);
    if (locale !== 'en') {
      assert.notEqual(loaded.translate('menu.file.openProject'), 'Open Project…', `${locale} translates the menu`);
    }
  }
  setMainLocale(await loadMainLocale('de'));
  assert.equal(translateMain('menu.edit.copy'), 'Kopieren');
  setMainLocale(MAIN_ENGLISH);
});

test('a catalog that cannot load or is corrupt leaves English, not a crash', async () => {
  const originalWarn = console.warn;
  console.warn = () => undefined;
  try {
    const broken = await loadMainLocale('fr', () => Promise.reject(new Error('disk')));
    assert.equal(broken, MAIN_ENGLISH);
    const corrupt = await loadMainLocale('fr', () => Promise.resolve([{ messages: { 'menu.file.title': 42 } }]));
    assert.equal(corrupt, MAIN_ENGLISH);
    const junkModule = await loadMainLocale('fr', () => Promise.resolve(['nope']));
    assert.equal(junkModule, MAIN_ENGLISH);
  } finally {
    console.warn = originalWarn;
  }
});

test('the mirrored preference is a shipped language or "system", and nothing else', () => {
  for (const preference of ['system', ...LOCALES]) {
    assert.deepEqual(parseLocaleSet({ preference }), { preference });
    assert.deepEqual(parseIpcPayload('locale:set', { preference }), { preference });
    assert.equal(parseSettings({ sound: false, localePreference: preference }).localePreference, preference);
  }
  for (const preference of ['', 'EN', 'en-US', 'klingon', 3, {}]) {
    assert.throws(() => parseLocaleSet({ preference }), /Locale preference/);
    // On disk a damaged language reads as "system" alone: the rest of the settings file is kept (mainValidation.ts).
    const kept = parseSettings({ sound: false, localePreference: preference, codeChips: false });
    assert.equal(kept.localePreference, 'system', JSON.stringify(preference));
    assert.equal(kept.codeChips, false);
  }
  assert.throws(() => parseLocaleSet({}));
  assert.equal(parseSettings({ sound: false }).localePreference, 'system', 'an older settings file follows the system');
  assert.deepEqual(parseLocaleSetResult({ saved: true }), { saved: true });
  assert.throws(() => parseLocaleSetResult({ saved: 'yes' }));
});
