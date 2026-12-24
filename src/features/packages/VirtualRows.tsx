// A long package list, drawn a window at a time (AGENTS.md rule 11: every package is listed, never "and N more"),
// by the app's one windowing hook (ui/useWindowedList.ts). Every item, a group heading or a package row, is one
// fixed-height line at its own offset in a spacer as tall as the whole list. The box scrolls inside itself with a
// stable gutter. The keyboard still walks the whole list: an arrow, Home or End moves to an item by its index,
// scrolls it into the box and focuses it once it is drawn, so a person can reach the last of 3,000 packages without
// the mouse.
import { useLayoutEffect, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { assert } from '../../../shared/core/assert';
import { rowIndexOf, useElement, useWindowedList } from '../../ui/useWindowedList';
import { stopIndex } from './packageSections';

export const VIRTUAL_LIMITS = {
  /** Lists with more items than this are drawn a window at a time; shorter ones are drawn whole. */
  fromItemsMin: 150,
  /** One item's height: a package row's, and a heading's in this mode. */
  itemPx: 30,
  /** Items drawn past each edge of the box, so a quick scroll never shows a gap. */
  overscanItems: 8,
  /** The box's height when it has none yet (before layout, or in a test page without one). */
  fallbackViewPx: 600,
  /** The box never grows past this: the rest of the panel stays in view. */
  boxPxMax: 640,
} as const satisfies Record<string, number>;

// An item's key is its place in the list: the same function for every render.
function itemKey(index: number): number {
  return index;
}

export function VirtualRows({ count, item }: { readonly count: number; readonly item: (index: number) => ReactNode }) {
  assert(count > 0, 'VirtualRows: only a list with items is drawn a window at a time');
  const [box, boxRef] = useElement<HTMLDivElement>();
  const [focused, setFocused] = useState<number | undefined>(undefined);
  const [pending, setPending] = useState<number | undefined>(undefined);
  const windowed = useWindowedList({
    count,
    rowSizePx: VIRTUAL_LIMITS.itemPx,
    rowKey: itemKey,
    scroller: box,
    list: undefined,
    overscan: VIRTUAL_LIMITS.overscanItems,
    wholeUpTo: 0,
    fallbackViewPx: VIRTUAL_LIMITS.fallbackViewPx,
    pinned: [focused, pending],
  });

  // Focuses the item a key moved to, once it is drawn.
  useLayoutEffect(() => {
    if (pending === undefined) {
      return;
    }
    const target = box?.querySelector<HTMLElement>(`[data-index="${pending}"] [data-nav]`);
    if (target !== null && target !== undefined) {
      target.focus();
      setPending(undefined);
    }
  }, [pending, box, windowed.rows]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const target = event.target;
    if (!(target instanceof HTMLElement) || !target.hasAttribute('data-nav')) {
      return;
    }
    const index = rowIndexOf(target);
    if (index === undefined || index < 0 || index >= count) {
      return;
    }
    const next = stopIndex(event.key, index, count);
    if (next < 0 || next === index) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    windowed.scrollToIndex(next, 'auto');
    setPending(next);
  };

  return (
    <div
      ref={boxRef}
      className="packages-virtual"
      data-virtual=""
      style={{ maxHeight: VIRTUAL_LIMITS.boxPxMax }}
      onFocus={(event) => setFocused(rowIndexOf(event.target))}
      onKeyDown={onKeyDown}
    >
      <div className="packages-virtual-space" style={{ height: windowed.totalPx }}>
        {windowed.rows.map((row) => {
          const style: CSSProperties = { position: 'absolute', insetInline: 0, top: row.startPx, height: row.sizePx };
          return (
            <div key={row.key} className="packages-virtual-item" data-index={row.index} style={style}>
              {item(row.index)}
            </div>
          );
        })}
      </div>
    </div>
  );
}
