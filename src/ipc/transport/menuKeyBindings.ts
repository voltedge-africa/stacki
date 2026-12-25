// The application menu's keys in a browser tab, which has no application menu (shared/ipc/menuKeys.ts).
//
// A menu key pressed in the page, or forwarded by a canvas frame, raises the same `menu:<name>` event main sends in
// Electron's window, to this page's own listeners. The page's handlers decide what the key meant, as they always
// did; when they answer "the focused field's own command" (./nativeEdits.ts) the key is let through to the browser,
// and otherwise it is stopped so the browser does not also act on it (open a file, reload the tab).
import { menuCommandOfKey, parseFrameMenuKey, stopSaveKey, type MenuKeyPress, type TabMenuCommand } from '../../../shared/ipc/menuKeys';
import type { NativeEdits } from './nativeEdits';

export interface MenuKeyOptions {
  /** The person's keyboard (src/lib/clientPlatform.ts). */
  readonly platform: string;
  readonly edits: Pick<NativeEdits, 'during'>;
  /** Raises `menu:<command>` on this page and says whether anything listened (./socketTransport.ts `deliver`). */
  readonly raise: (command: TabMenuCommand) => 'heard' | 'unheard';
}

/** What to do with a key press: stop it because the page handled it, or let the browser have it. */
export function handleMenuKey(press: MenuKeyPress, options: MenuKeyOptions): 'stop' | 'pass' {
  const command = menuCommandOfKey(press, options.platform);
  if (command === undefined) {
    return 'pass';
  }
  let heard: 'heard' | 'unheard' = 'unheard';
  const outcome = options.edits.during(() => {
    heard = options.raise(command);
  });
  // Nothing listens before a view that owns the command is on screen: the key stays the browser's (⌘R on the start
  // screen reloads the tab).
  return outcome === 'native' || heard === 'unheard' ? 'pass' : 'stop';
}

/** Binds the keys on `page`, and the ones its frames forward. Lives as long as the page. */
export function bindMenuKeys(page: Window, options: MenuKeyOptions): void {
  // Capturing, as the menu was first in Electron's window: a focused view cannot swallow ⌘Z before this reads it.
  page.addEventListener(
    'keydown',
    (event) => {
      if (!event.defaultPrevented && handleMenuKey(event, options) === 'stop') {
        event.preventDefault();
      }
    },
    true,
  );
  stopSaveKey(page, { platform: options.platform, turn: 'last' });
  page.addEventListener('message', (event) => {
    const command = parseFrameMenuKey(event.data);
    // Only a frame of this page forwards keys. The site in the canvas can post this too; it gains what a key press
    // in the frame already does.
    if (command !== undefined && isChildFrame(page, event.source)) {
      options.raise(command);
    }
  });
}

function isChildFrame(page: Window, source: unknown): boolean {
  // Bounded by the frames the page holds.
  for (let index = 0; index < page.frames.length; index += 1) {
    if (page.frames[index] === source) {
      return true;
    }
  }
  return false;
}
