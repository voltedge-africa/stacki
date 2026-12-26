// Electron's application menu, from the one list of the menu's commands (shared/ipc/menuCommands.ts). It is built from
// `translate`, so the same function serves every language and a test can drive it without Electron. `main.ts` owns the
// actions (sending to the window, the updater, relaunching) and hands them in.
//
// Every item is spelled out with its role and a translated label (the app, View and Window menus included), so the whole bar follows
// the language chosen in Settings instead of mixing it with the operating system's.
import type { MenuItemConstructorOptions } from 'electron';
import { applicationMenus, type MenuCommand, type MenuEntryModel, type MenuKey } from '../../shared/ipc/menuCommands';
import type { MainMessageKey } from '../lib/mainLocale';
import type { MenuEventName } from '../../shared/ipc/ipcEvents';

/**
 * What the View menu's reload items ask for: the site preview refreshed (⌘R), refreshed after the HTTP cache is cleared (⇧⌘R), or
 * Webstudio itself reloaded (the escape hatch).
 */
export type ReloadCommand = 'refreshSite' | 'hardRefreshSite' | 'reloadWebstudio';

export interface ApplicationMenuOptions {
  readonly isMac: boolean;
  readonly isDev: boolean;
  readonly translate: (key: MainMessageKey) => string;
  /** Forwards a menu command to the renderer, which decides between app-level actions and native ones. */
  readonly send: (channel: `menu:${Exclude<MenuEventName, 'sound'>}`) => void;
  readonly checkForUpdates: () => void;
  /** Runs a reload; `main.ts` asks `routeReload` (reloadRouting.ts) whether there is a preview to refresh. */
  readonly reload: (command: ReloadCommand) => void;
}

/** Commands Electron and the operating system carry out themselves, by the role they are known by. */
const ROLES = {
  about: 'about',
  bringAllToFront: 'front',
  close: 'close',
  cut: 'cut',
  hide: 'hide',
  hideOthers: 'hideOthers',
  minimize: 'minimize',
  quit: 'quit',
  resetZoom: 'resetZoom',
  selectAll: 'selectAll',
  services: 'services',
  showAll: 'unhide',
  toggleDevTools: 'toggleDevTools',
  toggleFullScreen: 'togglefullscreen',
  zoomIn: 'zoomIn',
  zoomOut: 'zoomOut',
  zoomWindow: 'zoom',
} as const satisfies Partial<Record<MenuCommand, MenuItemConstructorOptions['role']>>;

type RoleCommand = keyof typeof ROLES;

function isRoleCommand(command: MenuCommand): command is RoleCommand {
  return Object.hasOwn(ROLES, command);
}

export function buildApplicationMenuTemplate(options: ApplicationMenuOptions): MenuItemConstructorOptions[] {
  return applicationMenus(options).map((menu) => ({
    label: menu.label === undefined ? 'Webstudio' : options.translate(menu.label), // i18n-ignore: the product name, replaced by macOS with the bundle name anyway.
    submenu: menu.entries.map((entry) => menuItem(entry, options)),
  }));
}

function menuItem(entry: MenuEntryModel, options: ApplicationMenuOptions): MenuItemConstructorOptions {
  if (entry.kind === 'separator') {
    return { type: 'separator' };
  }
  const label = options.translate(entry.label);
  if (isRoleCommand(entry.command)) {
    return { role: ROLES[entry.command], label };
  }
  const { command } = entry;
  return { label, ...(entry.key === undefined ? {} : { accelerator: accelerator(entry.key) }), click: () => run(command, options) };
}

/** A key as Electron names it, modifiers first: `Shift+CmdOrCtrl+Z`. */
function accelerator(key: MenuKey): string {
  return `${key.shift === true ? 'Shift+' : ''}${key.alt === true ? 'Alt+' : ''}CmdOrCtrl+${key.key}`;
}

function run(command: Exclude<MenuCommand, RoleCommand>, options: ApplicationMenuOptions): void {
  switch (command) {
    case 'checkForUpdates':
      options.checkForUpdates();
      return;
    case 'refreshSite':
    case 'hardRefreshSite':
    case 'reloadWebstudio':
      options.reload(command);
      return;
    case 'closeProject':
    case 'copy':
    case 'copySelection':
    case 'insert':
    case 'openProject':
    case 'paste':
    case 'redo':
    case 'restartPreview':
    case 'settings':
    case 'undo':
      options.send(`menu:${command}`);
      return;
    default: {
      const exhaustive: never = command;
      return exhaustive;
    }
  }
}
