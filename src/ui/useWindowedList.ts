/* eslint-disable webstudio/no-null -- React hands a ref callback null when its element unmounts, and the DOM and the virtualizer answer null for an absent element. */
// The one way a long list of user content is windowed: only the rows in view are drawn, a few either side of them, and
// the rows asked to stay (`pinned`: the focused row, an open rename box, a drag's source). The list keeps its whole
// height, so the scroll bar is the whole list's, and every row can be reached: nothing here caps a list (AGENTS.md rule
// 11). The row arithmetic, scrolling and measuring are TanStack Virtual's (docs/dependencies.md).
//
// A site draws rows either way:
//   absolute  a spacer `totalPx` tall, each row at its `startPx`;
//   in flow   each row after `gapBeforePx` of space, then `afterPx` of space.
// Both are measured from the list's own start, which need not be the scroll box's (`list`).
import { useCallback, useLayoutEffect, useMemo, useState } from 'react';
import { defaultRangeExtractor, elementScroll, observeElementOffset, observeElementRect, useVirtualizer, type Range } from '@tanstack/react-virtual';
import { assert } from '../../shared/core/assert';

export interface WindowedListOptions {
  readonly count: number;
  /**
   * A row's height, or its estimate when the site attaches `measureRow`. With `rowKey`, keep it the same function from
   * render to render (useCallback): a new one lays the whole list out again, which is also how a height change is seen.
   */
  readonly rowSizePx: number | ((index: number) => number);
  readonly rowKey: (index: number) => string | number;
  /** The element that scrolls, held in state (useElement), so the list is measured again once it exists. */
  readonly scroller: HTMLElement | undefined;
  /** The element the rows start in, when that is not the start of the scroll box's content. */
  readonly list: HTMLElement | undefined;
  /** Rows drawn past each edge of the view, so a quick scroll shows no gap. */
  readonly overscan: number;
  /** A list with no more rows than this is drawn whole, so find-in-page and screen readers reach every row. */
  readonly wholeUpTo: number;
  /** The view's height while the scroll box reports none: before layout, hidden, or a page without layout. */
  readonly fallbackViewPx: number;
  /** Rows drawn wherever the view is. An index past the end is ignored. */
  readonly pinned: readonly (number | undefined)[];
}

export interface WindowedRow {
  readonly index: number;
  readonly key: string | number;
  /** The row's top, from the list's start. */
  readonly startPx: number;
  readonly sizePx: number;
  /** The space the rows not drawn above this one take, back to the drawn row before it. */
  readonly gapBeforePx: number;
  /** Drawn only because it is pinned: not in the view or its overscan, so nothing need be read for it. */
  readonly heldOnly: boolean;
}

export interface WindowedList {
  readonly rows: readonly WindowedRow[];
  readonly totalPx: number;
  /** The space the rows not drawn below the last drawn one take. */
  readonly afterPx: number;
  readonly scrollToIndex: (index: number, align: 'auto' | 'start' | 'center') => void;
  /** A ref for a row whose height is measured; the row carries `data-index`. */
  readonly measureRow: (element: HTMLElement | null) => void;
}

export function useWindowedList(options: WindowedListOptions): WindowedList {
  const { count, rowSizePx, rowKey, scroller, list, overscan, wholeUpTo, fallbackViewPx, pinned } = options;
  assert(Number.isSafeInteger(count), 'useWindowedList: a row count is whole');
  assert(count >= 0, 'useWindowedList: a row count is not negative');
  assert(fallbackViewPx > 0, 'useWindowedList: the fallback view has a height');
  const marginPx = useListOffsetPx(scroller, list);
  // One object per layout, so the virtualizer lays out again when a key or a height can have changed, and only then:
  // it rebuilds on a new getItemKey and never on a new estimateSize.
  const layout = useMemo(
    () => ({
      key: (index: number) => rowKey(index),
      size: (index: number) => {
        const sizePx = typeof rowSizePx === 'number' ? rowSizePx : rowSizePx(index);
        assert(sizePx > 0, 'useWindowedList: a row has a height');
        return sizePx;
      },
    }),
    [rowKey, rowSizePx],
  );
  const virtualizer = useVirtualizer<HTMLElement, HTMLElement>({
    count,
    getScrollElement: () => scroller ?? null,
    estimateSize: layout.size,
    getItemKey: layout.key,
    overscan,
    scrollMargin: marginPx,
    initialRect: { width: 0, height: fallbackViewPx },
    useFlushSync: true,
    rangeExtractor: (range) => drawnIndexes(range, { wholeUpTo, pinned }),
    observeElementRect: (instance, report) => observeViewRect(instance, fallbackViewPx, report),
    observeElementOffset: observeViewOffset,
    scrollToFn: scrollView,
  });
  const items = virtualizer.getVirtualItems();
  // The view's own rows and their overscan, as the library last worked them out for those items.
  const view = count > wholeUpTo ? virtualizer.range : null;
  let previousEndPx = marginPx;
  const rows = items.map((item): WindowedRow => {
    const gapBeforePx = Math.max(0, item.start - previousEndPx);
    previousEndPx = item.end;
    const heldOnly = view !== null && (item.index < view.startIndex - overscan || item.index > view.endIndex + overscan);
    return { index: item.index, key: rowKey(item.index), startPx: item.start - marginPx, sizePx: item.size, gapBeforePx, heldOnly };
  });
  const totalPx = virtualizer.getTotalSize();
  const scrollToIndex = useCallback((index: number, align: 'auto' | 'start' | 'center') => virtualizer.scrollToIndex(index, { align }), [virtualizer]);
  return {
    rows,
    totalPx,
    afterPx: Math.max(0, totalPx - (previousEndPx - marginPx)),
    scrollToIndex,
    measureRow: virtualizer.measureElement,
  };
}

/** An element held in state, and the stable ref that sets it. */
export function useElement<Kind extends HTMLElement>(): readonly [Kind | undefined, (element: Kind | null) => void] {
  const [element, setElement] = useState<Kind | undefined>(undefined);
  const attach = useCallback((next: Kind | null) => setElement(next ?? undefined), []);
  return [element, attach];
}

/** The box a list scrolls in: its nearest ancestor that scrolls, else the page itself. */
export function useScrollBox(list: HTMLElement | undefined): HTMLElement | undefined {
  const [box, setBox] = useState<HTMLElement | undefined>(undefined);
  useLayoutEffect(() => {
    setBox(list === undefined ? undefined : scrollBoxOf(list));
  }, [list]);
  return box;
}

/** The index of the row an event's target is in, from its `data-index`; undefined outside the rows. */
export function rowIndexOf(target: EventTarget): number | undefined {
  if (!isElement(target)) {
    return undefined;
  }
  const index = Number(target.closest('[data-index]')?.getAttribute('data-index') ?? undefined);
  return Number.isSafeInteger(index) ? index : undefined;
}

// Asked of the target itself rather than of a global constructor, which another window's element would fail.
function isElement(target: EventTarget): target is Element {
  return 'closest' in target && typeof target.closest === 'function';
}

// The rows to draw, in list order: the view's and its overscan, and the pinned ones; a short list draws whole.
function drawnIndexes(range: Range, options: { readonly wholeUpTo: number; readonly pinned: readonly (number | undefined)[] }): number[] {
  if (range.count <= options.wholeUpTo) {
    return Array.from({ length: range.count }, (_, index) => index);
  }
  const drawn = new Set(defaultRangeExtractor(range));
  for (const index of options.pinned) {
    if (index !== undefined && index >= 0 && index < range.count) {
      drawn.add(index);
    }
  }
  return [...drawn].sort((left, right) => left - right);
}

function scrollBoxOf(element: HTMLElement): HTMLElement {
  for (let parent = element.parentElement; parent !== null; parent = parent.parentElement) {
    const overflow = parent.ownerDocument.defaultView?.getComputedStyle(parent).overflowY;
    if (overflow === 'auto' || overflow === 'scroll' || overflow === 'overlay') {
      return parent;
    }
  }
  return element.ownerDocument.documentElement;
}

function isPage(element: HTMLElement): boolean {
  return element === element.ownerDocument.documentElement;
}

// Where the list starts in the scroll box's content. Content above the list can grow or go without either box being
// resized, so it is read again after every render and on every scroll; an unchanged value renders nothing.
function useListOffsetPx(scroller: HTMLElement | undefined, list: HTMLElement | undefined): number {
  const [offsetPx, setOffsetPx] = useState(0);
  const measure = useCallback(() => {
    if (scroller === undefined || list === undefined) {
      return;
    }
    // The page's own rectangle already moves with its scroll; a box's stays put.
    const scrolledPx = isPage(scroller) ? 0 : scroller.scrollTop;
    setOffsetPx(Math.round(list.getBoundingClientRect().top - scroller.getBoundingClientRect().top - scroller.clientTop + scrolledPx));
  }, [scroller, list]);
  useLayoutEffect(() => {
    measure();
  });
  useLayoutEffect(() => {
    if (scroller === undefined || list === undefined) {
      return undefined;
    }
    const target = isPage(scroller) ? scroller.ownerDocument : scroller;
    target.addEventListener('scroll', measure, { passive: true });
    const view = scroller.ownerDocument.defaultView;
    const observer = view?.ResizeObserver === undefined ? undefined : new view.ResizeObserver(measure);
    observer?.observe(scroller);
    observer?.observe(list);
    return () => {
      target.removeEventListener('scroll', measure);
      observer?.disconnect();
    };
  }, [scroller, list, measure]);
  return offsetPx;
}

type Instance = Parameters<typeof observeElementRect<HTMLElement>>[0];

// The library's size watcher, with a height to work from when the box reports none. The page's own box is as tall as
// its content, so a window resized in height alone is heard from the window instead.
function observeViewRect(instance: Instance, fallbackViewPx: number, report: (rect: { width: number; height: number }) => void): () => void {
  const element = instance.scrollElement;
  const read = (rect: { width: number; height: number }) => report(rect.height > 0 ? rect : { width: rect.width, height: fallbackViewPx });
  const stop = observeElementRect(instance, read);
  const view = element === null || !isPage(element) ? undefined : element.ownerDocument.defaultView;
  const resized = () => (element === null ? undefined : read({ width: element.clientWidth, height: element.clientHeight }));
  view?.addEventListener('resize', resized);
  return () => {
    view?.removeEventListener('resize', resized);
    stop?.();
  };
}

// The library's scroll watcher; a page's scroll is heard on its document, not on its root element.
function observeViewOffset(instance: Instance, report: (offset: number, isScrolling: boolean) => void): () => void {
  const element = instance.scrollElement;
  if (element === null || !isPage(element)) {
    const stop = observeElementOffset(instance, report);
    return () => stop?.();
  }
  const scrolled = () => report(element.scrollTop, false);
  element.ownerDocument.addEventListener('scroll', scrolled, { passive: true });
  scrolled();
  return () => element.ownerDocument.removeEventListener('scroll', scrolled);
}

// The library scrolls with scrollTo, which a page without layout does not have.
function scrollView(offset: number, scroll: Parameters<typeof elementScroll>[1], instance: Instance): void {
  const element: { scrollTop: number; readonly scrollTo?: unknown } | null = instance.scrollElement;
  if (element === null) {
    return;
  }
  if (typeof element.scrollTo === 'function') {
    elementScroll(offset, scroll, instance);
  } else {
    element.scrollTop = offset + (scroll.adjustments ?? 0);
  }
}
