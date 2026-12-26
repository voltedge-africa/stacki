// The rail order a person arranged, kept for the app as a whole in localStorage beside the other per-person
// UI preferences (style/model/toolPreferences.ts, settings/settingsTab.ts). It is not the project's: it
// follows the person into every project, never goes in `.webstudio/` or any project directory, and a second
// project window picks a change up through the `storage` event.
//
// Best-effort: missing, full, blocked or corrupt storage gives the default order and never stops the rail
// from drawing. The read is synchronous and happens in the first render, so the rail's first frame is the
// person's order and never the default flashing into place.
import { useCallback, useMemo } from 'react';
import { assert } from '../../shared/core/assert';
import { createPersistedStore, useStoreValue } from '../ui/createStore';
import { isDefaultRailOrder, parseStoredRailOrder, railOrderIds, resolveRailOrder, stringifyRailOrder, type RailOrder } from './railOrder';
import { DEFAULT_RAIL_ORDER } from './railDefaults';

export const RAIL_ORDER_KEY = 'webstudio.rail.order';

// One store for the whole window: the rail, the Settings panel's root and Editor settings all read it, so a drag or a reset shows in both at once.
// Its value is the stored text (undefined for none). A write storage refuses is still the order in this window, and
// another window's write is seen through the `storage` event.
const orderText = createPersistedStore<string | undefined>({ key: RAIL_ORDER_KEY, parse: (text) => text, serialize: (text) => text });

/** The stored order laid over `defaults`; the default when nothing usable is stored. */
export function loadRailOrder(defaults: RailOrder): RailOrder {
  return resolveRailOrder(defaults, parseStoredRailOrder(orderText.get()));
}

/** Remembers `order` for this window and in storage; the default order is remembered by forgetting, so a later default change still reaches the person. */
export function writeRailOrder(defaults: RailOrder, order: RailOrder): void {
  orderText.set(isDefaultRailOrder(defaults, order) ? undefined : stringifyRailOrder(order));
}

/** Back to the default order; the same call serves the rail's menu and Settings. */
export function resetRailOrder(): void {
  writeRailOrder(DEFAULT_RAIL_ORDER, DEFAULT_RAIL_ORDER);
}

/** Whether the person's order is the default, live: Settings uses it to enable its reset button. */
export function useRailOrderIsDefault(): boolean {
  return isDefaultRailOrder(DEFAULT_RAIL_ORDER, useRailOrder(DEFAULT_RAIL_ORDER).order);
}

export interface RailOrderControl {
  readonly order: RailOrder;
  /** Replaces the order and remembers it. */
  readonly change: (next: RailOrder) => void;
  /** Back to the default order, and forgets the stored one. */
  readonly reset: () => void;
}

/** The rail's order, read before the first frame and kept in step with every reader and other windows. */
export function useRailOrder(defaults: RailOrder): RailOrderControl {
  const text = useStoreValue(orderText);
  const order = useMemo(() => resolveRailOrder(defaults, parseStoredRailOrder(text)), [defaults, text]);
  const change = useCallback(
    (next: RailOrder) => {
      assert(railOrderIds(next).length === railOrderIds(defaults).length, 'A change keeps every rail item');
      writeRailOrder(defaults, next);
    },
    [defaults],
  );
  const reset = useCallback(() => writeRailOrder(defaults, defaults), [defaults]);
  return { order, change, reset };
}
