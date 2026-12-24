// The operating system of the computer the person types on: what a shortcut's keys and its label follow.
//
// `window.avb.platform` is the computer the project's files are on, and paths are split and compared by it. In
// Electron's own window the two are one computer. In a browser tab they need not be (the server in a Linux
// subsystem, the browser on Windows), so the tab's transport says which system the browser runs on
// (src/ipc/transport/browserBridge.ts) and everything about keys reads it here.

let declared: NodeJS.Platform | undefined;

/** Says the page runs in a browser on `platform`. Called once, before the first render, by the browser's transport. */
export function declareBrowserClient(platform: NodeJS.Platform): void {
  declared = platform;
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
 * Whose window buttons the title bar keeps clear of (`data-platform`, src/app/styles.css): the system's in the
 * product's own frameless window, nobody's in a browser tab, whose buttons are outside the page.
 */
export function windowButtonsPlatform(): string {
  return declared === undefined ? clientPlatform() : 'browser';
}
