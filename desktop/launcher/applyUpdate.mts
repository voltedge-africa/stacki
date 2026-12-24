// Putting a downloaded version in place: the whole app folder at once, the shell and the server together, so the two can
// never be of different versions. `desktop/update/updates.ts` downloads and checks it; this runs at the next launch,
// with the lock held and nothing of Stacki running.
//
// Folders are renamed and never copied, so the app folder is always one whole version. All of them are siblings:
//
//   <app>            the version that runs
//   <app>.update/    `ready/` is the next one; it has that name only once it is complete and checked
//   <app>.previous   the last one, kept until the new one has started.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { previousFolderOf, READY_FOLDER, readAppFolder, updateFolderOf } from '../bridge/appFolder.ts';

/** `applied`: `appFolder` now holds the new version, and this process still runs the old one's code. */
export function applyStagedUpdate(appFolder: string): 'none' | 'applied' {
  const ready = path.join(updateFolderOf(appFolder), READY_FOLDER);
  if (!fs.existsSync(ready)) {
    return 'none';
  }
  const previous = previousFolderOf(appFolder);
  try {
    const next = readAppFolder(ready);
    if (!next.ok) {
      throw new Error(next.error);
    }
    fs.rmSync(previous, { recursive: true, force: true });
    fs.renameSync(appFolder, previous);
    fs.renameSync(ready, appFolder);
  } catch (error: unknown) {
    // The version that is here goes on. The download is dropped, or every launch from now on would fail on it again.
    console.error('The update could not be put in place:', error);
    if (!fs.existsSync(appFolder)) {
      fs.renameSync(previous, appFolder);
    }
    fs.rmSync(updateFolderOf(appFolder), { recursive: true, force: true });
    return 'none';
  }
  fs.rmSync(updateFolderOf(appFolder), { recursive: true, force: true });
  return 'applied';
}

/** Removes the version before this one, now that this one has started. */
export function discardPreviousVersion(appFolder: string): void {
  fs.rmSync(previousFolderOf(appFolder), { recursive: true, force: true });
}
