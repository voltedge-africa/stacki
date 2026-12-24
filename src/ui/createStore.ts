// The one store helper: state held outside React, read by components through selectors.
// TanStack Store holds the value and `useStoreSelector` reads it, so a component re-renders only
// when the slice it selects changes. Listeners are kept here rather than on TanStack's atom: an
// atom subscriber that changes the value from inside its own callback is not told of that change,
// and stores that follow other stores (comment pins follow chats) must be told of every one.
import { Store as TanStackStore, useSelector } from '@tanstack/react-store';

export { shallow } from '@tanstack/react-store';

/** What TanStack's `useSelector` reads. */
export interface StoreSource<T> {
  readonly get: () => T;
  readonly subscribe: (listener: (value: T) => void) => { readonly unsubscribe: () => void };
}

/** A store as readers see it. */
export interface ReadonlyStore<T> {
  readonly get: () => T;
  /** The store as `useSelector` reads it; one object, so a component subscribes once. */
  readonly source: StoreSource<T>;
  /** Tells `listener` after every change; returns the unsubscribe. */
  readonly subscribe: (listener: () => void) => () => void;
}

export interface Store<T> extends ReadonlyStore<T> {
  /** A value equal (Object.is) to the current one notifies no one. */
  readonly set: (next: T) => void;
  /** `change` returns a new value, or the current one to change nothing; it never mutates. */
  readonly update: (change: (current: T) => T) => void;
}

export function createStore<T>(initial: T): Store<T> {
  const holder = new TanStackStore<{ readonly value: T }>({ value: initial });
  const listeners = createListeners();
  const get = (): T => holder.get().value;
  const set = (next: T): void => {
    if (Object.is(next, get())) {
      return;
    }
    holder.setState(() => ({ value: next }));
    listeners.notify();
  };
  return { get, set, update: (change) => set(change(get())), subscribe: listeners.subscribe, source: sourceOf({ get, subscribe: listeners.subscribe }) };
}

/**
 * The slice `selector` reads from the store; the component re-renders only when it changes by
 * `equal` (Object.is). A selector that builds a new object or array each time needs `equal`
 * (`shallow` for one level), else every change of the store looks like a change of the slice.
 * The selector may close over props: it is run again when the component renders.
 */
export function useStoreSelector<T, S>(store: ReadonlyStore<T>, selector: (state: T) => S, equal: (left: S, right: S) => boolean = Object.is): S {
  return useSelector(store.source, selector, { compare: equal });
}

/** The whole value: for a store of one value. A store of several fields is read with `useStoreSelector`. */
export function useStoreValue<T>(store: ReadonlyStore<T>): T {
  return useStoreSelector(store, (value) => value);
}

export interface PersistedStoreOptions<T> {
  readonly key: string;
  /** Reads the stored text (undefined: nothing stored). Text it cannot use gives the default; a throw is read as nothing stored. */
  readonly parse: (text: string | undefined) => T;
  /** The text to store; undefined removes the entry. */
  readonly serialize: (value: T) => string | undefined;
}

export interface PersistedStore<T> extends ReadonlyStore<T> {
  readonly set: (next: T) => void;
}

/**
 * A value kept in localStorage and parsed on read. A value set here stays the value even when
 * storage refuses it (full or blocked), until another window writes the entry. Storage is read
 * again on each `get`, so a change that was stored by anyone is seen.
 */
export function createPersistedStore<T>(options: PersistedStoreOptions<T>): PersistedStore<T> {
  const { key, parse, serialize } = options;
  const listeners = createListeners();
  let cached: { readonly text: string | undefined; readonly value: T } | undefined;
  // Set while storage does not hold the value set here: it answers reads in storage's place.
  let unsaved: { readonly value: T } | undefined;
  let watching = false;
  const parsed = (text: string | undefined): T => {
    try {
      return parse(text);
    } catch {
      return parse(undefined);
    }
  };
  const get = (): T => {
    if (unsaved !== undefined) {
      return unsaved.value;
    }
    let text: string | undefined;
    try {
      text = localStorage.getItem(key) ?? undefined;
    } catch {
      // Unreadable storage: the value last known stands.
      text = cached?.text;
    }
    if (cached === undefined || cached.text !== text) {
      cached = { text, value: parsed(text) };
    }
    return cached.value;
  };
  const set = (next: T): void => {
    const text = serialize(next);
    try {
      if (text === undefined) {
        localStorage.removeItem(key);
      } else {
        localStorage.setItem(key, text);
      }
      unsaved = undefined;
      cached = { text, value: next };
    } catch {
      unsaved = { value: next };
    }
    listeners.notify();
  };
  const subscribe = (listener: () => void): (() => void) => {
    if (!watching) {
      watching = true;
      window.addEventListener('storage', (event: StorageEvent) => {
        // A null key is `localStorage.clear()`; either way what is stored now is newer than what was set here.
        if (event.key === key || event.key === null) {
          unsaved = undefined;
          listeners.notify();
        }
      });
    }
    return listeners.subscribe(listener);
  };
  return { get, set, subscribe, source: sourceOf({ get, subscribe }) };
}

/** For a store that does something on its first subscription: the `source` of a wrapper around another store. */
export function sourceOf<T>({ get, subscribe }: Pick<ReadonlyStore<T>, 'get' | 'subscribe'>): StoreSource<T> {
  return { get, subscribe: (listener) => ({ unsubscribe: subscribe(() => listener(get())) }) };
}

function createListeners(): { readonly subscribe: (listener: () => void) => () => void; readonly notify: () => void } {
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    notify: () => {
      // A copy: a listener may subscribe or unsubscribe while it is told.
      for (const listener of [...listeners]) {
        listener();
      }
    },
  };
}
