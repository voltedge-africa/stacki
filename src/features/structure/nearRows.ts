// Which Navigator rows are near enough to the view to be worth drawing whole. Every row keeps its element whatever the
// answer (selection, arrows, drag and reveal look rows up by it); a far one only leaves out its handle, icon and marks,
// which on a long page are most of the elements the editor holds.
import { useLayoutEffect, useState, type RefObject } from 'react';

/** How far past each edge of the view a row is still drawn whole: one view's height. */
const REACH = '100% 0px';

interface Watch {
  readonly observer: IntersectionObserver;
  readonly heard: Map<Element, (near: boolean) => void>;
}

// One observer for each box that scrolls, gone with its last row.
const watches = new WeakMap<Element, Watch>();

export function useRowNear(row: RefObject<HTMLElement>): boolean {
  // Without the observer every row is whole.
  const [near, setNear] = useState(() => typeof IntersectionObserver !== 'function');
  useLayoutEffect(() => {
    const element = row.current ?? undefined;
    if (element === undefined || typeof IntersectionObserver !== 'function') {
      return undefined;
    }
    const scroller = element.closest('.panel-body') ?? undefined;
    if (scroller === undefined) {
      setNear(true);
      return undefined;
    }
    // Asked once before the first paint, so rows in view never show without their icons.
    setNear(withinReach(element, scroller));
    return watchRow(scroller, element, setNear);
  }, [row]);
  return near;
}

function withinReach(row: Element, scroller: Element): boolean {
  const view = scroller.getBoundingClientRect();
  const bounds = row.getBoundingClientRect();
  return view.height > 0 && bounds.bottom >= view.top - view.height && bounds.top <= view.bottom + view.height;
}

function watchRow(scroller: Element, row: Element, hear: (near: boolean) => void): () => void {
  const watch = watches.get(scroller) ?? startWatch(scroller);
  watch.heard.set(row, hear);
  watch.observer.observe(row);
  return () => {
    watch.heard.delete(row);
    watch.observer.unobserve(row);
    if (watch.heard.size === 0) {
      watch.observer.disconnect();
      watches.delete(scroller);
    }
  };
}

function startWatch(scroller: Element): Watch {
  const heard = new Map<Element, (near: boolean) => void>();
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        heard.get(entry.target)?.(entry.isIntersecting);
      }
    },
    { root: scroller, rootMargin: REACH },
  );
  const watch = { observer, heard };
  watches.set(scroller, watch);
  return watch;
}
