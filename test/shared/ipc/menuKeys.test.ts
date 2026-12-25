// Goal: in a browser tab, which has no application menu, each menu shortcut is read off a key press exactly as the
// menu's accelerators define it (electron/app/applicationMenu.ts), for the person's keyboard (⌘ on a Mac, Ctrl
// elsewhere), and a canvas frame's forwarded key names one of those commands and nothing else.
// Methodology: the table of presses through `menuCommandOfKey` on both keyboards, the presses that must stay the
// browser's or the page's own, and well-formed and malformed frame messages through `parseFrameMenuKey`.
import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import {
  FRAME_MENU_KEY_MESSAGE,
  menuCommandOfKey,
  parseFrameMenuKey,
  stopSaveKey,
  tabKey,
  TAB_MENU_COMMANDS,
  type MenuKeyPress,
} from '#dist/shared/ipc/menuKeys.js';
import { MENU_EVENT_NAMES } from '#dist/shared/ipc/ipcEvents.js';

/** A press of `key` with the named modifiers held and no others. */
const press = (key: string, ...held: readonly ('metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey')[]): MenuKeyPress => ({
  key,
  metaKey: held.includes('metaKey'),
  ctrlKey: held.includes('ctrlKey'),
  shiftKey: held.includes('shiftKey'),
  altKey: held.includes('altKey'),
});

test('each accelerator of the menu names its command, with Ctrl on Windows and Linux and ⌘ on a Mac', () => {
  const table = [
    [',', false, 'settings'],
    ['o', false, 'openProject'],
    ['z', false, 'undo'],
    ['Z', true, 'redo'],
    ['c', false, 'copy'],
    ['v', false, 'paste'],
    ['e', false, 'insert'],
    ['r', false, 'refreshPreview'],
    ['R', true, 'refreshPreview'],
    ['C', true, 'copySelection'],
    // The menu's own key works where no browser keeps it: the desktop shell's window.
    ['W', true, 'closeProject'],
  ] as const;
  for (const [key, shifted, command] of table) {
    const shift = shifted ? (['shiftKey'] as const) : [];
    assert.equal(menuCommandOfKey(press(key, 'ctrlKey', ...shift), 'linux'), command, `Ctrl ${key}`);
    assert.equal(menuCommandOfKey(press(key, 'ctrlKey', ...shift), 'win32'), command, `Ctrl ${key} on Windows`);
    assert.equal(menuCommandOfKey(press(key, 'metaKey', ...shift), 'darwin'), command, `⌘ ${key}`);
  }
});

test('a press that is not an accelerator is nobody’s command', () => {
  // The other keyboard's modifier: Ctrl+Z on a Mac is the terminal's, ⌘Z on Linux the desktop's.
  assert.equal(menuCommandOfKey(press('z', 'ctrlKey'), 'darwin'), undefined);
  assert.equal(menuCommandOfKey(press('z', 'metaKey'), 'linux'), undefined);
  // No modifier, both modifiers, or Alt as well.
  assert.equal(menuCommandOfKey(press('z'), 'linux'), undefined);
  assert.equal(menuCommandOfKey(press('z', 'ctrlKey', 'metaKey'), 'linux'), undefined);
  assert.equal(menuCommandOfKey(press('r', 'ctrlKey', 'altKey'), 'linux'), undefined);
  // Ctrl+Alt also writes letters of its own on some keyboards ("ẃ"): that is typing, not a command.
  assert.equal(menuCommandOfKey(press('ẃ', 'ctrlKey', 'altKey'), 'win32'), undefined);
  // A key with no shifted command, and a key that is no accelerator at all.
  assert.equal(menuCommandOfKey(press('O', 'ctrlKey', 'shiftKey'), 'linux'), undefined);
  assert.equal(menuCommandOfKey(press('q', 'ctrlKey'), 'linux'), undefined);
  // A key whose name is a property of every object must not be found in the table.
  assert.equal(menuCommandOfKey(press('constructor', 'ctrlKey'), 'linux'), undefined);
});

test('closing the project has a key a browser leaves to the page, and on a Mac the menu says there is none', () => {
  assert.equal(menuCommandOfKey(press('w', 'ctrlKey', 'altKey'), 'linux'), 'closeProject');
  assert.deepEqual(tabKey('closeProject', 'win32'), { key: 'W', alt: true });
  assert.equal(tabKey('closeProject', 'darwin'), 'kept-by-the-browser');
  assert.equal(tabKey('undo', 'linux'), undefined);
});

test('every command a tab binds is a menu command', () => {
  for (const command of TAB_MENU_COMMANDS) {
    assert.ok(
      MENU_EVENT_NAMES.some((name) => name === command),
      command,
    );
  }
});

test("a frame's forwarded key is one of the bound commands or nothing", () => {
  assert.equal(parseFrameMenuKey({ type: FRAME_MENU_KEY_MESSAGE, command: 'undo' }), 'undo');
  for (const bad of [
    undefined,
    'undo',
    { type: FRAME_MENU_KEY_MESSAGE },
    { type: FRAME_MENU_KEY_MESSAGE, command: 'restartPreview' },
    { type: FRAME_MENU_KEY_MESSAGE, command: 'sound' },
    { type: 'avb:shortcut', command: 'undo' },
  ]) {
    assert.equal(parseFrameMenuKey(bad), undefined, JSON.stringify(bad));
  }
});

/** A window that hands a key down and then up, as a browser does, with the page's own listeners in between. */
class PageStandIn extends EventTarget {
  press(held: 'ctrlKey' | 'metaKey', key = 's'): Event {
    const event = Object.assign(new Event('keydown', { cancelable: true }), { key, ctrlKey: false, metaKey: false, altKey: false, [held]: true });
    this.dispatchEvent(event);
    return event;
  }
}

test('the save key never reaches the browser, and an editor that wants it hears it unstopped', () => {
  const page = new PageStandIn();
  Reflect.apply(stopSaveKey, undefined, [page, { platform: 'linux', turn: 'last' }]);
  // Listening after the key's own listener, as an app's SDK does in its frame.
  const seen: boolean[] = [];
  page.addEventListener('keydown', (event) => seen.push(event.defaultPrevented));
  assert.ok(page.press('ctrlKey').defaultPrevented);
  assert.ok(page.press('ctrlKey').defaultPrevented, 'and the next time');
  assert.deepEqual(seen, [false, false]);
  assert.ok(!page.press('ctrlKey', 'k').defaultPrevented);
  assert.ok(!page.press('metaKey').defaultPrevented, "⌘ is a Mac's");

  const canvas = new PageStandIn();
  Reflect.apply(stopSaveKey, undefined, [canvas, { platform: 'darwin', turn: 'first' }]);
  assert.ok(canvas.press('metaKey').defaultPrevented);
});
