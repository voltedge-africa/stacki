// The application menu's keys pressed while the canvas frame has the keyboard, in a browser tab.
//
// In Electron's window the menu takes ⌘Z, ⌘C, ⌘V and the rest wherever focus is. A browser tab has no menu of ours:
// the page binds the keys itself (src/ipc/transport/menuKeyBindings.ts), but a key pressed in this frame never
// reaches the page, which is another document. So the frame forwards them. Only the browser's frame script installs
// this (frameScript.ts); under Electron the menu still does the work.
import { FRAME_MENU_KEY_MESSAGE, menuCommandOfKey, stopSaveKey } from '../../shared/ipc/menuKeys';

/**
 * `before-the-page` takes a menu key before the document's own scripts see it: the canvas is a page being edited.
 * `after-the-page` takes only a key nothing in the document wanted: an app keeps the shortcuts it claimed.
 */
export function forwardMenuKeys(turn: 'before-the-page' | 'after-the-page'): void {
  // The person's keyboard is the browser's: ⌘ on a Mac, Ctrl elsewhere.
  const platform = /Mac|iPhone|iPad/.test(navigator.platform) ? 'darwin' : 'other';
  stopSaveKey(window, { platform, turn: turn === 'before-the-page' ? 'first' : 'last' });
  const forward = (event: KeyboardEvent): void => {
    const command = menuCommandOfKey(event, platform);
    if (command === undefined || event.defaultPrevented || keptByThePage(event, command)) {
      return;
    }
    // Stopped here so the browser does not also act on it: ⌘R would reload the whole tab, ⌘O open a file.
    event.preventDefault();
    try {
      window.parent.postMessage({ type: FRAME_MENU_KEY_MESSAGE, command }, '*');
    } catch {
      /* no parent to tell */
    }
  };
  if (turn === 'before-the-page') {
    window.addEventListener('keydown', forward, true);
    return;
  }
  // Added anew as each press begins its way down, so it runs after every listener the document has on its window.
  window.addEventListener('keydown', () => window.addEventListener('keydown', forward, { once: true }), true);
}

// A field in the page (the canvas's text editor is one) keeps its own undo, redo, copy and paste, and copying a
// selection of the page's text stays the browser's: what the page's handlers would have asked main for.
function keptByThePage(event: KeyboardEvent, command: string): boolean {
  if (command !== 'undo' && command !== 'redo' && command !== 'copy' && command !== 'paste') {
    return false;
  }
  const target = event.target;
  const inField = target instanceof window.HTMLElement && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
  return inField || (command === 'copy' && String(window.getSelection() ?? '') !== '');
}
