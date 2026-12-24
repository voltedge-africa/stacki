// The Assets panel's files in one of three views (grid, list, compact list), drawn a window at a time.
//
// Only the rows on screen and a few past each edge are in the DOM (ui/useWindowedList.ts; a row's
// columns and height are assetLayout.ts's): a box as tall as every row keeps the scroll bar honest,
// and the drawn rows move down it. That keeps a folder of thousands of files as cheap as one screen
// of it, in every view.
//
// The keyboard moves one focus through the files: the arrows in two dimensions on the grid and in
// one in the lists, Home and End to the ends. The focused item is the only one in the tab order
// (a roving tabindex), and what Enter, Space or F2 do to it is the caller's (`onItemKey`).
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { assert } from '../../../shared/core/assert';
import { useWindowedList, type WindowedRow } from '../../ui/useWindowedList';
import {
  GRID_OPTIONS_DEFAULT,
  OVERSCAN_ROWS,
  VIEWPORT_PX_FALLBACK,
  VIEW_METRICS,
  itemGeometry,
  nextIndex,
  type GridOptions,
  type ItemGeometry,
} from './assetLayout';
import type { AssetView } from './assetOrder';

/** What the list hands each item to spread on its root element. */
export interface ItemSlot {
  readonly role: 'listitem';
  readonly tabIndex: 0 | -1;
  readonly 'data-asset-index': number;
  readonly 'aria-posinset': number;
  readonly 'aria-setsize': number;
}

interface AssetItemsProps<Item extends { readonly rel: string }> {
  readonly view: AssetView;
  readonly items: readonly Item[];
  readonly label: string;
  /** The grid's minimum tile width and whether tiles carry a folder line; the side panel's defaults when absent. */
  readonly grid?: GridOptions | undefined;
  /**
   * The element that scrolls the list (the panel body); its scroll position picks the window. An element, not a ref:
   * the body is this list's ancestor, and React attaches an ancestor's ref only after its children's layout effects
   * have run, so on a mount that draws both at once (a remembered listing, as when the Assets tab is reopened) a ref
   * read here is still null. The element arrives as a prop one render later and re-runs the measuring effect.
   */
  readonly scroller: HTMLElement | undefined;
  /** Handles a key on the focused item; true when it did something, so the event stops there. */
  readonly onItemKey: (item: Item, event: React.KeyboardEvent<HTMLElement>) => boolean;
  readonly renderItem: (item: Item, slot: ItemSlot) => React.ReactNode;
}

export function AssetItems<Item extends { readonly rel: string }>(props: AssetItemsProps<Item>) {
  const { view, items, scroller } = props;
  const listRef = useRef<HTMLDivElement>(null);
  // The same element held as state, for the window to measure where the list starts once it exists.
  const [list, setList] = useState<HTMLDivElement | undefined>(undefined);
  useLayoutEffect(() => setList(listRef.current ?? undefined), []);
  const grid = props.grid ?? GRID_OPTIONS_DEFAULT;
  const geometry = useItemGeometry(view, grid, listRef);
  // The focused item by index, and whether the list has had the focus: from then on its row stays drawn, so the
  // one item in the tab order is always there, and a rename box keeps what was typed.
  const [active, setActive] = useState(0);
  const [touched, setTouched] = useState(false);
  const focused = items.length === 0 ? 0 : Math.min(active, items.length - 1);
  const windowed = useWindowedList({
    count: Math.ceil(items.length / geometry.columnCount),
    rowSizePx: geometry.rowPitchPx,
    rowKey: rowIndex,
    scroller,
    list,
    overscan: OVERSCAN_ROWS,
    wholeUpTo: 0,
    fallbackViewPx: VIEWPORT_PX_FALLBACK,
    pinned: [touched ? Math.floor(focused / geometry.columnCount) : undefined],
  });
  const [pending, setPending] = useState<number | undefined>(undefined);
  useEffect(() => {
    if (pending === undefined) {
      return;
    }
    const element = listRef.current?.querySelector<HTMLElement>(`[data-asset-index="${pending}"]`);
    if (element) {
      element.focus({ preventScroll: true });
      setPending(undefined);
    }
  }, [pending, windowed.rows]);
  // Moving scrolls the item's row into view first (it may not be drawn yet), then focuses it once it is, without
  // letting the browser scroll a second time.
  const moveTo = (index: number): void => {
    assert(index >= 0, 'A focus index is not negative');
    assert(index < items.length, 'A focus index names an item');
    windowed.scrollToIndex(Math.floor(index / geometry.columnCount), 'auto');
    setActive(index);
    setTouched(true);
    setPending(index);
  };
  const noteFocus = (target: EventTarget): void => {
    if (!(target instanceof HTMLElement)) {
      return;
    }
    const index = Number(target.closest('[data-asset-index]')?.getAttribute('data-asset-index') ?? undefined);
    if (Number.isSafeInteger(index)) {
      setActive(index);
      setTouched(true);
    }
  };
  const gapPx = VIEW_METRICS[view].gapPx;
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.target instanceof HTMLInputElement || items.length === 0) {
      return; // A rename box keeps its own keys.
    }
    const target = nextIndex(event.key, focused, items.length, geometry.columnCount);
    if (target !== undefined) {
      event.preventDefault();
      moveTo(target);
      return;
    }
    const item = items[focused];
    if (item !== undefined && props.onItemKey(item, event)) {
      event.preventDefault();
    }
  };
  return (
    <div
      ref={listRef}
      role="list"
      aria-label={props.label}
      className={`asset-items asset-items-${view}`}
      style={{ height: Math.max(0, windowed.totalPx - gapPx) }}
      onKeyDown={onKeyDown}
      onFocus={(event) => noteFocus(event.target)}
    >
      <div
        className="asset-items-window"
        style={{
          transform: `translateY(${windowed.rows[0]?.startPx ?? 0}px)`,
          gridTemplateColumns: `repeat(${geometry.columnCount}, minmax(0, 1fr))`,
          gridAutoRows: `${geometry.rowPitchPx - gapPx}px`,
          gap: `${gapPx}px`,
          ...gapTracks(windowed.rows, geometry, gapPx),
        }}
      >
        {windowed.rows.map((row, at) => {
          const start = row.index * geometry.columnCount;
          return (
            <React.Fragment key={row.key}>
              {at > 0 && row.gapBeforePx > 0 && <div aria-hidden="true" style={{ gridColumn: '1 / -1' }} />}
              {items.slice(start, start + geometry.columnCount).map((item, column) => {
                const index = start + column;
                return (
                  <React.Fragment key={item.rel}>
                    {props.renderItem(item, {
                      role: 'listitem',
                      tabIndex: index === focused ? 0 : -1,
                      'data-asset-index': index,
                      'aria-posinset': index + 1,
                      'aria-setsize': items.length,
                    })}
                  </React.Fragment>
                );
              })}
            </React.Fragment>
          );
        })}
      </div>
    </div>
  );
}

// A row is known by its place: every row of one layout is one height.
function rowIndex(index: number): number {
  return index;
}

// The grid's row heights when rows are left out between two drawn ones (a focused row scrolled away from): the drawn
// rows keep their height and each space between gets a track of its own. None when the drawn rows are together.
function gapTracks(rows: readonly WindowedRow[], geometry: ItemGeometry, gapPx: number): { readonly gridTemplateRows?: string } {
  if (rows.every((row, at) => at === 0 || row.gapBeforePx === 0)) {
    return {};
  }
  const rowPx = `${geometry.rowPitchPx - gapPx}px`;
  // The grid's own gap follows the space's track, so the track is that much short of the space.
  const tracks = rows.flatMap((row, at) => (at > 0 && row.gapBeforePx > 0 ? [`${row.gapBeforePx - gapPx}px`, rowPx] : [rowPx]));
  return { gridTemplateRows: tracks.join(' ') };
}

// The columns and row height for the list's measured width. Measured before the first paint (a layout effect), so the
// first frame already has the right columns, then on every resize; a width that gives the same layout renders nothing.
function useItemGeometry(view: AssetView, grid: GridOptions, listRef: React.RefObject<HTMLElement>): ItemGeometry {
  const { tileWidthPxMin, pathLine } = grid;
  const [widthPx, setWidthPx] = useState(0);
  const geometry = itemGeometry(view, widthPx, { tileWidthPxMin, pathLine });
  const update = useCallback(() => {
    const list = listRef.current;
    if (list !== null) {
      setWidthPx(list.clientWidth);
    }
  }, [listRef]);
  useLayoutEffect(() => {
    update();
    const list = listRef.current;
    // A test's DOM has no ResizeObserver; the panel there is never resized.
    if (list === null || typeof ResizeObserver !== 'function') {
      return undefined;
    }
    const observer = new ResizeObserver(update);
    observer.observe(list);
    return () => observer.disconnect();
  }, [update, listRef]);
  return geometry;
}
