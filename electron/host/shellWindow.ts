// The desktop shell's window as the services see it: what `--shell` adds to the headless server (electron/serve.ts).
//
// The window is Neutralino's, reached through desktop/bridge (desktop/README.md, "What the server must do"). This
// module gives the host that bridge (its pickers and clipboard, desktopShell.ts), and turns it into the parts of a page
// that a native window can answer and a browser tab cannot: bringing the window forward, and a close the page may hold.
// Everything else of the host stays as nodeHost.ts made it, so the page is the same page in the window and in a tab.
//
// Every call is safe before the window has attached and after it has gone: the bridge then answers `detached`, and
// each answer here falls back to what a server without a window says (nodeHost.ts).
import type { Readable } from 'node:stream';
import { startShellSession, type ShellSession } from '../../desktop/bridge/shellSession';
import type { DesktopShell } from './desktopShell';
import type { PlatformPage } from './platformHost';

export interface ShellWindowOptions {
  /** The server's standard input: the launcher writes the window's address on it (desktop/bridge/launchProtocol.ts). */
  readonly input: Readable;
  /** Whether a close must wait for the page (unsaved text in the Files editor); when it must, the page has been asked. */
  readonly holdClose: () => boolean;
  /** The window has gone, or was told to close and nothing holds it: stop the server. */
  readonly onGone: () => void;
  /** The window came to the front. */
  readonly onFocus: () => void;
  /** A link in the page asked for a window of its own; the shell opened nothing. */
  readonly onOpenRequested: (url: string) => void;
}

export interface ShellWindow {
  /** The window's native services, for the Node host (nodeHost.ts); undefined before `start`. */
  readonly bridge: () => DesktopShell | undefined;
  /** The parts of a PlatformPage a window answers; the rest is the pages' own (electron/serve.ts). */
  readonly page: Pick<PlatformPage, 'isForeground' | 'bringForward' | 'ensureShown' | 'closeAfterSettle' | 'keepOpen'>;
  /** Reads the window's address and attaches. Called once, right after the ready line is printed. */
  readonly start: () => void;
  /** The page drew its first real frame: a window that started hidden is shown. */
  readonly firstFrame: () => void;
  /** Starts the app again once this server has ended ("restart to update"). Nothing before `start`. */
  readonly restart: () => void;
  /** Part of every orderly stop: remembers the window's place, closes it and gives the lock back. Settles at once before `start`. */
  readonly end: () => Promise<void>;
}

export function createShellWindow(options: ShellWindowOptions): ShellWindow {
  let session: ShellSession | undefined = undefined;
  // True until the window says otherwise: it is started in front of the person.
  let foreground = true;
  // The answer a held close is waiting for; undefined while no close is held.
  let answerClose: ((answer: 'close' | 'stay') => void) | undefined = undefined;

  const settleClose = (answer: 'close' | 'stay'): void => {
    const settle = answerClose;
    answerClose = undefined;
    settle?.(answer);
  };

  const focus = (): void => {
    void session?.bridge.window.focus();
  };

  return {
    bridge: () => session?.bridge,
    page: {
      isForeground: () => foreground,
      bringForward: focus,
      ensureShown: focus,
      closeAfterSettle: () => settleClose('close'),
      keepOpen: () => settleClose('stay'),
    },
    start: () => {
      const started = startShellSession({
        input: options.input,
        onGone: options.onGone,
        onCloseRequested: () => {
          if (!options.holdClose()) {
            return Promise.resolve('close');
          }
          // The page was asked; its answer comes through `closeAfterSettle` or `keepOpen`. A second click on the
          // close button does not wait for it (shellSession.ts).
          return new Promise((resolve) => {
            settleClose('stay');
            answerClose = resolve;
          });
        },
      });
      session = started;
      started.bridge.onEvent((event) => {
        if (event.kind === 'focus') {
          foreground = true;
          options.onFocus();
        } else if (event.kind === 'blur' || event.kind === 'minimized') {
          foreground = false;
        } else if (event.kind === 'openRequested') {
          options.onOpenRequested(event.url);
        }
      });
    },
    firstFrame: () => session?.firstFrame(),
    restart: () => session?.restart(),
    end: async () => {
      settleClose('stay');
      await session?.end();
    },
  };
}
