// The server's one call for its window: `startShellSession`, made right after it printed the ready line.
//
// It reads the shell's address from standard input, connects, shows the window when the page has drawn, remembers
// where the window was, and ties the two lives together: the window going ends the server (`onGone`), and the server
// ending closes the window (`end`). The other direction, a server that dies without running any code, is the guard's
// (`desktop/launcher/guard.mts`).

import { spawn } from 'node:child_process';
import type { Readable } from 'node:stream';
import { releaseLock } from './instanceRecord.ts';
import { parseShellAddress, type ShellAddress } from './launchProtocol.ts';
import { OPERATING_SYSTEM } from './operatingSystem.ts';
import { isRunning, stopProcessGroup } from './processes.ts';
import { createShellBridge, createShellEvents, type AttachedShell, type ShellBridge } from './shellBridge.ts';
import { connectToShell } from './shellConnection.ts';
import type { ShellEvent } from './shellMessages.ts';
import { startsHidden, writeWindowState, type WindowState } from './windowState.ts';

/** How long the window stays hidden for a page that never says it has drawn. A failed page must be seen, not waited for. */
export const FIRST_FRAME_MS_MAX = 5_000;
/**
 * How long stopping may wait for the window to say where it is; it answers within a second, on a busy computer too. One that shows a
 * file dialog answers nothing until the person closes it, and one that hangs never does. Its place is not worth more.
 */
const REMEMBER_MS_MAX = 2_000;

export interface ShellSessionOptions {
  /** The server's standard input. */
  readonly input: Readable;
  /** Asked when the person closes the window; `stay` keeps it open. Left out, the window closes. */
  readonly onCloseRequested?: () => Promise<'close' | 'stay'>;
  /** The window has gone, or never came. Stop the server; `end` is still to be called. */
  readonly onGone: () => void;
}

export interface ShellSession {
  readonly bridge: ShellBridge;
  /** The page has drawn its first real frame: show the window, where it started hidden (macOS, Windows). Safe to call early, late and more than once. */
  readonly firstFrame: () => void;
  /** Starts Webstudio again as soon as this server has ended. The caller stops the server next. */
  readonly restart: () => void;
  /** Part of every orderly stop: closes the window, waits for its processes and gives the lock back. */
  readonly end: () => Promise<void>;
}

export function startShellSession(options: ShellSessionOptions): ShellSession {
  const events = createShellEvents();
  let address: ShellAddress | undefined = undefined;
  let attached: AttachedShell | undefined = undefined;
  let phase: 'open' | 'ending' = 'open';
  let closing: 'no' | 'asked' = 'no';
  let windowState: WindowState | undefined = undefined;
  let drawFirstFrame: () => void = () => undefined;
  const drawn = new Promise<void>((resolve) => {
    drawFirstFrame = resolve;
  });
  const bridge = createShellBridge(events, () => attached);

  // Once, when the window closes: Neutralino has no event for a move, and asking now and then has a cost (shellConnection.ts).
  const remember = async (): Promise<void> => {
    if (address === undefined || windowState === undefined) {
      return; // Never reached, so it has not been anywhere.
    }
    const fullScreen = await bridge.window.isFullScreen();
    const maximized = await bridge.window.isMaximized();
    if (!fullScreen.ok || fullScreen.value || !maximized.ok) {
      return;
    }
    const bounds = maximized.value ? undefined : await bridge.window.getBounds();
    // Only a windowed window's bounds are kept: a maximized one returns to the last of those.
    windowState = { bounds: bounds?.ok === true ? bounds.value : windowState.bounds, maximized: maximized.value };
    writeWindowState(address.dataFolder, windowState);
  };

  const requestClose = async (): Promise<void> => {
    // A second click while the first is still being answered means now.
    if (closing === 'no' && options.onCloseRequested !== undefined) {
      closing = 'asked';
      const answer = await options.onCloseRequested();
      closing = 'no';
      if (answer === 'stay') {
        return;
      }
    }
    leave();
  };

  const leave = (): void => {
    if (phase === 'open') {
      phase = 'ending';
      options.onGone();
    }
  };

  events.listen((event: ShellEvent) => {
    switch (event.kind) {
      case 'closeRequested':
        void requestClose();
        return;
      case 'gone':
        attached = undefined;
        leave();
        return;
      case 'blur':
      case 'focus':
      case 'fullScreen':
      case 'maximized':
      case 'minimized':
      case 'restored':
      case 'openRequested':
      case 'trayItem':
        return; // The server's own listeners have a use for these.
      default: {
        const exhaustive: never = event;
        return exhaustive;
      }
    }
  });

  const attach = async (): Promise<void> => {
    address = await readShellAddress(options.input);
    if (address === undefined) {
      leave(); // The launcher ended before it started a window.
      return;
    }
    const shell = address.shell;
    const connection = await connectToShell(address.port, { isShellRunning: () => phase === 'open' && isRunning(shell), onEvent: events.emit });
    if (!connection.ok) {
      console.error(`The window cannot be reached: ${JSON.stringify(connection.error)}`);
      leave();
      return;
    }
    attached = { connection: connection.value, process: shell };
    windowState = address.window;
    void open(address.window);
    // Asked at connect, so that the first time it is wanted costs one call. The answer is kept by the bridge.
    void bridge.probeFreshPage();
  };

  /** Not waited for by anybody: a window that is told to close in the middle of this just closes. */
  const open = async (window: WindowState): Promise<void> => {
    if (startsHidden(OPERATING_SYSTEM)) {
      await Promise.race([drawn, new Promise((resolve) => setTimeout(resolve, FIRST_FRAME_MS_MAX).unref())]);
      await bridge.window.show();
    } else if (window.maximized) {
      await bridge.window.maximize();
    }
  };
  const attaching = attach();

  return {
    bridge,
    firstFrame: () => drawFirstFrame(),
    restart: () => {
      const [program, ...args] = address?.launcher ?? [];
      if (program !== undefined) {
        spawn(program, [...args, `--after=${process.pid}`], { detached: true, stdio: 'ignore' }).unref();
      }
    },
    end: async () => {
      phase = 'ending';
      drawFirstFrame();
      options.input.destroy();
      await attaching;
      await Promise.race([remember(), new Promise((resolve) => setTimeout(resolve, REMEMBER_MS_MAX))]);
      await bridge.quit();
      if (address !== undefined) {
        // Also for a window that was never reached or left by itself: what it started may still be on the screen.
        await stopProcessGroup(address.shell);
        releaseLock(address.dataFolder, process.pid);
      }
    },
  };
}

/** The first line of the server's standard input; undefined when it ends without one, or with something else. */
async function readShellAddress(input: Readable): Promise<ShellAddress | undefined> {
  let text = '';
  input.setEncoding('utf8');
  try {
    for await (const chunk of input) {
      text += String(chunk);
      const end = text.indexOf('\n');
      if (end >= 0) {
        return parseShellAddress(text.slice(0, end));
      }
    }
  } catch {
    // Destroyed by `end` while it was still waiting.
  }
  return undefined;
}
