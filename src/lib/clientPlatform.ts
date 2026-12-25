// The operating system of the computer the person types on: what a shortcut's keys and its label follow.
//
// `window.avb.platform` is the computer the project's files are on, and paths are split and compared by it. In
// Electron's own window the two are one computer. In a browser tab they need not be (the server in a Linux
// subsystem, the browser on Windows), so the tab's transport says which system the browser runs on
// (src/ipc/transport/browserBridge.ts) and everything about keys reads it here.

/**
 * What the page runs in: Electron's own window, a browser's tab, or the desktop shell's window, which is the system's
 * webview in a window the system decorates (desktop/README.md).
 */
export type ClientKind = 'electron' | 'tab' | 'shell';

let declared: NodeJS.Platform | undefined;
let kind: ClientKind = 'electron';

/** Says the page was served by the server, to a browser on `platform`. Called once, before the first render, by its transport. */
export function declareBrowserClient(platform: NodeJS.Platform, runsIn: Exclude<ClientKind, 'electron'>): void {
  declared = platform;
  kind = runsIn;
}

export function clientKind(): ClientKind {
  return kind;
}

/** The system the person's keyboard belongs to. */
export function clientPlatform(): NodeJS.Platform {
  if (declared !== undefined) {
    return declared;
  }
  if (typeof window === 'undefined') {
    return 'linux';
  }
  return window.avb?.platform ?? platformOfBrowser(navigator.platform);
}

/** The system a browser says it runs on (`navigator.platform`: "MacIntel", "Win32", "Linux x86_64"). */
export function platformOfBrowser(navigatorPlatform: string): NodeJS.Platform {
  if (/Mac|iPhone|iPad/.test(navigatorPlatform)) {
    return 'darwin';
  }
  return /Win/.test(navigatorPlatform) ? 'win32' : 'linux';
}

/**
 * Whose window buttons the title bar keeps clear of (`data-platform`, src/app/styles.css): the system's in Electron's
 * window, which has no frame of its own, so the title bar is also what the window is dragged by. Nobody's in a browser
 * tab or the desktop shell: their window has a frame outside the page, with its own buttons and its own title.
 */
export function windowButtonsPlatform(): string {
  return declared === undefined ? clientPlatform() : 'browser';
}
