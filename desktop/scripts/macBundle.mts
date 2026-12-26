// The macOS app bundle around the app folder. NOT RUN YET: it was written on Linux, and needs `osacompile` and `plutil`,
// which every macOS has.
//
// Why two bundles. macOS does not put a clicked link on a command line: it sends the app an event, and Neutralino does
// not listen for it. The one thing on every Mac that can receive the event and needs no compiler is an AppleScript
// applet. So `Webstudio.app` is an applet that starts the launcher with what it was given and ends, and the window is a
// second bundle inside it, which gives the window its name, its icon and the right to load a page over plain HTTP from
// this computer.

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

const APP_ID = 'com.webstudio.editor';
/** Where the app folder is inside the bundle. */
const APP_FOLDER_IN_BUNDLE = path.join('Contents', 'Resources', 'app');

export interface MacBundle {
  readonly bundle: string;
  readonly version: string;
  /** Paths inside the app folder. */
  readonly runtime: string;
  readonly launcher: string;
  readonly iconFile: string;
}

/** Every value is passed through `quoted form of`, so a link is an argument of the launcher and never part of a command. */
export function launcherScript(runtime: string, launcher: string): string {
  return `on run
  startWebstudio("")
end run

on open location theLink
  startWebstudio(theLink)
end open location

on open theItems
  repeat with theItem in theItems
    startWebstudio(POSIX path of theItem)
  end repeat
end open

on startWebstudio(theTarget)
  set appFolder to (POSIX path of (path to me)) & "${APP_FOLDER_IN_BUNDLE}/"
  do shell script (quoted form of (appFolder & "${runtime}")) & " " & (quoted form of (appFolder & "${launcher}")) & " " & (quoted form of theTarget) & " > /dev/null 2>&1 &"
end startWebstudio
`;
}

/** What the outer bundle tells macOS: the links and folders it opens. */
export function launcherProperties(version: string): Readonly<Record<string, unknown>> {
  return {
    CFBundleIdentifier: APP_ID,
    CFBundleName: 'Webstudio',
    CFBundleShortVersionString: version,
    CFBundleVersion: version,
    CFBundleURLTypes: [{ CFBundleURLName: 'Webstudio project link', CFBundleURLSchemes: ['webstudio'] }],
    CFBundleDocumentTypes: [{ CFBundleTypeName: 'Folder', CFBundleTypeRole: 'Editor', LSHandlerRank: 'Alternate', LSItemContentTypes: ['public.folder'] }],
    // It runs for a moment, and the window has the Dock icon.
    LSUIElement: true,
    LSMinimumSystemVersion: '13.0.0',
  };
}

/** What the inner bundle, the window, tells macOS. */
export function windowProperties(version: string): Readonly<Record<string, unknown>> {
  return {
    CFBundleIdentifier: `${APP_ID}.window`,
    CFBundleName: 'Webstudio',
    CFBundleExecutable: 'webstudio',
    CFBundleIconFile: 'icon.icns',
    CFBundlePackageType: 'APPL',
    CFBundleShortVersionString: version,
    CFBundleVersion: version,
    NSHighResolutionCapable: true,
    NSAppTransportSecurity: { NSAllowsLocalNetworking: true },
    NSMicrophoneUsageDescription: 'Webstudio uses the microphone only when you press the microphone button to dictate a message to the AI panel.',
    LSMinimumSystemVersion: '13.0.0',
  };
}

/** Makes the outer bundle, empty but for its script, and returns where the app folder goes. */
export function makeLauncherBundle(mac: MacBundle): string {
  const script = `${mac.bundle}.applescript`;
  fs.writeFileSync(script, launcherScript(mac.runtime, mac.launcher));
  execFileSync('osacompile', ['-o', mac.bundle, script]);
  fs.rmSync(script);
  fs.copyFileSync(mac.iconFile, path.join(mac.bundle, 'Contents', 'Resources', 'applet.icns'));
  setProperties(path.join(mac.bundle, 'Contents', 'Info.plist'), launcherProperties(mac.version));
  return path.join(mac.bundle, APP_FOLDER_IN_BUNDLE);
}

/** Makes the window's bundle around the Neutralino program. */
export function makeWindowBundle(bundle: string, program: string, iconFile: string, version: string): void {
  fs.mkdirSync(path.join(bundle, 'Contents', 'MacOS'), { recursive: true });
  fs.mkdirSync(path.join(bundle, 'Contents', 'Resources'), { recursive: true });
  fs.copyFileSync(program, path.join(bundle, 'Contents', 'MacOS', 'webstudio'));
  fs.chmodSync(path.join(bundle, 'Contents', 'MacOS', 'webstudio'), 0o755);
  fs.copyFileSync(iconFile, path.join(bundle, 'Contents', 'Resources', 'icon.icns'));
  const properties = path.join(bundle, 'Contents', 'Info.plist');
  execFileSync('plutil', ['-create', 'xml1', properties]);
  setProperties(properties, windowProperties(version));
}

function setProperties(file: string, properties: Readonly<Record<string, unknown>>): void {
  for (const [key, value] of Object.entries(properties)) {
    const [type, text] =
      typeof value === 'string' ? ['-string', value] : typeof value === 'boolean' ? ['-bool', value ? 'YES' : 'NO'] : ['-json', JSON.stringify(value)];
    execFileSync('plutil', ['-replace', key, type, text, file]);
  }
}
