import { assert } from '../../shared/core/assert';
import type { ToastRecovery } from './errorNotices';
import { toastBindingStale, type ToastBinding, type ToastSignal, type ToastTicket } from './toastRelevance';
export const TOAST_LIMIT = 5;
// White for information, green for success, orange for warnings, red for errors.
export type ToastKind = 'info' | 'success' | 'warning' | 'error';
export interface ToastNotice {
  readonly id: string;
  readonly message: string;
  readonly kind: ToastKind;
  readonly recovery?: readonly ToastRecovery[];
  /** Toasts of one kind of news share a key: a newer one replaces the older, which no longer holds ("Saved" after "Save failed"). */
  readonly key?: string;
  /** What makes the toast stale (toastRelevance.ts): absent for a toast that stays true until it is closed or times out. */
  readonly binding?: ToastBinding;
}

/** How a toast's placement is decided, beyond its own words: the counts now, for its binding. */
export interface ToastPlacement {
  readonly now: ToastTicket;
}

/**
 * The stack with `notice` in front: a stale notice is not shown at all, and one it repeats (the same words) or replaces
 * (the same key) gives way to it. Newest first, at most TOAST_LIMIT.
 */
export function placeToast<Notice extends ToastNotice>(current: readonly Notice[], notice: Notice, placement: ToastPlacement): readonly Notice[] {
  assert(current.length <= TOAST_LIMIT, 'placeToast: the stack is bounded before');
  if (notice.binding !== undefined && toastBindingStale(notice.binding, placement.now)) {
    return current;
  }
  const kept = current.filter((item) => !replaces(notice, item));
  const placed = trimmed([notice, ...kept]);
  assert(placed[0] === notice, 'placeToast: the newest toast is in front');
  return placed;
}

// Over the limit, the oldest news that would have gone by itself leaves first, so a run of notices cannot push out an error
// that is meant to stay until it is dismissed. Only a stack that is all errors loses its oldest error.
function trimmed<Notice extends ToastNotice>(notices: readonly Notice[]): readonly Notice[] {
  if (notices.length <= TOAST_LIMIT) {
    return notices;
  }
  assert(notices.length === TOAST_LIMIT + 1, 'placeToast: one notice arrives at a time');
  const passing = notices.reduce((found, item, index) => (index > 0 && item.kind !== 'error' ? index : found), -1);
  const leaving = passing < 0 ? notices.length - 1 : passing;
  return notices.filter((_item, index) => index !== leaving);
}

/** The stack after `signal`: the toasts it made stale, or withdrew by key, are gone; the rest keep their order. */
export function toastsAfterSignal<Notice extends ToastNotice>(current: readonly Notice[], signal: ToastSignal, placement: ToastPlacement): readonly Notice[] {
  const kept = current.filter((notice) => !endedBy(notice, signal, placement));
  assert(kept.length <= current.length, 'toastsAfterSignal: a signal only removes toasts');
  // Unchanged stays the same array, so a signal that touched nothing renders nothing.
  return kept.length === current.length ? current : kept;
}

function replaces(newer: ToastNotice, older: ToastNotice): boolean {
  if (older.message === newer.message) {
    return true;
  }
  if (newer.key === undefined) {
    return false;
  }
  return older.key === newer.key;
}

function endedBy(notice: ToastNotice, signal: ToastSignal, placement: ToastPlacement): boolean {
  switch (signal.kind) {
    case 'event':
      return notice.binding !== undefined && toastBindingStale(notice.binding, placement.now);
    case 'key':
      return notice.key === signal.key;
    default: {
      const exhaustive: never = signal;
      return exhaustive;
    }
  }
}
