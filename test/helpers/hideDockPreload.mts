// Keeps every Electron process the gate starts out of the macOS Dock.
//
// Goal: a test or probe that opens a window must not add a Dock tile, bounce, or
// outlive its test as a stray icon. On macOS each Electron process launched from a
// terminal is a regular app with its own tile; sixteen suites at once filled the Dock.
//
// Method: the gate puts `--require <this file>` in NODE_OPTIONS for its test
// commands, so the Electron main process of every probe, in every suite, runs this
// before the probe's own code, with no edit to any probe. It hides the Dock tile at once,
// which also moves the process from the "Foreground" to the "UIElement" activation
// policy; windows, focus and input are unaffected, so :hover and key probes still pass.
//
// Why a deferral: NODE_OPTIONS preloads run before Electron installs its built-in `electron`
// module. A require made now would resolve to the npm package of that name, which exports only the
// binary's path (and Node caches it, so a later require would get the path too). One `setImmediate`
// later the built-in is installed, and that is still before `app` is ready and any window opens.
// Everywhere else (plain Node, renderer and helper processes, Windows, Linux) this does nothing.
//
// Why `.mts`: Node runs this file itself, with its type stripping, as an ES module that `--require` loads (require of
// an ES module), in plain Node and in Electron's own Node (24.x strips types too). The `.mts` name says it is an ES
// module; as `.ts` in a package with no "type", Node would guess, and print a warning on every process's stderr. So
// the syntax stays erasable, and `electron` is required through createRequire, one turn later, as the deferral above
// says.

import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installWindowHiding } from './hideWindows.mts';

const require = createRequire(import.meta.url);

// The electron built-in, read as what it is to this file: a value to narrow, not a typed import.
function electronBuiltIn(): object | undefined {
  const electron: unknown = require('electron');
  return typeof electron === 'object' && electron !== null ? electron : undefined;
}

// One property of an Electron value, or undefined: the built-in's members are objects and classes (Menu is a class).
function propertyOf(value: unknown, name: string): unknown {
  const readable = (typeof value === 'object' && value !== null) || typeof value === 'function';
  return readable ? Reflect.get(value, name) : undefined;
}

function hideDock(): void {
  const dock = propertyOf(propertyOf(electronBuiltIn(), 'app'), 'dock');
  const hide = propertyOf(dock, 'hide');
  // Loud on purpose: a probe that silently kept its Dock tile is the failure this file exists to end.
  if (typeof hide !== 'function') {
    throw new Error('hideDockPreload: the electron built-in is not installed one turn after startup');
  }
  Reflect.apply(hide, dock, []);
}

// Test windows stay off the person's screen too (hideWindows.mts says how); this runs on every platform.
function hideWindows(): void {
  const electron = electronBuiltIn();
  if (electron === undefined || Reflect.get(electron, 'app') === undefined) {
    throw new Error('hideDockPreload: the electron built-in is not installed one turn after startup');
  }
  installWindowHiding(electron);
}

// A test run never touches the person's login keychain or their app data. Without the mock keychain macOS puts up
// "Keychain Not Found" or asks for the "Electron Key" while a run is going: Chromium's safe storage gets an in-memory
// key instead. A probe that names no user-data folder gets a temporary one, removed when it exits, so no probe shares
// (or writes) the folder under the person's Application Support. Both are set before `app` is ready. This runs after
// the entry script's own first pass, so a userData path the entry has already set is left alone.
function isolateProfile(): void {
  const app = propertyOf(electronBuiltIn(), 'app');
  if (!isProfileApp(app)) {
    throw new Error('hideDockPreload: the electron built-in is not installed one turn after startup');
  }
  app.commandLine.appendSwitch('use-mock-keychain');
  const untouched = app.getPath('userData') === path.join(app.getPath('appData'), app.getName());
  if (app.commandLine.hasSwitch('user-data-dir') || !untouched) {
    return;
  }
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'webstudio-test-profile-'));
  app.setPath('userData', directory);
  process.once('exit', () => {
    try {
      fs.rmSync(directory, { recursive: true, force: true });
    } catch {
      // A helper process may still hold a file; the folder is in the temporary directory.
    }
  });
}

// A probe's window has no menu bar. Off the Mac, Electron gives an app that sets no menu a default one, and the bar is laid
// into the window a moment after it opens: the page shrinks by its height, and the app closes an open menu on a resize, so a
// probe that had just opened one found it gone. It failed four suites in one gate run and about half the runs of two others.
// The real app builds its own menu later, which replaces this.
function removeDefaultMenu(): void {
  const menu = propertyOf(electronBuiltIn(), 'Menu');
  const setApplicationMenu = propertyOf(menu, 'setApplicationMenu');
  if (typeof setApplicationMenu !== 'function') {
    throw new Error('hideDockPreload: the electron built-in is not installed one turn after startup');
  }
  // eslint-disable-next-line webstudio/no-null -- Electron spells "no menu" as null.
  Reflect.apply(setApplicationMenu, menu, [null]);
}

// What isolating the profile uses of Electron's `app`.
interface ProfileApp {
  readonly commandLine: { appendSwitch(name: string): void; hasSwitch(name: string): boolean };
  getPath(name: 'userData' | 'appData'): string;
  getName(): string;
  setPath(name: 'userData', value: string): void;
}

// Electron's `app`, once the built-in is installed: it has a command line.
function isProfileApp(app: unknown): app is ProfileApp {
  return typeof app === 'object' && app !== null && Reflect.get(app, 'commandLine') !== undefined;
}

// Only Electron's main process on macOS has a Dock tile; every other process stops here.
if (process.versions.electron !== undefined && process.type === 'browser') {
  setImmediate(isolateProfile);
  if (process.platform === 'darwin') {
    setImmediate(hideDock);
  } else {
    setImmediate(removeDefaultMenu);
  }
  setImmediate(hideWindows);
}
