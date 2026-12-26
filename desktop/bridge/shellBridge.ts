// The native window as the server sees it: pickers, the clipboard, the window itself, a tray icon and quitting.
//
// Plain TypeScript with nothing else of the repository behind it, so the server can bundle it as it is. Every call
// returns a `ShellResult`. In a browser tab, or once the window has gone, that result is `{ kind: 'detached' }`: the
// caller then uses the browser's own answer (an in-app folder browser, an upload) and needs no other check.

import type { ProcessReference } from './processes.ts';
import { askToEnd, groupEndsWithin, stopProcessGroup } from './processes.ts';
import { OPERATING_SYSTEM } from './operatingSystem.ts';
import { openExternalUrl, showInFileManager } from './externalPrograms.ts';
import type { ShellConnection } from './shellConnection.ts';
import type { ShellEvent, TrayItem } from './shellMessages.ts';
import { failure, isRecord, success, type ShellFailure, type ShellResult } from './shellResult.ts';
import { parseRectangle, WINDOW_SIZE, type Rectangle } from './windowState.ts';

export type { ShellEvent, TrayItem } from './shellMessages.ts';
export type { ShellFailure, ShellResult } from './shellResult.ts';
export type { Rectangle } from './windowState.ts';

export interface FileFilter {
  /** What the person reads, such as `Images`. */
  readonly name: string;
  /** Without the dot: `['png', 'jpg']`; `['*']` for every file. */
  readonly extensions: readonly string[];
}

export interface PickerOptions {
  readonly title: string;
  /** The folder, or the file, the dialog starts at. */
  readonly startAt?: string;
}

export interface FilePickerOptions extends PickerOptions {
  readonly filters?: readonly FileFilter[];
  readonly choose: 'one' | 'many';
}

export interface SavePickerOptions extends PickerOptions {
  readonly filters?: readonly FileFilter[];
}

export interface ShellWindow {
  /** Shows a window that started hidden. */
  readonly show: () => Promise<ShellResult<undefined>>;
  readonly minimize: () => Promise<ShellResult<undefined>>;
  readonly maximize: () => Promise<ShellResult<undefined>>;
  readonly unmaximize: () => Promise<ShellResult<undefined>>;
  readonly isMaximized: () => Promise<ShellResult<boolean>>;
  readonly setFullScreen: (state: 'on' | 'off') => Promise<ShellResult<undefined>>;
  readonly isFullScreen: () => Promise<ShellResult<boolean>>;
  readonly setTitle: (title: string) => Promise<ShellResult<undefined>>;
  readonly focus: () => Promise<ShellResult<undefined>>;
  readonly getBounds: () => Promise<ShellResult<Rectangle>>;
  readonly setBounds: (bounds: Rectangle) => Promise<ShellResult<undefined>>;
  /** Asks to close as the person's own click does: listeners get `closeRequested`. `quit` is what really closes it. */
  readonly close: () => ShellResult<undefined>;
}

export interface ShellBridge {
  readonly isAttached: () => boolean;
  /** The chosen folder; undefined when the person canceled. */
  readonly pickFolder: (options: PickerOptions) => Promise<ShellResult<string | undefined>>;
  /** The chosen files; none when the person canceled. */
  readonly pickFiles: (options: FilePickerOptions) => Promise<ShellResult<readonly string[]>>;
  /** Where to save; undefined when the person canceled. The dialog asks before it returns a file that exists. */
  readonly pickSaveFile: (options: SavePickerOptions) => Promise<ShellResult<string | undefined>>;
  readonly showInFileManager: (file: string) => Promise<ShellResult<undefined>>;
  readonly openExternal: (url: string) => Promise<ShellResult<undefined>>;
  readonly readClipboardText: () => Promise<ShellResult<string>>;
  readonly writeClipboardText: (text: string) => Promise<ShellResult<undefined>>;
  readonly window: ShellWindow;
  /**
   * Ends the page's process and loads `url` in a new one, which gives back what the old one held. Only Webstudio's own
   * Linux shell can (desktop/README.md, "Our own Linux shell"); any other answers `unsupported`.
   */
  readonly freshPage: (url: string) => Promise<ShellResult<undefined>>;
  /** Whether `freshPage` can work, asked once of each window and remembered. */
  readonly probeFreshPage: () => Promise<ShellResult<undefined>>;
  /** Shows the tray icon with these entries. Neutralino cannot take it away again; it goes when the window does. */
  readonly setTray: (items: readonly TrayItem[]) => Promise<ShellResult<undefined>>;
  /** Returns what stops the listening. */
  readonly onEvent: (listener: (event: ShellEvent) => void) => () => void;
  /** Closes the window and settles when every process of the shell has ended. */
  readonly quit: () => Promise<void>;
}

/** The connected shell; `undefined` while there is none. */
export interface AttachedShell {
  readonly connection: ShellConnection;
  readonly process: ProcessReference;
}

export interface ShellEvents {
  readonly emit: (event: ShellEvent) => void;
  readonly listen: (listener: (event: ShellEvent) => void) => () => void;
}

const DETACHED = failure({ kind: 'detached' } as const);
const UNSUPPORTED = failure({ kind: 'unsupported' } as const);
/** The shell's own refusal, the released program's "no such method", and a configuration that does not list it. */
const UNSUPPORTED_CODES: ReadonlySet<string> = new Set(['unsupported', 'NE_RT_NATNTIM', 'NE_RT_NATPRME']);
/** The icon's path inside the bundle the launcher makes for Neutralino (`desktop/launcher/shellBundle.mts`). */
const TRAY_ICON = '/icon.png';
/** How long the window gets to close by itself. A dialog left open keeps Neutralino from hearing that it should. */
const QUIT_MS_MAX = 1_500;
/** How often a change is asked for that the window manager can let go by, and how long it gets to happen. */
const CHANGE_ATTEMPTS_MAX = 8;
const CHANGE_ANSWER_MS = 150;

const pause = (durationMs: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, durationMs));

export function createShellEvents(): ShellEvents {
  const listeners = new Set<(event: ShellEvent) => void>();
  return {
    emit: (event) => {
      for (const listener of [...listeners]) {
        listener(event);
      }
    },
    listen: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** `current` is asked at every call, because the window attaches after the server has started and may leave before it. */
export function createShellBridge(events: ShellEvents, current: () => AttachedShell | undefined): ShellBridge {
  const ask = async (method: string, data: Readonly<Record<string, unknown>> = {}, wait: 'machine' | 'person' = 'machine'): Promise<ShellResult<unknown>> =>
    (await current()?.connection.call(method, data, wait)) ?? DETACHED;

  const tell = async (method: string, data: Readonly<Record<string, unknown>> = {}): Promise<ShellResult<undefined>> => {
    const reply = await ask(method, data);
    return reply.ok ? success(undefined) : reply;
  };

  const read = async <T>(method: string, guard: (value: unknown) => value is T): Promise<ShellResult<T>> => checked(await ask(method), method, guard);

  /**
   * Asks until it holds. The window manager makes the change some time later, and lets it go by while it is busy with a
   * new window; a size that is asked for before the change is made would be undone by it. A window manager may also refuse
   * for good, as tiling ones do, and that is its right: so the asking ends, and ends well.
   */
  const setMaximized = async (wanted: 'on' | 'off'): Promise<ShellResult<undefined>> => {
    let changed: ShellResult<undefined> = success(undefined);
    for (let attempt = 0; attempt < CHANGE_ATTEMPTS_MAX && changed.ok; attempt += 1) {
      changed = await tell(wanted === 'on' ? 'window.maximize' : 'window.unmaximize');
      await pause(CHANGE_ANSWER_MS);
      const now = await read('window.isMaximized', isFlag);
      if (!now.ok || now.value === (wanted === 'on')) {
        return changed;
      }
    }
    return changed;
  };

  /**
   * Asks until the window has the size, for the same reasons. GTK sends the window manager nothing for a size equal to the
   * last one it sent, even when that one was undone since, so a repeat goes by way of a size one pixel off.
   */
  const resize = async (size: { readonly width: number; readonly height: number }): Promise<ShellResult<undefined>> => {
    let resized = await tell('window.setSize', size);
    let heldCount = 0;
    for (let attempt = 1; attempt < CHANGE_ATTEMPTS_MAX && resized.ok; attempt += 1) {
      await pause(CHANGE_ANSWER_MS);
      const now = await ask('window.getSize');
      const held = now.ok && isRecord(now.value) && now.value['width'] === size.width && now.value['height'] === size.height;
      heldCount = held ? heldCount + 1 : 0;
      // Seen twice: a window manager that is late can still undo it after the first look.
      if (!now.ok || heldCount === 2) {
        return resized;
      }
      if (!held) {
        await tell('window.setSize', { ...size, width: size.width + 1 });
        resized = await tell('window.setSize', size);
      }
    }
    return resized;
  };

  const freshPageSupport = new WeakMap<ShellConnection, Promise<ShellResult<undefined>>>();

  const probeFreshPage = async (): Promise<ShellResult<undefined>> => {
    const shell = current();
    if (shell === undefined) {
      return DETACHED;
    }
    const known = freshPageSupport.get(shell.connection);
    if (known !== undefined) {
      return await known;
    }
    // Without a `url` the shell only says whether it can.
    const probed = tell('window.freshPage').then((reply) => (!reply.ok && isUnsupported(reply.error) ? UNSUPPORTED : reply));
    freshPageSupport.set(shell.connection, probed);
    const answer = await probed;
    // A probe that got no answer says nothing about the program, so the next call asks again.
    if (!answer.ok && answer.error.kind !== 'unsupported') {
      freshPageSupport.delete(shell.connection);
    }
    return answer;
  };

  return {
    probeFreshPage,
    freshPage: async (url) => {
      const support = await probeFreshPage();
      return support.ok ? await tell('window.freshPage', { url }) : support;
    },
    isAttached: () => current() !== undefined,
    pickFolder: async (options) => chosenPath(await ask('os.showFolderDialog', pickerData(options), 'person'), 'os.showFolderDialog'),
    pickFiles: async (options) => {
      const data = { ...pickerData(options), ...filterData(options.filters), multiSelections: options.choose === 'many' };
      return checked(await ask('os.showOpenDialog', data, 'person'), 'os.showOpenDialog', isPathList);
    },
    pickSaveFile: async (options) =>
      chosenPath(await ask('os.showSaveDialog', { ...pickerData(options), ...filterData(options.filters) }, 'person'), 'os.showSaveDialog'),
    showInFileManager: async (file) => (current() === undefined ? DETACHED : await showInFileManager(file)),
    openExternal: async (url) => (current() === undefined ? DETACHED : await openExternalUrl(url)),
    readClipboardText: () => read('clipboard.readText', isText),
    writeClipboardText: (text) => tell('clipboard.writeText', { data: text }),
    window: {
      show: () => tell('window.show'),
      minimize: () => tell('window.minimize'),
      maximize: () => setMaximized('on'),
      unmaximize: () => setMaximized('off'),
      isMaximized: () => read('window.isMaximized', isFlag),
      setFullScreen: (state) => tell(state === 'on' ? 'window.setFullScreen' : 'window.exitFullScreen'),
      isFullScreen: () => read('window.isFullScreen', isFlag),
      setTitle: (title) => tell('window.setTitle', { title }),
      focus: () => tell('window.focus'),
      getBounds: async () => {
        const size = await ask('window.getSize');
        if (!size.ok) {
          return size;
        }
        const position = await ask('window.getPosition');
        if (!position.ok) {
          return position;
        }
        const bounds = parseRectangle({ ...(isRecord(size.value) ? size.value : {}), ...(isRecord(position.value) ? position.value : {}) });
        return bounds === undefined ? failure({ kind: 'invalid', message: 'the window gave no bounds' }) : success(bounds);
      },
      setBounds: async (bounds) => {
        // The minimum goes with every size: Neutralino forgets the one it was started with when a call leaves it out.
        const size = { width: bounds.width, height: bounds.height, minWidth: WINDOW_SIZE.widthPxMin, minHeight: WINDOW_SIZE.heightPxMin };
        const resized = await resize(size);
        return resized.ok ? await tell('window.move', { x: bounds.x, y: bounds.y }) : resized;
      },
      close: () => {
        if (current() === undefined) {
          return DETACHED;
        }
        events.emit({ kind: 'closeRequested' });
        return success(undefined);
      },
    },
    setTray: (items) => tell('os.setTray', { icon: TRAY_ICON, menuItems: items }),
    onEvent: events.listen,
    quit: async () => {
      const shell = current();
      if (shell !== undefined) {
        await quitShell(shell);
      }
    },
  };
}

async function quitShell(shell: AttachedShell): Promise<void> {
  if (OPERATING_SYSTEM === 'linux') {
    // Not `app.exit`, which takes GTK apart on one thread while another still uses it: one close in about seventy ended
    // in a crash report. Neutralino's answer to this signal is to leave at once.
    askToEnd(shell.process);
  } else {
    // Not through the line of calls: one that is waiting for a person would hold it up.
    shell.connection.post('app.exit', { code: 0 });
  }
  await groupEndsWithin(shell.process, QUIT_MS_MAX);
  // A dialog's program is in the group too, and does not end with the window it belongs to.
  await stopProcessGroup(shell.process);
}

function pickerData(options: PickerOptions): Readonly<Record<string, unknown>> {
  return { title: options.title, ...(options.startAt === undefined ? {} : { defaultPath: options.startAt }) };
}

function filterData(filters: readonly FileFilter[] | undefined): Readonly<Record<string, unknown>> {
  return filters === undefined || filters.length === 0 ? {} : { filters };
}

function chosenPath(reply: ShellResult<unknown>, method: string): ShellResult<string | undefined> {
  const path = checked(reply, method, isText);
  // Neutralino answers a canceled dialog with an empty path.
  return path.ok && path.value === '' ? success(undefined) : path;
}

function checked<T>(reply: ShellResult<unknown>, method: string, guard: (value: unknown) => value is T): ShellResult<T> {
  if (!reply.ok) {
    return reply;
  }
  return guard(reply.value) ? success(reply.value) : failure({ kind: 'invalid', message: `${method} answered with something else` });
}

const isUnsupported = (error: ShellFailure): boolean => error.kind === 'refused' && UNSUPPORTED_CODES.has(error.code);
const isText = (value: unknown): value is string => typeof value === 'string';
const isFlag = (value: unknown): value is boolean => typeof value === 'boolean';
const isPathList = (value: unknown): value is readonly string[] => Array.isArray(value) && value.every(isText);
