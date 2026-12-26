// The application menu's shortcuts, for a page that has no application menu: a browser tab.
//
// In Electron's window the menu takes these keys before the page sees them and main sends the page a `menu:<name>`
// event (electron/app/applicationMenu.ts). A browser tab has no menu of ours, so the page binds the same keys itself
// and raises the same event locally (src/ipc/transport/menuKeyBindings.ts); the canvas frame, which is another
// document, forwards them to the page (electron/preload/frameScript.ts). Both read the key here.
//
// One menu key cannot be had in a tab: the browser keeps Ctrl+Shift+W (close the window) for itself and never tells
// the page. `closeProject` therefore has a second key here (`tabKey`), and the menu bar in the page shows that one.
// Everything else, Ctrl+Shift+C (the browser's inspector) included, reaches the page first and is stopped there.
import { applicationMenus, type MenuCommand, type MenuKey } from './menuCommands';
import type { MenuEventName } from './ipcEvents';

/** The menu commands a tab binds a key to. */
export const TAB_MENU_COMMANDS = [
  'settings',
  'openProject',
  'closeProject',
  'undo',
  'redo',
  'copy',
  'paste',
  'copySelection',
  'insert',
  'refreshPreview',
] as const satisfies readonly MenuEventName[];
export type TabMenuCommand = (typeof TAB_MENU_COMMANDS)[number];

/** Whether `input` names a command a tab binds: what a frame's forwarded key is checked with. */
function isTabMenuCommand(input: unknown): input is TabMenuCommand {
  return TAB_MENU_COMMANDS.some((known) => known === input);
}

/** The parts of a key press a shortcut is read from. */
export interface MenuKeyPress {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
}

/**
 * The key `command` has in a tab instead of the menu's own, which the browser keeps there. On a Mac there is none: with
 * Option it is the browser's too ("close the other tabs"), and the menu says so.
 */
export function tabKey(command: MenuCommand, platform: string): MenuKey | 'kept-by-the-browser' | undefined {
  if (command !== 'closeProject') {
    return undefined;
  }
  return platform === 'darwin' ? 'kept-by-the-browser' : { key: 'W', alt: true };
}

/** The menu command each page event is asked for by; both of the menu's reloads refresh the preview. */
const EVENT_OF: Readonly<Record<string, TabMenuCommand>> = { refreshSite: 'refreshPreview', hardRefreshSite: 'refreshPreview' };

// The menu's keys as a page reads them, from the menu's own list, so a key that changes there changes here. The menu's
// own key stays bound beside a tab's: the desktop shell's window has no browser to keep it.
const KEYS: readonly { readonly key: MenuKey; readonly command: TabMenuCommand }[] = applicationMenus({ isMac: false, isDev: false }).flatMap((menu) =>
  menu.entries.flatMap((entry) => {
    const command = entry.kind === 'command' ? (EVENT_OF[entry.command] ?? entry.command) : undefined;
    if (entry.kind === 'separator' || !isTabMenuCommand(command)) {
      return [];
    }
    const inTab = tabKey(entry.command, 'linux');
    return [entry.key, inTab === 'kept-by-the-browser' ? undefined : inTab].filter((key) => key !== undefined).map((key) => ({ key, command }));
  }),
);

/**
 * The menu command `press` is the shortcut of on `platform` (the person's keyboard: ⌘ on a Mac, Ctrl elsewhere),
 * or undefined when it is not one. The letter is the one the press types: Ctrl+Alt is also how some keyboards write
 * other letters ("ć" from C), and those are the person's typing.
 */
export function menuCommandOfKey(press: MenuKeyPress, platform: string): TabMenuCommand | undefined {
  const primary = platform === 'darwin' ? press.metaKey && !press.ctrlKey : press.ctrlKey && !press.metaKey;
  if (!primary) {
    return undefined;
  }
  const letter = press.key.toLowerCase();
  return KEYS.find(({ key }) => key.key.toLowerCase() === letter && (key.shift === true) === press.shiftKey && (key.alt === true) === press.altKey)?.command;
}

/**
 * Stops ⌘/Ctrl+S on `page`. Every edit is saved as it is made, so in Electron's window the key does nothing where no
 * editor listens for it; a browser would offer to save the editor's own page as a file. `last`: after everything in the
 * page that has a use for the key, since what sees a stopped key takes it for handled. `first`: where nothing has.
 */
export function stopSaveKey(page: Pick<Window, 'addEventListener'>, { platform, turn }: { readonly platform: string; readonly turn: 'first' | 'last' }): void {
  const stop = (event: KeyboardEvent): void => {
    const primary = platform === 'darwin' ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    if (primary && !event.altKey && event.key.toLowerCase() === 's') {
      event.preventDefault();
    }
  };
  if (turn === 'first') {
    page.addEventListener('keydown', stop, true);
    return;
  }
  // Added anew as each press begins its way down, so it runs after every listener the page has on its window.
  page.addEventListener('keydown', () => page.addEventListener('keydown', stop, { once: true }), true);
}

/** The message a canvas frame posts to the page for a menu key pressed inside it. */
export const FRAME_MENU_KEY_MESSAGE = 'webstudio:menu-key';

/** The command in a frame's message, or undefined when `data` is not that message. */
export function parseFrameMenuKey(data: unknown): TabMenuCommand | undefined {
  if (typeof data !== 'object' || data === null || Reflect.get(data, 'type') !== FRAME_MENU_KEY_MESSAGE) {
    return undefined;
  }
  const command: unknown = Reflect.get(data, 'command');
  return isTabMenuCommand(command) ? command : undefined;
}
