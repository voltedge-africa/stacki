// Keeps every window a test opens off the owner's screen.
//
// Goal: a gate run is background work. No test or probe may put a window in front of the person
// running it, take keyboard focus from the app they are typing in, or leave a tile in Mission Control.
//
// Method: `installWindowHiding(electron)` patches the main process once. Every BrowserWindow is made
// fully transparent and click-through when it is shown, and `show`, `showInactive` and `focus`
// are redirected so a window opened visibly is moved beyond the display (x = y = -32000) and shown
// without activation. Transparent plus off-screen keeps Chromium painting (a probe still captures real
// frames), while the window is nowhere a person could see, click or type into. Pages still get real
// input through `webContents.sendInputEvent` and focus emulation, neither of which needs the OS to
// activate the window. `hideDockPreload.mts` loads this for every gate Electron process.
//
// Why not only `show: false`: a probe that drives the real app gets a main window the app's own code reveals
// on its first frame (windowReveal.ts); a test cannot pass that window an option.

export const OFFSCREEN_PX = -32000;
const INSTALLED = Symbol.for('webstudio.hideWindows.installed');

/** What hiding needs of a BrowserWindow; a stand-in in a test provides the same. */
export interface HideableWindow {
  setOpacity(opacity: number): void;
  setIgnoreMouseEvents(ignore: boolean): void;
  setPosition(x: number, y: number): void;
  isVisible(): boolean;
}

// The prototype's methods are replaced, so they are writable here.
interface WindowPrototype extends HideableWindow {
  show(): void;
  showInactive(): void;
  focus(): void;
}

interface WindowElectron {
  readonly app: { on(event: 'browser-window-created', listener: (event: unknown, window: HideableWindow) => void): unknown };
  readonly BrowserWindow: { readonly prototype: WindowPrototype };
}

// The electron built-in, or a stand-in shaped like it: an object with BrowserWindow and app.
function isWindowElectron(electron: unknown): electron is WindowElectron {
  return (
    typeof electron === 'object' && electron !== null && Reflect.get(electron, 'BrowserWindow') !== undefined && Reflect.get(electron, 'app') !== undefined
  );
}

/** Makes one window invisible, unfocusable and click-through. */
export function hideWindow(window: HideableWindow): void {
  const setOpacity: unknown = window.setOpacity;
  if (typeof setOpacity !== 'function') {
    throw new Error('Assertion failed: hideWindow takes a BrowserWindow');
  }
  window.setOpacity(0);
  window.setIgnoreMouseEvents(true);
}

/** Patches `electron.BrowserWindow` and `electron.app` once; returns whether this call installed it. */
export function installWindowHiding(electron: unknown): boolean {
  if (!isWindowElectron(electron)) {
    throw new Error('Assertion failed: installWindowHiding takes the electron built-in');
  }
  const { app, BrowserWindow } = electron;
  if (Reflect.get(BrowserWindow.prototype, INSTALLED) === true) {
    return false;
  }
  Reflect.set(BrowserWindow.prototype, INSTALLED, true);
  const showInactive = BrowserWindow.prototype.showInactive;
  const moveOffscreen = (window: HideableWindow): void => {
    hideWindow(window);
    window.setPosition(OFFSCREEN_PX, OFFSCREEN_PX);
  };
  BrowserWindow.prototype.show = function show(this: WindowPrototype) {
    moveOffscreen(this);
    showInactive.call(this);
  };
  BrowserWindow.prototype.showInactive = function showInactiveHidden(this: WindowPrototype) {
    moveOffscreen(this);
    showInactive.call(this);
  };
  // A window that never takes OS focus cannot pull the person out of the app they are typing in.
  BrowserWindow.prototype.focus = function focus() {};
  // Only a window that is already visible is touched here: a hidden one (show: false) is left exactly as the
  // test made it, because a fully transparent window is treated as occluded on macOS and Chromium then
  // stops the visibility signals a test reads (the asset grid's tiles reported none visible on CI). A hidden
  // window is made invisible at the moment it is shown, by the patched `show` above.
  app.on('browser-window-created', (_event, window) => {
    if (window.isVisible()) {
      moveOffscreen(window);
    }
  });
  return true;
}
