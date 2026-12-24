// What moving an item to the bin can answer, on every platform (trash.ts, trashFreedesktop.ts).
import type { Result } from '../../../shared/core/result';

export interface TrashFailure {
  /**
   * `missing`: there is nothing at the path. `no-bin`: this drive or volume has no bin, so deleting would be for good.
   * `refused`: the system said no. `original-remains`: a complete copy is in the bin, but the original could not be
   * removed.
   */
  readonly kind: 'missing' | 'no-bin' | 'refused' | 'original-remains';
  /** The system's error code where it gave one (`EACCES`). */
  readonly code: string | undefined;
  /** The system's own words, for a log or under a sentence of the app's. */
  readonly detail: string;
}

export type TrashResult = Result<undefined, TrashFailure>;

/** A file system error as a failure. */
export function systemFailure(error: unknown): TrashFailure {
  const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined;
  return { kind: code === 'ENOENT' ? 'missing' : 'refused', code, detail: error instanceof Error ? error.message : String(error) };
}
