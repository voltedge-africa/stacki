// Where the files a page sends are kept while the server runs: a dropped picture on its way into the project, a file
// whose path the terminal was given. A folder of its own on the disk that holds the app's cache, never the system's
// temporary folder, which on many Linux systems is memory and far smaller than a video.
//
// The server removes it as it stops. One that was killed leaves its folder behind; the folder carries the process's
// number, and the next server started removes it.
import fs from 'node:fs';
import path from 'node:path';
import { appFolders } from './hostPaths';

const PREFIX = 'run-';

/** Makes this run's folder, under the person's cache or, for a server with a data folder of its own, under that. */
export function makeUploadsFolder(userData: string | undefined): string {
  const parent = path.join(userData ?? appFolders().cache, 'uploads');
  // Readable by the person alone: what they dropped is theirs.
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  for (const name of fs.readdirSync(parent)) {
    const owner = name.startsWith(PREFIX) ? Number.parseInt(name.slice(PREFIX.length), 10) : Number.NaN;
    if (Number.isSafeInteger(owner) && !processExists(owner)) {
      fs.rmSync(path.join(parent, name), { recursive: true, force: true });
    }
  }
  return fs.mkdtempSync(path.join(parent, `${PREFIX}${String(process.pid)}-`));
}

function processExists(processId: number): boolean {
  try {
    process.kill(processId, 0);
    return true;
  } catch (error: unknown) {
    return error instanceof Error && 'code' in error && error.code === 'EPERM';
  }
}
