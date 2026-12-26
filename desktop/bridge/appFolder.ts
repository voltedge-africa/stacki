// The app folder and its manifest, `app.json`: the one place that says which files make up the app and how the server is
// started. The packaging script writes it (`desktop/scripts/packageApp.mts`); the launcher reads it.
//
// In a command, an entry that starts with `./` is a path inside the app folder. Everything else is passed as written.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { OperatingSystem } from './operatingSystem.ts';
import { isTextList } from './launchProtocol.ts';
import { failure, isRecord, parseJson, success, type Result } from './shellResult.ts';

export const APP_MANIFEST_FILE = 'app.json';

export interface AppFolder {
  readonly folder: string;
  readonly version: string;
  /** The server and its arguments, ready to start. */
  readonly serverCommand: readonly [string, ...string[]];
  /** The command that starts this launcher again. */
  readonly launcherCommand: readonly [string, ...string[]];
  /** The Neutralino program. */
  readonly shellProgram: string;
  readonly shellConfigFile: string;
  readonly iconFile: string;
  /** The public key updates must be signed with (PEM); a build without one takes no update. */
  readonly updateKey: string | undefined;
  /** Where the update feed is; a build without one takes no update. */
  readonly updateFeed: string | undefined;
}

export function readAppFolder(folder: string): Result<AppFolder, string> {
  let text: string;
  try {
    text = fs.readFileSync(path.join(folder, APP_MANIFEST_FILE), 'utf8');
  } catch {
    return failure(`${folder} is not a Webstudio app folder: it has no ${APP_MANIFEST_FILE}`);
  }
  const manifest = parseJson(text);
  if (!isRecord(manifest) || typeof manifest['version'] !== 'string') {
    return failure(`${APP_MANIFEST_FILE} names no version`);
  }
  const serverCommand = commandIn(folder, manifest['server']);
  const launcherCommand = commandIn(folder, manifest['launcher']);
  const { shell, shellConfig, icon } = manifest;
  if (serverCommand === undefined || launcherCommand === undefined) {
    return failure(`${APP_MANIFEST_FILE} names no command for the server or the launcher`);
  }
  if (typeof shell !== 'string' || typeof shellConfig !== 'string' || typeof icon !== 'string') {
    return failure(`${APP_MANIFEST_FILE} names no shell, shell configuration or icon`);
  }
  return success({
    folder,
    version: manifest['version'],
    serverCommand,
    launcherCommand,
    shellProgram: inside(folder, shell),
    shellConfigFile: inside(folder, shellConfig),
    iconFile: inside(folder, icon),
    updateKey: typeof manifest['updateKey'] === 'string' ? manifest['updateKey'] : undefined,
    updateFeed: typeof manifest['updateFeed'] === 'string' ? manifest['updateFeed'] : undefined,
  });
}

function commandIn(folder: string, input: unknown): readonly [string, ...string[]] | undefined {
  if (!isTextList(input)) {
    return undefined;
  }
  const [program, ...args] = input.map((entry) => inside(folder, entry));
  return program === undefined ? undefined : [program, ...args];
}

function inside(folder: string, entry: string): string {
  return entry.startsWith('./') ? path.join(folder, entry) : entry;
}

/** The same folder Webstudio has always kept its settings in, so a person who updates finds them. */
export function defaultDataFolder(environment: NodeJS.ProcessEnv, system: OperatingSystem): string {
  switch (system) {
    case 'macos':
      return path.join(os.homedir(), 'Library', 'Application Support', 'Webstudio');
    case 'windows':
      return path.join(environment['APPDATA'] ?? path.join(os.homedir(), 'AppData', 'Roaming'), 'Webstudio');
    case 'linux': {
      const configFolder = environment['XDG_CONFIG_HOME'];
      // The specification says a relative value is to be ignored.
      return path.join(configFolder !== undefined && path.isAbsolute(configFolder) ? configFolder : path.join(os.homedir(), '.config'), 'Webstudio');
    }
  }
}

/** Where a downloaded version is prepared: beside the app folder, since a folder can only be renamed within one disk. */
export function updateFolderOf(appFolder: string): string {
  return `${appFolder}.update`;
}

export function previousFolderOf(appFolder: string): string {
  return `${appFolder}.previous`;
}

/** The name a downloaded version gets inside the update folder once it is complete and checked. */
export const READY_FOLDER = 'ready';

/** Where the launcher writes the number of a version that was put in place and did not start (launcher/applyUpdate.mts). */
export function rejectedFileOf(appFolder: string): string {
  return `${appFolder}.rejected`;
}

/** The version that did not start, which is not downloaded again. */
export function rejectedVersion(appFolder: string): string | undefined {
  try {
    return fs.readFileSync(rejectedFileOf(appFolder), 'utf8').trim();
  } catch {
    return undefined;
  }
}
