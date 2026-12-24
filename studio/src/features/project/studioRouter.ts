// The editor's place lives in the router: one `/studio` route whose search parameters are
// an EditorLocation (editorLocation.ts). Reading is synchronous off the router's history,
// so two writes in one gesture compose, as two state updates would.
import { useMemo, useSyncExternalStore } from 'react';
import { createBrowserHistory, createMemoryHistory, createRootRoute, createRoute, createRouter, useRouter, type RouterHistory } from '@tanstack/react-router';
import { parseEditorLocation, parseSearchString, searchOf, stringifySearch, validateEditorSearch, type EditorLocation, HOME_FILE } from './editorLocation';
import type { PageAddressHost } from './pageAddress';

const PATH = '/studio';

/**
 * The tab's history at `/studio`. A host that keeps the address itself (the demo, which
 * stands at the site's own addresses: pageAddress.ts) owns the URL, so the router keeps
 * its place in memory there, starting on the page the host names.
 */
export function studioHistory(host: PageAddressHost | undefined, pathname: string): RouterHistory {
  if (host === undefined) {
    return pathname === PATH || pathname === `${PATH}/` ? createBrowserHistory() : createMemoryHistory({ initialEntries: [PATH] });
  }
  const file = host.initialFile() ?? HOME_FILE;
  const entry = host.initialRoute();
  const search = searchOf({ open: { kind: 'page', file }, ...(entry === undefined ? {} : { entry }) });
  return createMemoryHistory({ initialEntries: [PATH + stringifySearch(search)] });
}

export function createStudioRouter(history: RouterHistory, component: () => React.ReactNode) {
  const root = createRootRoute();
  const studio = createRoute({ getParentRoute: () => root, path: PATH, validateSearch: validateEditorSearch, component });
  return createRouter({
    routeTree: root.addChildren([studio]),
    history,
    parseSearch: parseSearchString,
    stringifySearch,
    // The server answers `/studio` and `/studio/` alike; neither is rewritten to the other.
    trailingSlash: 'preserve',
    // StudioBoundary (main.tsx) is the editor's error screen; the router must not catch first.
    disableGlobalCatchBoundary: true,
  });
}

export type HistoryWrite = 'push' | 'replace';

/** The part of the router the editor's place needs. */
export interface LocationRouter {
  readonly history: RouterHistory;
  readonly navigate: (options: { to: typeof PATH; search: () => ReturnType<typeof searchOf>; replace: boolean; resetScroll: boolean }) => Promise<void>;
}

export interface LocationStore {
  readonly read: () => EditorLocation;
  /** `push` for going somewhere (a page, a panel), `replace` for what changes often. */
  readonly write: (change: (current: EditorLocation) => EditorLocation, history: HistoryWrite) => void;
  readonly subscribe: (listener: () => void) => () => void;
  /** How many times Back or Forward moved the place, counted before any listener hears of it. */
  readonly traversals: () => number;
  /** Calls `listener` when Back or Forward moved the place. */
  readonly onTraversal: (listener: () => void) => () => void;
}

export function locationStore(router: LocationRouter): LocationStore {
  let search: string | undefined;
  let location: EditorLocation | undefined;
  // One object per URL, so that React sees a change only when the URL changed.
  const read = (): EditorLocation => {
    const current = router.history.location.search;
    if (location === undefined || current !== search) {
      search = current;
      location = parseEditorLocation(parseSearchString(current));
    }
    return location;
  };
  let traversals = 0;
  const onTraversal = (listener: () => void) =>
    router.history.subscribe(({ action }) => {
      if (action.type !== 'PUSH' && action.type !== 'REPLACE') {
        listener();
      }
    });
  // Subscribed first and for the router's life, so a render that sees a new place sees its count.
  onTraversal(() => {
    traversals++;
  });
  return {
    read,
    traversals: () => traversals,
    onTraversal,
    write: (change, history) => {
      const current = read();
      const next = searchOf(change(current));
      if (stringifySearch(next) !== stringifySearch(searchOf(current))) {
        void router.navigate({ to: PATH, search: () => next, replace: history === 'replace', resetScroll: false });
      }
    },
    subscribe: (listener) => router.history.subscribe(listener),
  };
}

export interface StudioLocation extends Omit<LocationStore, 'traversals'> {
  readonly location: EditorLocation;
  /** How many times Back or Forward moved the place: what restores state React holds elsewhere. */
  readonly traversals: number;
}

/** The place the router is at, kept current. */
export function useStudioLocation(): StudioLocation {
  const router = useRouter();
  const store = useMemo(() => locationStore(router), [router]);
  const location = useSyncExternalStore(store.subscribe, store.read);
  const traversals = useSyncExternalStore(store.subscribe, store.traversals);
  return useMemo(() => ({ ...store, location, traversals }), [store, location, traversals]);
}
