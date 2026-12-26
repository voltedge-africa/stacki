// The preferences a person had in the Electron app (1.4.x), for the first start of the server: the packaged app loaded
// its page from a file, so they are the `file://` entries of Chromium's `localStorage`, in the same data folder the
// server uses (host/node/hostPaths.ts). They are read where they lie and left there, so the older app still has them.
import path from 'node:path';
import { isKeptPreference } from '../../shared/ipc/keptPreferences';
import { readLevelDb } from './levelDb';

/** A `localStorage` entry's name in the database: an underscore, the page's origin, a zero byte, the entry's key. */
const PAGE_PREFIX = '_file://\0';
/**
 * The Electron app was called Stacki, and wrote its entries under that name. They are read under the name the app has
 * now, so a preference set then is the same preference today.
 */
const EARLIER_NAME = /^stacki(?=[.-])/;
const NAME = 'webstudio';

export function readElectronPreferences(userData: string): Map<string, string> {
  const { values, problems } = readLevelDb(path.join(userData, 'Local Storage', 'leveldb'));
  for (const problem of problems) {
    console.warn('[preferences] part of the earlier app’s settings could not be read:', problem);
  }
  const preferences = new Map<string, string>();
  for (const [name, stored] of values) {
    if (!name.startsWith(PAGE_PREFIX)) {
      continue;
    }
    const key = decode(Buffer.from(name.slice(PAGE_PREFIX.length), 'latin1'))?.replace(EARLIER_NAME, NAME);
    const value = decode(stored);
    if (key !== undefined && value !== undefined && isKeptPreference(key)) {
      preferences.set(key, value);
    }
  }
  return preferences;
}

/** Chromium writes a string as one byte naming its encoding, then the bytes. */
function decode(stored: Buffer): string | undefined {
  const encoding = stored[0];
  if (encoding === 0) {
    return stored.subarray(1).toString('utf16le');
  }
  return encoding === 1 ? stored.subarray(1).toString('latin1') : undefined;
}
