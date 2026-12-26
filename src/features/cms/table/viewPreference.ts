// Whether a collection shows as its list beside one item's fields, or as a
// table of every item. The choice is the viewer's own, kept in this browser
// (Desktop's window, or the device Studio runs on), so a client on a phone
// and a designer at a desk each keep theirs; it is not a project setting and
// has no Settings entry. Every view open at once follows one choice.
import { assert } from '../../../../shared/core/assert';
import { createStore, useStoreSelector } from '../../../ui/createStore';

export type CmsItemsView = 'list' | 'table';

const STORAGE_KEY = 'webstudio:cms-items-view';
// Undefined until first asked: storage is read once.
const chosen = createStore<CmsItemsView | undefined>(undefined);

export function readItemsView(stored: unknown): CmsItemsView {
  return stored === 'table' ? 'table' : 'list';
}

function snapshot(): CmsItemsView {
  return chosen.get() ?? readItemsView(storedText());
}

function storedText(): string | undefined {
  try {
    return localStorage.getItem(STORAGE_KEY) ?? undefined;
  } catch {
    // Blocked storage (a private window): the list, until the person chooses.
    return undefined;
  }
}

export function setItemsView(view: CmsItemsView): void {
  try {
    localStorage.setItem(STORAGE_KEY, view);
  } catch {
    // Blocked storage: the choice lasts while the window is open.
  }
  chosen.set(view);
  assert(snapshot() === view, 'setItemsView: the choice is current at once');
}

export function useItemsView(): CmsItemsView {
  return useStoreSelector(chosen, (view) => view ?? readItemsView(storedText()));
}
