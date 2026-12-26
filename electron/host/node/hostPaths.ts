// Where Webstudio keeps its files on this computer, and which version it is: `app.getPath('userData' | 'logs')` and
// `app.getVersion()` without Electron.
//
// The user data folder is exactly the one Electron used for an app named "Webstudio", so settings, the projects list,
// thumbnails and connections are found without a migration. Electron's rules, from `app.getPath`:
//
//   userData   Linux    $XDG_CONFIG_HOME/Webstudio, else ~/.config/Webstudio
//              macOS    ~/Library/Application Support/Webstudio
//              Windows  %APPDATA%\Webstudio
//   logs       macOS    ~/Library/Logs/Webstudio; elsewhere a `logs` folder in userData
//
// Cache is new: Electron gave the app no cache folder of its own (Chromium's caches sit in userData), so it follows
// each platform's convention, and nothing has to be carried over.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assert } from '../../../shared/core/assert';
import { record, text } from '../../../shared/core/boundary';

/** `productName` in package.json, which is the name Electron gave its folders. Capitalised on every platform. */
const APP_FOLDER = 'Webstudio';

export interface AppFolders {
  readonly userData: string;
  readonly cache: string;
  readonly logs: string;
}

export interface FoldersHost {
  readonly platform: NodeJS.Platform;
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly homeDirectory: string;
}

/** The folders' paths. Nothing is created: a caller makes a folder when it first writes to it, as it did under Electron. */
export function appFolders(host: FoldersHost = { platform: process.platform, environment: process.env, homeDirectory: os.homedir() }): AppFolders {
  if (host.platform === 'darwin') {
    const library = path.posix.join(host.homeDirectory, 'Library');
    return {
      userData: path.posix.join(library, 'Application Support', APP_FOLDER),
      cache: path.posix.join(library, 'Caches', APP_FOLDER),
      logs: path.posix.join(library, 'Logs', APP_FOLDER),
    };
  }
  if (host.platform === 'win32') {
    const { join } = path.win32;
    const roaming = absoluteOr(host.environment['APPDATA'], join(host.homeDirectory, 'AppData', 'Roaming'), path.win32);
    const local = absoluteOr(host.environment['LOCALAPPDATA'], join(host.homeDirectory, 'AppData', 'Local'), path.win32);
    const userData = join(roaming, APP_FOLDER);
    // A cache stays on this computer; %APPDATA% follows the person around a company network.
    return { userData, cache: join(local, APP_FOLDER, 'Cache'), logs: join(userData, 'logs') };
  }
  const { join } = path.posix;
  const config = absoluteOr(host.environment['XDG_CONFIG_HOME'], join(host.homeDirectory, '.config'), path.posix);
  const cache = absoluteOr(host.environment['XDG_CACHE_HOME'], join(host.homeDirectory, '.cache'), path.posix);
  const userData = join(config, APP_FOLDER);
  return { userData, cache: join(cache, APP_FOLDER), logs: join(userData, 'logs') };
}

// The XDG specification says a relative path in these variables is ignored. Chromium would resolve it against the
// folder it was started in, which is a different folder at every launch and nobody's intention.
function absoluteOr(value: string | undefined, fallback: string, paths: Pick<path.PlatformPath, 'isAbsolute'>): string {
  return value !== undefined && paths.isAbsolute(value) ? value : fallback;
}

/** package.json as the build ships it: beside `dist/`, four folders above this module (dist/electron/host/node). */
const PACKAGE_FILE = path.join(__dirname, '..', '..', '..', '..', 'package.json');

/** The app's version. A missing or unreadable package.json is a broken build, not something to carry on from, so it throws. */
export function appVersion(packageFile: string = PACKAGE_FILE): string {
  const contents: unknown = JSON.parse(fs.readFileSync(packageFile, 'utf8'));
  const version = text(record(contents)['version']);
  assert(/^\d+\.\d+\.\d+/.test(version), `appVersion: ${packageFile} names a version`);
  return version;
}
