// A value that changes often and is read in few places. State at the App root
// re-renders the whole app on every change — every panel, the navigator, the
// style panel — so a value that changes per chunk of dev-server output, or per
// row the pointer crosses, cost a full render each time for the one small
// component that shows it. A live value is held outside React: setting it
// notifies only the components that read it with useLiveValue.

import { createStore, useStoreValue, type ReadonlyStore, type Store } from './createStore';

/** A store of one value: `set` a value equal (Object.is) to the current one notifies no one. */
export type LiveValue<T> = Store<T>;

export function createLiveValue<T>(initial: T): LiveValue<T> {
  return createStore(initial);
}

/** No text, ever: what a component reads when it was given no live text, so it
 * can call useLiveValue unconditionally. */
export const NO_LIVE_TEXT: LiveValue<string> = createLiveValue('');

/** The value now, re-rendering this component — and only it — when it changes. */
export function useLiveValue<T>(source: ReadonlyStore<T>): T {
  return useStoreValue(source);
}
