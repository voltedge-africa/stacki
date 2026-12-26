// What each command of the application menu does in a page: runs, or is something the page's surroundings keep for
// themselves. A browser keeps its zoom, its developer tools and its window, and hands a page no way to them; those
// items stay in the menu and say which key of the browser's does the same, so nothing a person knew is simply gone.
//
// Pure, so a suite can hold it to the menu's whole list for every client.
import type { MenuCommand } from '../../../shared/ipc/menuCommands';

export interface MenuSurroundings {
  readonly client: 'tab' | 'shell';
  /** The computer the person types on (src/lib/clientPlatform.ts). */
  readonly platform: string;
}

export type MenuAvailability =
  | { readonly kind: 'runs' }
  /** The browser does this itself, with `key` where it has one. */
  | { readonly kind: 'browser'; readonly key: string | undefined }
  /** The desktop window cannot; a browser, which the File menu opens, can. */
  | { readonly kind: 'not-in-window' }
  /** The operating system does this itself, with `key` where it has one. */
  | { readonly kind: 'system'; readonly key: string | undefined };

const RUNS: MenuAvailability = { kind: 'runs' };

export function menuAvailability(command: MenuCommand, { client, platform }: MenuSurroundings): MenuAvailability {
  const isMac = platform === 'darwin';
  const primary = isMac ? '⌘' : 'Ctrl+';
  const kept = (key: string | undefined): MenuAvailability => (client === 'tab' ? { kind: 'browser', key } : { kind: 'not-in-window' });
  switch (command) {
    case 'toggleDevTools':
      return kept(isMac ? '⌥⌘I' : 'F12');
    case 'zoomIn':
      return kept(`${primary}+`);
    case 'zoomOut':
      return kept(`${primary}-`);
    case 'resetZoom':
      return kept(`${primary}0`);
    case 'close':
      return client === 'tab' ? { kind: 'browser', key: `${primary}W` } : RUNS;
    case 'minimize':
    case 'zoomWindow':
      return client === 'tab' ? { kind: 'browser', key: undefined } : RUNS;
    case 'hide':
      return { kind: 'system', key: '⌘H' };
    case 'hideOthers':
      return { kind: 'system', key: '⌥⌘H' };
    case 'services':
    case 'showAll':
    case 'bringAllToFront':
      return { kind: 'system', key: undefined };
    case 'about':
    case 'checkForUpdates':
    case 'closeProject':
    case 'copy':
    case 'copySelection':
    case 'cut':
    case 'hardRefreshSite':
    case 'insert':
    case 'openProject':
    case 'paste':
    case 'quit':
    case 'redo':
    case 'refreshSite':
    case 'reloadWebstudio':
    case 'restartPreview':
    case 'selectAll':
    case 'settings':
    case 'toggleFullScreen':
    case 'undo':
      return RUNS;
    default: {
      const exhaustive: never = command;
      return exhaustive;
    }
  }
}
