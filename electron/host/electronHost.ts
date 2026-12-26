// Electron as the services see it: the PlatformHost (electron/host/platformHost.ts) built from Electron's own
// modules. Those are passed in by electron/main.ts, never imported here, so a test of this file can hand it
// stand-ins, and the services' own suites (test/helpers/serverHarness.ts) never load Electron at all.
//
// Nothing is read from Electron as this runs except what is known before the app is ready (its paths, its version,
// whether it is packaged). Everything else is read when a service asks.
import type { App, BrowserWindow, Clipboard, Dialog, NativeImage, SafeStorage, Shell, SystemPreferences, UtilityProcess, ForkOptions } from 'electron';
import { err } from '../../shared/core/result';
import { measurePage, photographPage } from './electronCapture';
import type { PlatformHost, PlatformPage, PlatformUpdates } from './platformHost';

/** The Electron modules the host is made of. */
export interface ElectronModules {
  readonly app: Pick<
    App,
    'getPath' | 'getVersion' | 'getAppPath' | 'getName' | 'getLocale' | 'getPreferredSystemLanguages' | 'addRecentDocument' | 'isPackaged' | 'on'
  >;
  readonly safeStorage: Pick<SafeStorage, 'isEncryptionAvailable' | 'getSelectedStorageBackend' | 'encryptString' | 'decryptString'>;
  readonly shell: Pick<Shell, 'trashItem' | 'showItemInFolder' | 'openExternal'>;
  readonly clipboard: Pick<Clipboard, 'writeText'>;
  readonly dialog: Pick<Dialog, 'showOpenDialog' | 'showMessageBox'>;
  readonly utilityProcess: { fork(modulePath: string, args?: string[], options?: ForkOptions): UtilityProcess };
  readonly BrowserWindow: typeof BrowserWindow;
  readonly nativeImage: { createFromBuffer(buffer: Buffer): NativeImage };
  readonly systemPreferences: Pick<SystemPreferences, 'getMediaAccessStatus' | 'askForMediaAccess'>;
}

/** What main.ts holds and the host needs: the window, and the two members that are about it. */
export interface ElectronWindowSide {
  /** The app's window, when it is open: dialogs are sheets on it. */
  readonly window: () => BrowserWindow | undefined;
  readonly page: PlatformPage;
  readonly updates: PlatformUpdates;
}

export function electronPlatformHost(electron: ElectronModules, side: ElectronWindowSide): PlatformHost {
  const { app, safeStorage, shell, clipboard, dialog, utilityProcess, nativeImage, systemPreferences } = electron;
  return {
    build: app.isPackaged ? { kind: 'packaged' } : { kind: 'development', appPath: app.getAppPath() },
    version: () => app.getVersion(),
    paths: {
      userData: () => app.getPath('userData'),
      home: () => app.getPath('home'),
      documents: () => app.getPath('documents'),
    },
    systemLanguages: () => (typeof app.getPreferredSystemLanguages === 'function' ? app.getPreferredSystemLanguages() : [app.getLocale()]),
    secrets: {
      available: () => safeStorage.isEncryptionAvailable(),
      // Linux's `basic_text` backend is not encryption: what it seals, another program of the same person can read.
      strong: () => process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text',
      encrypt: (text) => safeStorage.encryptString(text),
      decrypt: (data) => safeStorage.decryptString(data),
    },
    shell: {
      trashItem: (target) => shell.trashItem(target),
      showItemInFolder: (target) => shell.showItemInFolder(target),
      openExternal: (url) => shell.openExternal(url),
      // The Dock menu's and the taskbar's recent list; picking one comes back as `open-file` on macOS.
      noteRecentProject: (projectPath) => app.addRecentDocument(projectPath),
      freshPage: () => Promise.resolve(err({ kind: 'unsupported' })),
    },
    clipboard: { writeText: (text) => clipboard.writeText(text) },
    dialogs: {
      showOpenDialog: (options) => {
        const window = side.window();
        return window === undefined ? dialog.showOpenDialog(options) : dialog.showOpenDialog(window, options);
      },
      showMessageBox: (options) => {
        const window = side.window();
        return window === undefined ? dialog.showMessageBox(options) : dialog.showMessageBox(window, options);
      },
    },
    utility: { fork: (module, args, options) => utilityProcess.fork(module, args, options) },
    capture: {
      photographPage: (request) => photographPage(electron.BrowserWindow, request),
      measurePage: (request) => measurePage(electron.BrowserWindow, request),
      shrinkImage: async (bytes, { width, quality }) => {
        const image = nativeImage.createFromBuffer(bytes);
        if (image.isEmpty()) {
          return undefined;
        }
        return (image.getSize().width > width ? image.resize({ width, quality: 'good' }) : image).toJPEG(quality);
      },
    },
    page: side.page,
    lifecycle: { onWillQuit: (listener) => app.on('will-quit', listener) },
    // The microphone as the system sees it. In development the application is Electron itself,
    // listed under "Electron" in System Settings; installed, it is "Webstudio" (app.getName()).
    microphone: () => ({
      platform: process.platform,
      appName: app.isPackaged ? app.getName() : 'Electron', // i18n-ignore: the development host's real name.
      mediaAccessStatus: () => systemPreferences.getMediaAccessStatus('microphone'),
      askForAccess: () => systemPreferences.askForMediaAccess('microphone'),
      openExternal: (url) => shell.openExternal(url),
    }),
    updates: side.updates,
  };
}
