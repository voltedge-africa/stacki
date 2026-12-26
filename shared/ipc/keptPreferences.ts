// The preferences the server keeps for a person, so they are the same after a relaunch and in every client.
//
// The interface writes its preferences (panel widths, the last tab, view choices, the language, unsent drafts) to
// `localStorage`. A browser keeps that per address, port included, and per browser: a server on another port, or a
// second browser, would start from nothing. So a page the server serves keeps `localStorage` as its working copy and
// the server holds the real one: it is written into the page before the page's first module runs, each change goes
// back (`preferences:keep`), and every other page hears it (`preferences:changed`), as two tabs of one address do.
//
// What is kept is everything the app writes, by its two prefixes, less what only a developer switches on for one page.
// Window places are kept too: each is fitted to the screen it is read on (src/ui/windowGeometry.ts).
import { object, optional, text, type Parsed } from '../core/boundary';

const KEPT_PREFIXES = ['webstudio.', 'webstudio-'] as const;
/** Switches a developer sets by hand in one page's console, and the page's own note of having met this server. */
const LOCAL_PREFIXES = ['webstudio.trace', 'webstudio.debug.', 'webstudio-server-'] as const;

/** Whether the entry `key` of a page's `localStorage` is a preference the server keeps. */
export function isKeptPreference(key: string): boolean {
  return KEPT_PREFIXES.some((prefix) => key.startsWith(prefix)) && !LOCAL_PREFIXES.some((prefix) => key.startsWith(prefix));
}

const change = object({ key: text, value: optional(text) });

/** One preference's new value; an absent value means it was removed. */
export type PreferenceChange = Parsed<typeof change>;

export function parsePreferenceChange(input: unknown): PreferenceChange {
  const parsed = change(input);
  if (!isKeptPreference(parsed.key)) {
    throw new Error('Expected a preference the app keeps');
  }
  return parsed;
}
