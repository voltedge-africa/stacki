// The person's preferences, kept by the server (shared/ipc/keptPreferences.ts): `preferences.json` in the app's data
// folder, beside `settings.json`. A page writes each change here and starts from what is here, so a relaunch on
// another port and a second browser find the same.
//
// The whole file is read once, on first use, and held; a change is written a moment later, so a panel being dragged
// wider is one write and not sixty. A damaged file is set aside, never overwritten: what a person arranged may still
// be read out of it by hand. On the first run, before there is a file, what the Electron app kept is copied into one
// (app/electronPreferences.ts); once the file is there it alone is the truth.
import fs from 'node:fs';
import path from 'node:path';
import { dictionary, record, text } from '../../shared/core/boundary';
import { createCoalescedSaver, type SaveClock } from '../../shared/core/debouncedSaver';
import { isKeptPreference, type PreferenceChange } from '../../shared/ipc/keptPreferences';
import { readElectronPreferences } from './electronPreferences';

const PREFERENCES_FILE = 'preferences.json';
const FORMAT = 1;
const SAVE_TIMING = { delayMs: 300, waitMsMax: 3_000 } as const;

export interface PreferenceStore {
  /** Every preference kept, by its key. */
  readonly all: () => ReadonlyMap<string, string>;
  readonly keep: (changes: readonly PreferenceChange[]) => void;
  /** Writes what is not written yet: the program is ending. */
  readonly flush: () => void;
}

export function createPreferenceStore<Timer>(clock: SaveClock<Timer>, userData: () => string): PreferenceStore {
  let kept: Map<string, string> | undefined;
  const file = (): string => path.join(userData(), PREFERENCES_FILE);
  const all = (): Map<string, string> => {
    kept ??= read(file()) ?? copyElectronPreferences(userData(), file());
    return kept;
  };
  const saver = createCoalescedSaver(clock, SAVE_TIMING, () => write(file(), all()));
  return {
    all,
    keep: (changes) => {
      for (const { key, value } of changes) {
        if (value === undefined) {
          all().delete(key);
        } else {
          all().set(key, value);
        }
      }
      if (changes.length > 0) {
        saver.schedule();
      }
    },
    flush: () => saver.flush(),
  };
}

/** The first run: what was kept before is written at once, so it is copied once and a later change is never undone. */
function copyElectronPreferences(userData: string, file: string): Map<string, string> {
  const copied = readElectronPreferences(userData);
  if (copied.size > 0) {
    write(file, copied);
  }
  return copied;
}

/** What the file keeps; absent when there has never been one. */
function read(file: string): Map<string, string> | undefined {
  let source: string;
  try {
    source = fs.readFileSync(file, 'utf8');
  } catch {
    // Neither the file nor one set aside: the first run. A file that cannot be read gives the interface's own defaults.
    return fs.existsSync(file) || fs.existsSync(`${file}.damaged`) ? new Map() : undefined;
  }
  try {
    const parsed: unknown = JSON.parse(source);
    const values = dictionary(text)(record(parsed)['values']);
    return new Map(Object.entries(values).filter(([key]) => isKeptPreference(key)));
  } catch (error: unknown) {
    const aside = `${file}.damaged`;
    console.warn(`[preferences] ${file} could not be read and is kept as ${aside}:`, error instanceof Error ? error.message : String(error));
    try {
      fs.renameSync(file, aside);
    } catch {
      /* it stays where it is; the next save replaces it */
    }
    return new Map();
  }
}

function write(file: string, values: ReadonlyMap<string, string>): void {
  const temporary = `${file}.${String(process.pid)}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // Readable by the person alone: an unsent message to an agent is among them.
    fs.writeFileSync(temporary, JSON.stringify({ format: FORMAT, values: Object.fromEntries(values) }, undefined, 1), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(temporary, file);
  } catch (error: unknown) {
    fs.rmSync(temporary, { force: true });
    console.warn('[preferences] a change was not saved:', error instanceof Error ? error.message : String(error));
  }
}
