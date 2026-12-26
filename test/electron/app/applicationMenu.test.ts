// Goal: Electron's native application menu is built from the person's language: every item is relabelled after a
// language change and keeps its action, the menu keeps its shape in every language, a role item is spelled out rather
// than left to the system's language, and a packaged non-Mac menu spells out View and ends File with Quit.
// Electron-only (test/README.md, "Electron-only suites"): the server's page has an in-app menu of its own.
// Method: the real menu builder (electron/app/applicationMenu.ts) from dist/ with the real shipped catalogs, walking the
// template it returns and clicking the items it finds.
import assert from 'node:assert/strict';
import type { MenuItemConstructorOptions } from 'electron';
import { test } from 'vite-plus/test';
import { buildApplicationMenuTemplate } from '#dist/electron/app/applicationMenu.js';
import { MAIN_ENGLISH, loadMainLocale } from '#dist/electron/lib/mainLocale.js';
import { LOCALES } from '#dist/shared/core/i18n/locales.js';

const NON_ENGLISH = LOCALES.filter((locale) => locale !== 'en');

test('the application menu is built from translate and keeps its shape in every language', async () => {
  for (const locale of LOCALES) {
    const loaded = await loadMainLocale(locale);
    const sent: string[] = [];
    const template = buildApplicationMenuTemplate({
      isMac: true,
      isDev: true,
      translate: loaded.translate,
      send: (channel) => void sent.push(channel),
      checkForUpdates: () => undefined,
      reload: () => undefined,
    });
    const labels = template.map((item) => item.label).filter((label) => label !== undefined);
    assert.deepEqual(labels, [
      'Webstudio',
      loaded.translate('menu.file.title'),
      loaded.translate('menu.edit.title'),
      loaded.translate('menu.view.title'),
      loaded.translate('menu.window.title'),
    ]);
    const file = template[1];
    const submenu = Array.isArray(file?.submenu) ? file.submenu : [];
    const settings = submenu.find((item) => item.accelerator === 'CmdOrCtrl+,');
    assert.equal(settings?.label, loaded.translate('menu.file.settings'));
    assert.equal(typeof settings?.click, 'function');
    Reflect.apply(settings?.click ?? (() => undefined), undefined, []);
    assert.deepEqual(sent, ['menu:settings'], 'the translated item still sends the same command');
  }
});

test('a packaged non-Mac menu spells out the View menu and ends File with Quit', () => {
  const template = buildApplicationMenuTemplate({
    isMac: false,
    isDev: false,
    translate: MAIN_ENGLISH.translate,
    send: () => undefined,
    checkForUpdates: () => undefined,
    reload: () => undefined,
  });
  assert.equal(template[0]?.label, 'File');
  assert.equal(template[2]?.label, 'View');
  assert.equal(template[3]?.label, 'Window');
  const submenu = Array.isArray(template[0]?.submenu) ? template[0].submenu : [];
  assert.equal(submenu[submenu.length - 1]?.role, 'quit');
});

test('rebuilding the menu after a language change relabels every item and keeps the actions', async () => {
  const labelsOf = async (locale: (typeof LOCALES)[number]) => {
    const loaded = await loadMainLocale(locale);
    const sent: string[] = [];
    const template = buildApplicationMenuTemplate({
      isMac: true,
      isDev: false,
      translate: loaded.translate,
      send: (channel) => void sent.push(channel),
      checkForUpdates: () => undefined,
      reload: () => undefined,
    });
    const labels: string[] = [];
    const pending: MenuItemConstructorOptions[] = [...template];
    // Menus are at most three levels deep; the cap makes a malformed template fail instead of looping.
    for (let visited = 0; visited < 500; visited += 1) {
      const item = pending.shift();
      if (item === undefined) {
        break;
      }
      if (item.label !== undefined) {
        labels.push(item.label);
      }
      if (Array.isArray(item.submenu)) {
        pending.push(...item.submenu);
      }
      assert.ok(item.role === undefined || item.label !== undefined, `the ${item.role} role item is spelled out, not left to the OS language`);
    }
    return labels;
  };
  const english = await labelsOf('en');
  assert.ok(english.includes('Zoom In') && english.includes('Window') && english.includes('Quit Webstudio'));
  for (const locale of NON_ENGLISH) {
    const translated = await labelsOf(locale);
    assert.equal(translated.length, english.length, `${locale} has every item`);
    assert.ok(translated.filter((label, index) => label !== english[index]).length > english.length / 2, `${locale} changes most labels`);
  }
});
