// What a panel keeps across the editor's rest (src/app/state/appRest.ts): a value under a name, read when the page is
// about to be let go and handed back to whoever asks for that name in the page that replaces it. A value not asked for
// yet (its panel was never opened after the return) is carried on to the next rest.
import { useEffect, useRef, useState } from 'react';

const returned = new Map<string, unknown>();
const readers = new Map<string, () => unknown>();

/** Set once, before the first render, by a page that came back from rest. */
export function setKeptReturn(kept: readonly { readonly name: string; readonly value: unknown }[]): void {
  returned.clear();
  for (const { name, value } of kept) {
    returned.set(name, value);
  }
}

/** The value kept under `name`, once: undefined on an ordinary start, and after it has been taken. */
export function takeKept(name: string): unknown {
  const value = returned.get(name);
  returned.delete(name);
  return value;
}

/** Offers `name`'s value for the next rest until the returned function is called. */
export function offerKept(name: string, read: () => unknown): () => void {
  readers.set(name, read);
  return () => {
    if (readers.get(name) === read) {
      readers.delete(name);
    }
  };
}

export function readKept(): { readonly name: string; readonly value: unknown }[] {
  const values = new Map(returned);
  for (const [name, read] of readers) {
    values.set(name, read());
  }
  return [...values].flatMap(([name, value]) => (value === undefined ? [] : [{ name, value }]));
}

/**
 * `useState` whose value comes back after a rest. `parse` reads what was kept (undefined when it is not one), and the
 * value must be JSON. Give each place that uses one its own `name`.
 */
export function useKeptState<T>(name: string, initial: T | (() => T), parse: (kept: unknown) => T | undefined) {
  const [value, setValue] = useState<T>(() => {
    const kept = takeKept(name);
    const read = kept === undefined ? undefined : parse(kept);
    return read ?? (initial instanceof Function ? initial() : initial);
  });
  const latest = useRef(value);
  latest.current = value;
  useEffect(() => offerKept(name, () => latest.current), [name]);
  return [value, setValue] as const;
}

export const keptText = (kept: unknown): string | undefined => (typeof kept === 'string' ? kept : undefined);
export const keptFlag = (kept: unknown): boolean | undefined => (typeof kept === 'boolean' ? kept : undefined);
export const keptTexts = (kept: unknown): readonly string[] | undefined =>
  Array.isArray(kept) && kept.every((item): item is string => typeof item === 'string') ? kept : undefined;
