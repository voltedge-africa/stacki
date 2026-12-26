// The launcher's command line. The system puts a link or a folder on it (a clicked `webstudio://` link, a folder opened with
// Webstudio); the launcher's own flags all start with `--`. A person at a terminal may say a command first: `open`, which
// is also what no command means, `connect`, `settings` and `help`. A folder with a command's name is opened as `./open`.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LaunchRequest } from '../bridge/launchProtocol.ts';

export type LauncherTask =
  | { readonly kind: 'launch'; readonly request: LaunchRequest; readonly afterPid: number | undefined }
  /** Started by the guard once the server's process has ended (guard.mts). */
  | { readonly kind: 'afterServer' }
  /** `webstudio connect`: prints a sign-in link for one more browser (connect.mts). */
  | { readonly kind: 'connect' }
  | { readonly kind: 'help' }
  /** `webstudio settings`: makes the settings file when there is none, and says where it is and what is in use. */
  | { readonly kind: 'settings' }
  /** Registers, or takes away, the menu entry and the `webstudio://` scheme for this app folder. */
  | { readonly kind: 'integrate'; readonly change: 'add' | 'remove' };

export interface LauncherArguments {
  readonly task: LauncherTask;
  /** Another app folder or data folder than the usual one, for tests and for running two copies side by side. */
  readonly appFolder: string | undefined;
  readonly dataFolder: string | undefined;
}

export const AFTER_SERVER_FLAG = '--after-server';

export const USAGE = `Usage: webstudio [command]

  webstudio [folder|webstudio://link]        open Webstudio, with that project or link; a running Webstudio comes to the front
  webstudio open [folder|webstudio://link]   the same
  webstudio connect                       print a link that signs one more browser in to the running Webstudio
  webstudio settings                      say where the settings file is and what is in use (address, port, project, server)
  webstudio help                          this text

  --data-folder=<folder>               another settings folder than the usual one
`;

export function parseLauncherArguments(args: readonly string[], workingFolder: string): LauncherArguments {
  const appFolder = valueOf(args, '--app-folder');
  const dataFolder = valueOf(args, '--data-folder');
  return { task: taskOf(args, workingFolder), appFolder, dataFolder };
}

function taskOf(args: readonly string[], workingFolder: string): LauncherTask {
  if (args.includes(AFTER_SERVER_FLAG)) {
    return { kind: 'afterServer' };
  }
  // However many dashes: a person who asks for help is not started a window.
  if (args[0] === 'help' || args.some((entry) => /^-+(h|help)$/.test(entry))) {
    return { kind: 'help' };
  }
  if (args[0] === 'connect') {
    return { kind: 'connect' };
  }
  if (args[0] === 'settings') {
    return { kind: 'settings' };
  }
  if (args.includes('--integrate')) {
    return { kind: 'integrate', change: 'add' };
  }
  if (args.includes('--remove-integration')) {
    return { kind: 'integrate', change: 'remove' };
  }
  const afterPid = Number(valueOf(args, '--after'));
  return {
    kind: 'launch',
    request: requestOf(args[0] === 'open' ? args.slice(1) : args, workingFolder),
    afterPid: Number.isSafeInteger(afterPid) && afterPid > 1 ? afterPid : undefined,
  };
}

function valueOf(args: readonly string[], flag: string): string | undefined {
  const entry = args.find((candidate) => candidate.startsWith(`${flag}=`));
  return entry?.slice(flag.length + 1);
}

/** The first thing on the command line that can be opened. Whether a link is a good one is the server's to say. */
function requestOf(args: readonly string[], workingFolder: string): LaunchRequest {
  for (const entry of args) {
    // Compared without letter case, so that `WEBSTUDIO://…` reaches the server and is refused with a reason.
    if (/^webstudio:/i.test(entry)) {
      return { kind: 'link', link: entry };
    }
    // An empty argument would resolve to the working folder.
    const folder = entry === '' || entry.startsWith('-') ? undefined : folderAt(entry, workingFolder);
    if (folder !== undefined) {
      return { kind: 'folder', folder };
    }
  }
  return { kind: 'focus' };
}

function folderAt(entry: string, workingFolder: string): string | undefined {
  try {
    const folder = path.resolve(workingFolder, entry.startsWith('file:') ? fileURLToPath(entry) : entry);
    return fs.statSync(folder).isDirectory() ? folder : undefined;
  } catch {
    return undefined;
  }
}
