// Goal: every command of the application menu is in the page's menu bar for every client, either working or saying who
// does it instead and with which key; and the native menu and the page's are the same list, so a command added to one
// is in both. Each kind of page adds one row of its own to File: the desktop window its way to a browser, a browser's
// tab the way to sign every browser out.
// Methodology: the shared list for both shapes (macOS and elsewhere) through the native template and through the page's
// rows, compared by their translated labels in order; the availability table for each client and system.
import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { buildApplicationMenuTemplate } from '#dist/electron/app/applicationMenu.js';
import { applicationMenus, type MenuCommand } from '#dist/shared/ipc/menuCommands.js';
import { ENGLISH_TRANSLATE } from '#dist/shared/properties/i18n/englishTranslator.js';
import type * as MenuBarModule from '../../../src/features/menuBar/MenuBar.tsx';
import type * as AvailabilityModule from '../../../src/features/menuBar/menuAvailability.ts';
import loadRendererModule from '../../helpers/rendererModule.ts';

const barModule = loadRendererModule('src/features/menuBar/MenuBar.tsx');
const availabilityModule = loadRendererModule('src/features/menuBar/menuAvailability.ts');
const isBar = (value: unknown): value is typeof MenuBarModule => typeof value === 'object' && value !== null && 'menuEntries' in value;
const isAvailability = (value: unknown): value is typeof AvailabilityModule => typeof value === 'object' && value !== null && 'menuAvailability' in value;
assert.ok(isBar(barModule));
assert.ok(isAvailability(availabilityModule));
const { menuEntries, keyLabel } = barModule;
const { menuAvailability } = availabilityModule;

const CLIENTS = [
  { client: 'tab', platform: 'darwin' },
  { client: 'tab', platform: 'linux' },
  { client: 'shell', platform: 'darwin' },
  { client: 'shell', platform: 'win32' },
] as const;

for (const surroundings of CLIENTS) {
  test(`every command of the native menu is in the menu bar of a ${surroundings.client} on ${surroundings.platform}`, () => {
    const isMac = surroundings.platform === 'darwin';
    const native = buildApplicationMenuTemplate({
      isMac,
      isDev: false,
      translate: ENGLISH_TRANSLATE,
      send: () => undefined,
      checkForUpdates: () => undefined,
      reload: () => undefined,
    });
    const menus = applicationMenus({ isMac, isDev: false });
    assert.equal(menus.length, native.length);
    const ran: string[] = [];
    menus.forEach((menu, index) => {
      const items = native[index]?.submenu;
      assert.ok(Array.isArray(items));
      const wanted = items.map((item: { readonly label?: string }) => item.label ?? '-');
      const rows = menuEntries(menu, { surroundings, translate: ENGLISH_TRANSLATE, run: (command) => ran.push(command) });
      // The one row a page adds for itself, each kind of page its own: the window's way to a browser, a browser's way out.
      const own = surroundings.client === 'shell' ? 'Open in Browser' : 'Sign Out of Every Browser…';
      const labels = rows.map((row) => (row.kind === 'item' ? row.label : '-'));
      assert.equal(labels.filter((label) => label === own).length, menu.id === 'file' ? 1 : 0, `${own} is in the File menu, once`);
      assert.ok(
        !labels.includes(surroundings.client === 'shell' ? 'Sign Out of Every Browser…' : 'Open in Browser'),
        "the other kind of page's row is not shown",
      );
      const shown = labels.filter((label) => label !== own);
      assert.deepEqual(shown, wanted);
      for (const row of rows) {
        if (row.kind !== 'item') {
          continue;
        }
        // A row that cannot be chosen says why; one that can runs its own command.
        if (row.disabled === true) {
          assert.ok(row.description !== undefined && row.description.length > 0, `${row.label} says who does it`);
        } else {
          row.onSelect();
          assert.equal(ran.at(-1), row.id);
        }
      }
    });
    assert.ok(ran.includes('undo') && ran.includes('settings') && ran.includes('openProject'));
  });
}

test('what a browser keeps is named with the browser’s own key; the desktop window does its own window', () => {
  const tab = { client: 'tab', platform: 'linux' } as const;
  assert.deepEqual(menuAvailability('zoomIn', tab), { kind: 'browser', key: 'Ctrl++' });
  assert.deepEqual(menuAvailability('toggleDevTools', { client: 'tab', platform: 'darwin' }), { kind: 'browser', key: '⌥⌘I' });
  assert.deepEqual(menuAvailability('minimize', tab), { kind: 'browser', key: undefined });
  const shell = { client: 'shell', platform: 'linux' } as const;
  for (const command of ['minimize', 'zoomWindow', 'close', 'quit', 'toggleFullScreen'] satisfies MenuCommand[]) {
    assert.deepEqual(menuAvailability(command, shell), { kind: 'runs' }, command);
  }
  assert.deepEqual(menuAvailability('zoomIn', shell), { kind: 'not-in-window' });
});

test('a key is written as the person’s system writes it', () => {
  assert.equal(keyLabel({ key: 'Z', shift: true }, 'darwin'), '⇧⌘Z');
  assert.equal(keyLabel({ key: 'W', alt: true }, 'linux'), 'Ctrl+Alt+W');
});
