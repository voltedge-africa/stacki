// The application menu as one list: every menu, every item, its words and its key. Two things draw it: Electron's
// native menu (electron/app/applicationMenu.ts) and the menu bar in the page (src/features/menuBar/), which stands in
// wherever there is no native menu. A command added here is in both, so neither can fall behind the other.
//
// An item is a command: something the app does. What carries it out differs (Electron has a role for "Minimize", a
// page asks the server, which asks the desktop shell), so an item only names the command, and each menu says how.
import type { MessageKey as MenuMessageKey } from '../properties/i18n/messages/en/menu';

export type { MenuMessageKey };

/** A key as the menu writes it. `primary` is ⌘ on a Mac and Ctrl elsewhere. */
export interface MenuKey {
  readonly key: string;
  readonly shift?: true;
  readonly alt?: true;
}

/** Commands the page carries out itself, on the `menu:<name>` channels (shared/ipc/ipcEvents.ts). */
export type PageCommand = 'settings' | 'openProject' | 'closeProject' | 'undo' | 'redo' | 'copy' | 'paste' | 'copySelection' | 'insert' | 'restartPreview';

export type MenuCommand =
  | PageCommand
  | 'cut'
  | 'selectAll'
  | 'refreshSite'
  | 'hardRefreshSite'
  | 'reloadStacki'
  | 'toggleDevTools'
  | 'resetZoom'
  | 'zoomIn'
  | 'zoomOut'
  | 'toggleFullScreen'
  | 'checkForUpdates'
  | 'about'
  | 'quit'
  | 'close'
  | 'minimize'
  | 'zoomWindow'
  // What only macOS has: the Services menu, and hiding whole applications.
  | 'services'
  | 'hide'
  | 'hideOthers'
  | 'showAll'
  | 'bringAllToFront';

export type MenuEntryModel =
  | { readonly kind: 'separator' }
  | { readonly kind: 'command'; readonly command: MenuCommand; readonly label: MenuMessageKey; readonly key?: MenuKey };

export interface MenuModel {
  readonly id: 'app' | 'file' | 'edit' | 'view' | 'window';
  /** The product's own menu is named by the product, not by a message. */
  readonly label: MenuMessageKey | undefined;
  readonly entries: readonly MenuEntryModel[];
}

const SEPARATOR: MenuEntryModel = { kind: 'separator' };

function item(command: MenuCommand, label: MenuMessageKey, key?: MenuKey): MenuEntryModel {
  return { kind: 'command', command, label, ...(key === undefined ? {} : { key }) };
}

export interface MenuShape {
  /** macOS has an application menu of its own, which holds Quit, and different window items. */
  readonly isMac: boolean;
  /** A development run gives "Reload Stacki" a key: there it relaunches, to pick up edits to the main side. */
  readonly isDev: boolean;
}

/** The menus, in order. */
export function applicationMenus({ isMac, isDev }: MenuShape): readonly MenuModel[] {
  return [
    ...(isMac ? [APP_MENU] : []),
    {
      id: 'file',
      label: 'menu.file.title',
      entries: [
        item('settings', 'menu.file.settings', { key: ',' }),
        SEPARATOR,
        // The only way out of a project used to be closing the app, and on macOS closing the app is not what people think
        // it is: the window goes and the process stays, so coming back lands on the same project and nothing says otherwise.
        item('openProject', 'menu.file.openProject', { key: 'O' }),
        item('closeProject', 'menu.file.closeProject', { key: 'W', shift: true }),
        SEPARATOR,
        item('checkForUpdates', 'menu.file.checkForUpdates'),
        SEPARATOR,
        // What the platform's own File menu ends with: Close Window on macOS, Quit everywhere else.
        isMac ? item('close', 'menu.file.closeWindow') : item('quit', 'menu.file.quit'),
      ],
    },
    {
      id: 'edit',
      label: 'menu.edit.title',
      entries: [
        item('undo', 'menu.edit.undo', { key: 'Z' }),
        item('redo', 'menu.edit.redo', { key: 'Z', shift: true }),
        SEPARATOR,
        item('cut', 'menu.edit.cut'),
        item('copy', 'menu.edit.copy', { key: 'C' }),
        item('paste', 'menu.edit.paste', { key: 'V' }),
        item('selectAll', 'menu.edit.selectAll'),
        SEPARATOR,
        item('copySelection', 'menu.edit.copySelection', { key: 'C', shift: true }),
        item('insert', 'menu.edit.insertElement', { key: 'E' }),
      ],
    },
    {
      id: 'view',
      label: 'menu.view.title',
      entries: [
        // Always the site's preview, wherever focus is: the person is looking at the site, and reloading Stacki under them
        // lost their place. Stacki's own reload stays reachable, so a stuck window can be recovered.
        item('refreshSite', 'menu.view.reload', { key: 'R' }),
        item('hardRefreshSite', 'menu.view.forceReload', { key: 'R', shift: true }),
        // Always here, whatever the preview's state: a restart of its dev server (src/features/preview/server/).
        item('restartPreview', 'menu.view.restartPreview'),
        item('reloadStacki', 'menu.view.reloadAllCode', isDev ? { key: 'R', alt: true } : undefined),
        SEPARATOR,
        item('toggleDevTools', 'menu.view.toggleDevTools'),
        SEPARATOR,
        item('resetZoom', 'menu.view.actualSize'),
        item('zoomIn', 'menu.view.zoomIn'),
        item('zoomOut', 'menu.view.zoomOut'),
        SEPARATOR,
        item('toggleFullScreen', 'menu.view.fullScreen'),
      ],
    },
    {
      id: 'window',
      label: 'menu.window.title',
      entries: [
        item('minimize', 'menu.window.minimize'),
        item('zoomWindow', 'menu.window.zoom'),
        ...(isMac ? [SEPARATOR, item('bringAllToFront', 'menu.window.bringAllToFront')] : [item('close', 'menu.window.close')]),
      ],
    },
  ];
}

const APP_MENU: MenuModel = {
  id: 'app',
  label: undefined,
  entries: [
    item('about', 'menu.app.about'),
    SEPARATOR,
    item('services', 'menu.app.services'),
    SEPARATOR,
    item('hide', 'menu.app.hide'),
    item('hideOthers', 'menu.app.hideOthers'),
    item('showAll', 'menu.app.showAll'),
    SEPARATOR,
    item('quit', 'menu.app.quit'),
  ],
};
