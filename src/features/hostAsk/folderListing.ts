// One folder's listing as the folder browser holds it: the entries that have arrived, how many there are in all, and
// where the next page starts. A folder has as many entries as it has; pages are asked for as the list is scrolled to
// them, one after another, because each page's cursor is the last one's end.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { FolderEntry, FolderFailure } from '../../../shared/ipc/hostAsks';
import { listFolder } from './hostAskBridge';

export interface FolderScope {
  readonly folder: string;
  readonly show: 'folders' | 'everything';
  readonly hidden: 'left-out' | 'included';
}

export type FolderListing =
  /** Nothing of this folder has arrived; `previous` stays on screen so the list does not blink between two folders. */
  | { readonly kind: 'opening' }
  | {
      readonly kind: 'open';
      readonly folder: string;
      readonly parent: string | undefined;
      readonly entries: readonly FolderEntry[];
      readonly entryCount: number;
      readonly cursor: string | undefined;
    }
  | { readonly kind: 'failed'; readonly folder: string; readonly reason: FolderFailure };

export interface FolderView {
  readonly listing: FolderListing;
  /** Makes sure the entries up to `index` arrive. */
  readonly reach: (index: number) => void;
  readonly refresh: () => void;
}

export function useFolderListing(scope: FolderScope | undefined, onError: (error: unknown) => void): FolderView {
  const [listing, setListing] = useState<FolderListing>({ kind: 'opening' });
  const [round, setRound] = useState(0);
  // What the pages are for: a page that arrives after the person went elsewhere is dropped.
  const current = useRef(0);
  const wanted = useRef(0);
  const loading = useRef(false);
  const latest = useRef(listing);
  latest.current = listing;
  const report = useRef(onError);
  report.current = onError;
  const { folder, show, hidden } = scope ?? {};

  useEffect(() => {
    current.current += 1;
    const visit = current.current;
    wanted.current = 0;
    loading.current = false;
    if (folder === undefined || show === undefined || hidden === undefined) {
      return;
    }
    listFolder({ folder, show, hidden }).then(
      (page) => {
        if (visit !== current.current) {
          return;
        }
        setListing(page.ok ? openedWith(page.value) : { kind: 'failed', folder, reason: page.reason });
      },
      (error: unknown) => {
        if (visit === current.current) {
          report.current(error);
        }
      },
    );
  }, [folder, show, hidden, round]);

  const reach = useCallback(
    (index: number): void => {
      wanted.current = Math.max(wanted.current, index);
      if (loading.current || show === undefined || hidden === undefined) {
        return;
      }
      const visit = current.current;
      const step = async (): Promise<void> => {
        // Ends: each page moves the cursor on, and the last has none.
        for (let shown = latest.current; shown.kind === 'open' && shown.cursor !== undefined && shown.entries.length <= wanted.current;) {
          const page = await listFolder({ folder: shown.folder, show, hidden, cursor: shown.cursor });
          if (visit !== current.current) {
            return;
          }
          // The folder went away, or its order was lost with a restarted server: what has arrived stays, and no more is asked.
          const next: FolderListing = page.ok
            ? { ...shown, entries: [...shown.entries, ...page.value.entries], entryCount: page.value.entryCount, cursor: page.value.cursor }
            : { ...shown, entryCount: shown.entries.length, cursor: undefined };
          latest.current = next;
          setListing(next);
          shown = next;
        }
      };
      loading.current = true;
      step()
        .catch((error: unknown) => report.current(error))
        .finally(() => {
          if (visit === current.current) {
            loading.current = false;
          }
        });
    },
    [show, hidden],
  );
  const refresh = useCallback(() => setRound((count) => count + 1), []);
  return { listing, reach, refresh };
}

function openedWith(page: {
  readonly folder: string;
  readonly parent?: string;
  readonly entries: readonly FolderEntry[];
  readonly entryCount: number;
  readonly cursor?: string;
}): FolderListing {
  return { kind: 'open', folder: page.folder, parent: page.parent, entries: page.entries, entryCount: page.entryCount, cursor: page.cursor };
}

/** The folders above `folder` and itself, from the top down, for the row of folders to step back through. */
export function pathSteps(folder: string): readonly { readonly name: string; readonly path: string }[] {
  const windows = /^[A-Za-z]:/.test(folder) || folder.startsWith('\\\\');
  const separator = windows ? '\\' : '/';
  const top = windows ? (/^(?:[A-Za-z]:\\?|\\\\[^\\]+\\[^\\]+\\?)/.exec(folder)?.[0] ?? folder) : '/';
  const steps = [{ name: top.replace(/(.)\\$/, '$1'), path: top }];
  let path = top;
  for (const name of folder
    .slice(top.length)
    .split(separator)
    .filter((part) => part !== '')) {
    path = path.endsWith(separator) ? `${path}${name}` : `${path}${separator}${name}`;
    steps.push({ name, path });
  }
  return steps;
}

/** Whether a file may be chosen under the asked kinds of file: any of the extensions, in any case, or no kinds at all. */
export function fileMatches(name: string, filters: readonly { readonly extensions: readonly string[] }[]): boolean {
  const extensions = filters.flatMap((filter) => filter.extensions);
  const lower = name.toLowerCase();
  return extensions.length === 0 || extensions.some((extension) => extension === '*' || lower.endsWith(`.${extension.toLowerCase()}`));
}
