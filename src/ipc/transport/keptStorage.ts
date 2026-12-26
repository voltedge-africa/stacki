// The page's `localStorage` as the server's copy of the person's preferences (shared/ipc/keptPreferences.ts).
//
// Some 120 places of the interface read and write `localStorage`, as they load and as they are used, all of them at
// once and none of them able to wait. A browser keeps it per address, port included, so a server on another port would
// find it empty. So the page works with its own copy, and this keeps that copy and the server's the same:
//
//   - before any module of the page reads it, what the server keeps is written into it;
//   - `window.localStorage` is replaced by one that also notes each change to a preference, and the changes go to the
//     server together a moment later;
//   - a change another page made is written here and announced as the browser announces a change made in another tab,
//     by a `storage` event, which is what the stores of the interface already listen for.
//
// The first time a browser meets a server that keeps preferences, what the browser has and the server has not is the
// person's own from before, and goes up. After that a preference missing on the server was removed there, and goes
// from here too; a mark in the storage itself says which of the two it is.
import type { PreferenceChange } from '../../../shared/ipc/keptPreferences';
import { isKeptPreference } from '../../../shared/ipc/keptPreferences';

const MET_KEY = 'webstudio-server-storage';
/** A panel being dragged writes its width many times a second. */
const SEND_DELAY_MS = 200;

type PageStorage = Pick<Storage, 'length' | 'key' | 'getItem' | 'setItem' | 'removeItem' | 'clear'>;

export interface KeptStorageOptions {
  /** The browser's own storage. */
  readonly real: PageStorage;
  readonly kept: Readonly<Record<string, string>>;
  /** Hands changes to the server; rejects when it did not take them. */
  readonly send: (changes: readonly PreferenceChange[]) => Promise<unknown>;
  readonly schedule: (task: () => void, delayMs: number) => void;
}

/** One entry of the storage that changed; an absent value is an entry that was not there, or is gone. */
export interface StorageChange {
  readonly key: string;
  readonly oldValue: string | undefined;
  readonly newValue: string | undefined;
}

export interface KeptStorage {
  /** What stands in for `window.localStorage`. */
  readonly storage: PageStorage;
  /** Changes another page of this server made; answers those that changed something here. */
  readonly receive: (changes: readonly PreferenceChange[]) => readonly StorageChange[];
  /** Sends what has not been sent: the page is going, or the server is back. */
  readonly flush: () => void;
}

export function createKeptStorage(options: KeptStorageOptions): KeptStorage {
  const { real } = options;
  // What the server does not have yet, by key. Ends: a key leaves when the server took it.
  const unsent = new Map<string, string | undefined>();
  let scheduled = false;

  const flush = (): void => {
    if (unsent.size === 0) {
      return;
    }
    const changes = [...unsent].map(([key, value]): PreferenceChange => (value === undefined ? { key } : { key, value }));
    unsent.clear();
    options.send(changes).catch(() => {
      // The server is away. Kept for the next flush, unless something newer was written meanwhile.
      for (const { key, value } of changes) {
        if (!unsent.has(key)) {
          unsent.set(key, value);
        }
      }
    });
  };
  const note = (key: string, value: string | undefined): void => {
    if (!isKeptPreference(key)) {
      return;
    }
    unsent.set(key, value);
    if (!scheduled) {
      scheduled = true;
      options.schedule(() => {
        scheduled = false;
        flush();
      }, SEND_DELAY_MS);
    }
  };

  fill(real, options.kept, note);
  return {
    storage: {
      get length() {
        return real.length;
      },
      key: (index) => real.key(index),
      getItem: (key) => real.getItem(key),
      setItem: (key, value) => {
        const text = String(value);
        const before = real.getItem(key);
        // First, so a full storage throws to the caller as it always did and nothing is noted.
        real.setItem(key, text);
        if (before !== text) {
          note(key, text);
        }
      },
      removeItem: (key) => {
        if (real.getItem(key) !== null) {
          real.removeItem(key);
          note(key, undefined);
        }
      },
      clear: () => {
        const keys = keysOf(real);
        real.clear();
        keys.forEach((key) => note(key, undefined));
      },
    },
    receive: (changes) =>
      changes.flatMap(({ key, value }) => {
        const oldValue = real.getItem(key) ?? undefined;
        // Another tab of this browser shares the storage and has it already. What this page changed since is newer.
        if (oldValue === value || unsent.has(key)) {
          return [];
        }
        put(real, key, value);
        return [{ key, oldValue, newValue: value }];
      }),
    flush,
  };
}

/** Makes the page's copy the server's, before anything reads it. */
function fill(real: PageStorage, kept: Readonly<Record<string, string>>, note: (key: string, value: string) => void): void {
  const metBefore = attempt(() => real.getItem(MET_KEY)) === 'yes';
  for (const [key, value] of Object.entries(kept)) {
    put(real, key, value);
  }
  for (const key of keysOf(real)) {
    if (!isKeptPreference(key) || key === MET_KEY || Object.hasOwn(kept, key)) {
      continue;
    }
    const own = real.getItem(key);
    if (metBefore || own === null) {
      put(real, key, undefined);
    } else {
      note(key, own);
    }
  }
  attempt(() => real.setItem(MET_KEY, 'yes'));
}

function keysOf(storage: PageStorage): readonly string[] {
  return Array.from({ length: storage.length }, (_none, index) => storage.key(index)).filter((key) => key !== null);
}

/** Writes or removes one entry. A full or blocked storage loses a preference for this page alone; the server has it. */
function put(storage: PageStorage, key: string, value: string | undefined): void {
  attempt(() => (value === undefined ? storage.removeItem(key) : storage.setItem(key, value)));
}

function attempt<Value>(run: () => Value): Value | undefined {
  try {
    return run();
  } catch {
    return undefined;
  }
}
