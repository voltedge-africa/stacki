// The application menu's shortcuts, for a page that has no application menu: a browser tab.
//
// In Electron's window the menu takes these keys before the page sees them and main sends the page a `menu:<name>`
// event (electron/app/applicationMenu.ts). A browser tab has no menu of ours, so the page binds the same keys itself
// and raises the same event locally (src/ipc/transport/menuKeyBindings.ts); the canvas frame, which is another
// document, forwards them to the page (electron/preload/frameScript.ts). Both read the key here.
//
// Not every menu key can be had in a tab. The browser keeps Ctrl+Shift+W (close the window) and Ctrl+Shift+C (its
// inspector) for itself, so `closeProject` and `copySelection` have no key there; their buttons remain.
import type { MenuEventName } from './ipcEvents';

/** The menu commands a tab binds a key to. */
export const TAB_MENU_COMMANDS = [
  'settings',
  'openProject',
  'undo',
  'redo',
  'copy',
  'paste',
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

// The menu's accelerators, by key: `plain` with the primary modifier alone, `shifted` with Shift as well.
const KEYS: Readonly<Record<string, { readonly plain?: TabMenuCommand; readonly shifted?: TabMenuCommand }>> = {
  ',': { plain: 'settings' },
  o: { plain: 'openProject' },
  z: { plain: 'undo', shifted: 'redo' },
  c: { plain: 'copy' },
  v: { plain: 'paste' },
  e: { plain: 'insert' },
  // The menu's two reloads: both refresh the site preview. Clearing the HTTP cache first (the shifted one) is the
  // browser's own doing in a tab.
  r: { plain: 'refreshPreview', shifted: 'refreshPreview' },
};

/**
 * The menu command `press` is the shortcut of on `platform` (the person's keyboard: ⌘ on a Mac, Ctrl elsewhere),
 * or undefined when it is not one.
 */
export function menuCommandOfKey(press: MenuKeyPress, platform: string): TabMenuCommand | undefined {
  const primary = platform === 'darwin' ? press.metaKey && !press.ctrlKey : press.ctrlKey && !press.metaKey;
  if (!primary || press.altKey) {
    return undefined;
  }
  const key = press.key.toLowerCase();
  // Own keys only: a key named like a property every object has is not in the table.
  const entry = Object.hasOwn(KEYS, key) ? KEYS[key] : undefined;
  return press.shiftKey ? entry?.shifted : entry?.plain;
}

/** The message a canvas frame posts to the page for a menu key pressed inside it. */
export const FRAME_MENU_KEY_MESSAGE = 'stacki:menu-key';

/** The command in a frame's message, or undefined when `data` is not that message. */
export function parseFrameMenuKey(data: unknown): TabMenuCommand | undefined {
  if (typeof data !== 'object' || data === null || Reflect.get(data, 'type') !== FRAME_MENU_KEY_MESSAGE) {
    return undefined;
  }
  const command: unknown = Reflect.get(data, 'command');
  return isTabMenuCommand(command) ? command : undefined;
}
